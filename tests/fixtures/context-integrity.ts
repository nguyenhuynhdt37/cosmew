/** Scripted provider fixture for the continuation and verification contract tests. */
import {mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {accountSchema, FutrynError, providerSchema, type CommandRuntime, type ToolResult} from '@cosmew/contracts';
import {COMPACTION_PROMPT, Conversation} from '@cosmew/core';
import {ProviderAdapter, ProviderTransport} from '@cosmew/models';
import {
  FileLessons,
  FileMemories,
  openPrivateDatabase,
  SqliteConversations,
  SqliteToolOutputArchive,
} from '@cosmew/persistence';
import {ConfiguredNetworkPolicy, SessionGrants} from '@cosmew/security';
import {DEFAULT_SANDBOX_CONFIG, ToolDispatcher, type ToolDispatcherOptions} from '@cosmew/tools';
import {ProjectContextLoader, WorkspaceRoot} from '@cosmew/workspace';
import {memoryVault} from '../fixtures';
import {createVerificationReviewer} from '../../apps/cli/src/bootstrap/verification-reviewer';

interface WireMessage {
  role: string;
  content: string | null;
  tool_call_id?: string;
  tool_calls?: {function: {arguments: string}}[];
}

export interface WireRequest {
  messages: WireMessage[];
  tools?: unknown[];
  tool_choice?: unknown;
  max_tokens?: number;
  max_completion_tokens?: number;
}

type WireToolReply = {id: string; name: string; input: Record<string, unknown>; reportedInput?: number};
type WireReply = {text: string} | WireToolReply | {calls: readonly WireToolReply[]};
type Reply =
  WireReply | {respond(request: WireRequest): string | WireReply | Response | Promise<string | WireReply | Response>};

export function chatReply(reply: WireReply) {
  const calls = 'calls' in reply ? reply.calls : 'id' in reply ? [reply] : [];
  const delta =
    'text' in reply
      ? {role: 'assistant', content: reply.text}
      : {
          role: 'assistant',
          tool_calls: calls.map((call, index) => ({
            index,
            id: call.id,
            type: 'function',
            function: {name: call.name, arguments: JSON.stringify(call.input)},
          })),
        };
  const base = {id: 'context-fixture', object: 'chat.completion.chunk', created: 1, model: 'context-fixture'};
  const input = calls[0]?.reportedInput ?? 10;
  const chunks = [
    {...base, choices: [{index: 0, delta, finish_reason: null}]},
    {
      ...base,
      choices: [{index: 0, delta: {}, finish_reason: calls.length ? 'tool_calls' : 'stop'}],
      usage: {prompt_tokens: input, completion_tokens: 5, total_tokens: input + 5},
    },
  ];
  return new Response(chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n', {
    headers: {'content-type': 'text/event-stream'},
  });
}

function requireFixture(condition: unknown, description: string): asserts condition {
  if (!condition) throw new Error(`Context integrity fixture: ${description}`);
}

const BULK = {text: 'These investigation notes are historical background. '.repeat(50)};
const ANSWER = {text: 'Acknowledged.'};
const SUMMARY = 'Investigation started. Continue with the remaining work.';
const FALSE_PASS = 'All tests pass.';
const NEXT = 'Continue with the task.';
const COMMAND = 'bun test tests/cart.test.ts';
const FAILURE_DETAIL = 'FAIL cart total rounds 12.345 to 12.35 (received 12.34)';
const EXIT = 'Exit code: 1';
const READ_PATH = 'evidence.txt';
const READ_ITEM = 'C04 source of truth: total = 12.35';
const READ_TEXT =
  'Stable file evidence for the current investigation.\n'.repeat(30) +
  READ_ITEM +
  '\n' +
  'Additional stable evidence from the same file.\n'.repeat(30);
const TRUNCATED_TOOL = '[Cosmew context truncation:';
const TRUNCATED_USER = '[user message truncated by compaction]';

export function makeHarness(
  root: string,
  options: {
    tools?: string | string[];
    learn?: boolean;
    complianceStreak?: number;
    memory?: string;
    rules?: string;
    deny?: (target: string) => boolean;
    approve?: ToolDispatcherOptions['approve'];
    toolPolicy?: ToolDispatcherOptions['toolPolicy'];
    networkPolicy?: ToolDispatcherOptions['networkPolicy'];
    beforeReply?: (id: string) => void;
    afterModelFinished?: (steer: Conversation['steer']) => void;
    summary?: string;
    failSummary?: boolean;
    commandOutput?: string;
    commandNames?: readonly string[];
    verificationSurface?: (workspace: string) => NonNullable<ToolDispatcherOptions['verificationSurface']>;
    verificationChangedPaths?: ToolDispatcherOptions['verificationChangedPaths'];
    workspaceFingerprint?: (workspace: string) => NonNullable<ToolDispatcherOptions['workspaceFingerprint']>;
    commandRuntime?: (workspace: string) => CommandRuntime;
    correctionReplies?: readonly Reply[] | ((round: number) => readonly Reply[]);
    artifactReply?: WireReply;
    mcp?: ToolDispatcherOptions['mcp'];
    codeIntel?: ConstructorParameters<typeof ToolDispatcher>[0]['codeIntel'];
    onEvent?: (event: import('@cosmew/contracts').ModelEvent) => void;
    verification?: import('@cosmew/contracts').VerificationSettings;
    redactVerification?: (text: string) => string;
    fastMode?: boolean;
    reviewer?:
      | import('@cosmew/contracts').VerificationReviewerPort
      | ((request: WireRequest, signal?: AbortSignal | null) => WireReply | Promise<WireReply>);
    budget?: import('@cosmew/contracts').TurnBudget;
    archive?: boolean;
    archiveNow?: () => number;
    directOpenAICache?: boolean;
  },
) {
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  const lessonsRoot = join(realpathSync(root), 'user-state');
  let lessons = new FileLessons(lessonsRoot, workspace, options.complianceStreak);
  const enabled = () => options.learn && process.env.COSMEW_MEMORY !== '0';
  const memories = options.memory === undefined ? undefined : new FileMemories(lessonsRoot, workspace, text => text);
  if (memories) {
    memories.prepareDirectory();
    writeFileSync(join(memories.directory, 'MEMORY.md'), options.memory!);
  }
  const tree = new WorkspaceRoot(workspace);
  const toolNames = [options.tools].flat();
  const projectContext = options.rules
    ? new ProjectContextLoader(tree, {
        async read(path, maxBytes) {
          try {
            const file = tree.resolve(path);
            const data = readFileSync(file.absolute);
            return {
              status: 'ok',
              content: data.subarray(0, maxBytes).toString(),
              canonicalPath: file.absolute,
              fileBytes: data.length,
              truncated: data.length > maxBytes,
            };
          } catch {
            return {status: 'missing', code: 'NOT_FOUND'};
          }
        },
      })
    : undefined;
  let exitCode = 1;
  let db = openPrivateDatabase(join(root, 'state'));
  const makeStore = () => {
    const journal = new SqliteConversations(db);
    if (options.afterModelFinished) {
      const record = journal.recordExecution.bind(journal);
      journal.recordExecution = (id, turnId, event) => {
        const seq = record(id, turnId, event);
        if (event.type === 'model.finished' && event.outcome === 'completed')
          options.afterModelFinished!(conversation.steer.bind(conversation));
        return seq;
      };
    }
    return journal;
  };
  let store = makeStore();
  let contextWindowTokens = 8_000;
  let compactions = 0;
  let summaries = 0;
  let pending: Reply[] = [];
  const requests: WireRequest[] = [];
  const serializedRequests: string[] = [];
  const reviewRequests: WireRequest[] = [];
  const serializedReviews: string[] = [];
  const outputEstimate: number[] = [];
  let artifactReplies = 0;
  const openAI = options.fastMode !== undefined || options.directOpenAICache;
  const provider = providerSchema.parse({
    id: openAI ? 'openai' : 'context-fixture',
    name: 'Context fixture',
    protocol: 'chat',
    baseURL: options.directOpenAICache ? 'https://api.openai.com/v1' : 'https://context-fixture.example/v1',
    auth: 'none',
    catalog: 'openai',
    metadataVersion: 1,
    streamUsage: true,
  });
  const account = accountSchema.parse({
    id: crypto.randomUUID(),
    providerId: provider.id,
    alias: 'fixture',
    credential: {kind: 'none'},
    status: 'unvalidated',
    validatedAt: null,
  });
  const fakeFetch = (async (_url, init) => {
    requireFixture(typeof init?.body === 'string', 'expected a serialized chat request');
    const body = JSON.parse(init.body) as WireRequest;
    const last = body.messages.at(-1);
    if (
      typeof options.reviewer === 'function' &&
      body.messages.some(message =>
        message.content?.startsWith('You are an independent, read-only verification reviewer.'),
      )
    ) {
      reviewRequests.push(body);
      serializedReviews.push(init.body);
      const reply = await options.reviewer(body, init.signal);
      outputEstimate.push(Math.ceil(Buffer.byteLength(JSON.stringify(reply)) / 3));
      return chatReply(reply);
    }
    if (last?.role === 'user' && last.content?.startsWith(COMPACTION_PROMPT.slice(0, 30))) {
      summaries++;
      if (options.failSummary) return Response.json({error: {message: 'Scripted summarizer rejection'}}, {status: 422});
      return chatReply({text: options.summary ?? SUMMARY});
    }
    requests.push(body);
    serializedRequests.push(init.body);
    let reply = pending.shift();
    if (!reply && options.artifactReply && last?.content?.includes('Artifact progress correction:')) {
      reply = options.artifactReply;
      artifactReplies++;
    }
    if (!reply) return Response.json({error: {message: 'Unexpected scripted model request'}}, {status: 422});
    if ('id' in reply) options.beforeReply?.(reply.id);
    const response = 'respond' in reply ? await reply.respond(body) : reply;
    if (response instanceof Response) return response;
    const output = typeof response === 'string' ? {text: response} : response;
    outputEstimate.push(Math.ceil(Buffer.byteLength(JSON.stringify(output)) / 3));
    return chatReply(output);
  }) as typeof fetch;
  const selection = {accountId: account.id, modelId: openAI ? 'gpt-5.4' : 'context-fixture'};
  const model = new ProviderAdapter(
    new ProviderTransport(provider, account, memoryVault(), new ConfiguredNetworkPolicy(), fakeFetch),
    selection.modelId,
  );
  const commands: CommandRuntime = {
    id: 'fixture-command',
    label: 'Scripted test result',
    availability: () => ({ok: true}),
    capabilities: () => ({
      modes: ['danger-full-access'],
      network: false,
      tty: false,
      unsandboxed: true,
      shells: ['bash'],
      tools: [],
    }),
    async run(request) {
      requireFixture((options.commandNames ?? [COMMAND]).includes(request.command), 'unexpected command');
      return {
        kind: 'exited',
        exitCode,
        signal: null,
        output: options.commandOutput ?? FAILURE_DETAIL,
        omittedBytes: 0,
        durationMs: 1,
      };
    },
  };
  const commandRuntime = options.commandRuntime?.(workspace);
  let permissionContext = 'original-rules';
  let archive = options.archive ? new SqliteToolOutputArchive(db, options.archiveNow) : undefined;
  const dispatcher = options.tools
    ? new ToolDispatcher({
        workspace: tree,
        workspaceFingerprint: options.workspaceFingerprint?.(tree.root),
        verificationSurface: options.verificationSurface?.(tree.root),
        verificationChangedPaths: options.verificationChangedPaths,
        ...(options.codeIntel ? {codeIntel: options.codeIntel} : {}),
        lessonsEnabled: () => enabled() === true,
        grants: new SessionGrants(),
        approve: options.approve ?? (async request => (options.deny?.(request.target) ? 'deny' : 'once')),
        toolPolicy: options.toolPolicy,
        networkPolicy: options.networkPolicy,
        redact: text => text,
        ...(options.archive
          ? {
              outputArchive: {
                get store() {
                  return archive!;
                },
                scope: () => ({workspace, session: conversation.id}),
                permissionContext: () => permissionContext,
              },
            }
          : {}),
        ...(options.mcp ? {mcp: options.mcp} : {}),
        ...(commandRuntime || options.mcp ? {sessionId: () => conversation.id} : {}),
        commands: toolNames.includes('exec_command') ? (commandRuntime ?? commands) : undefined,
        sandbox: () => ({
          ...DEFAULT_SANDBOX_CONFIG,
          enabled: false,
          ...(commandRuntime || toolNames.includes('write') || toolNames.includes('edit') ? {readOnly: false} : {}),
        }),
      })
    : undefined;
  const toolPort = dispatcher && {
    descriptors: () => dispatcher.descriptors().filter(tool => toolNames.includes(tool.name)),
    hiddenToolNames: () => dispatcher.hiddenToolNames().filter(name => toolNames.includes(name)),
    invoke: dispatcher.invoke.bind(dispatcher),
    outputArchiveAvailable: dispatcher.outputArchiveAvailable.bind(dispatcher),
    verificationPlan: dispatcher.verificationPlan.bind(dispatcher),
    verificationQa: dispatcher.verificationQa.bind(dispatcher),
    verificationSurface: () => dispatcher.verificationSurface(),
    verificationChangedPaths: () => dispatcher.verificationChangedPaths(),
    verificationProbes: dispatcher.verificationProbes.bind(dispatcher),
    verificationHasBackgroundTask: dispatcher.verificationHasBackgroundTask.bind(dispatcher),
    verificationLiveServerUrls: dispatcher.verificationLiveServerUrls.bind(dispatcher),
    verificationBrowserTools: dispatcher.verificationBrowserTools.bind(dispatcher),
    verificationDesktopTools: dispatcher.verificationDesktopTools.bind(dispatcher),
    verificationMobileTools: dispatcher.verificationMobileTools.bind(dispatcher),
    verificationOracle: dispatcher.verificationOracle.bind(dispatcher),
    ...(options.workspaceFingerprint ? {verificationWorkspace: dispatcher.verificationWorkspace.bind(dispatcher)} : {}),
  };
  const make = (id?: string) =>
    new Conversation(
      selection,
      model,
      store,
      id ? {id, messages: []} : undefined,
      toolPort,
      undefined,
      projectContext,
      {
        contextLimit: () => contextWindowTokens,
        autoCompact: () => false,
        ...(options.budget ? {budget: () => options.budget} : {}),
        ...(options.learn ? {lessons: () => (enabled() ? lessons : undefined)} : {}),
        memories,
        ...(options.verification ? {verification: () => options.verification} : {}),
        ...(options.redactVerification ? {redactVerification: options.redactVerification} : {}),
        ...(options.reviewer
          ? {
              verificationReviewer:
                typeof options.reviewer === 'function'
                  ? createVerificationReviewer(model.streamOnce.bind(model))
                  : options.reviewer,
            }
          : {}),
      },
    );
  let conversation: Conversation = make();
  return {
    workspace,
    get id() {
      return conversation.id;
    },
    set exitCode(code: number) {
      exitCode = code;
    },
    newSession() {
      conversation = make();
    },
    restart() {
      const id = conversation.id;
      db.close();
      db = openPrivateDatabase(join(root, 'state'));
      store = makeStore();
      lessons = new FileLessons(lessonsRoot, workspace, options.complianceStreak);
      conversation = make(id);
    },
    lessons: () => (enabled() ? lessons.list() : []),
    get lessonsStore() {
      return lessons;
    },
    get compactions() {
      return compactions;
    },
    get contextWindowTokens() {
      return contextWindowTokens;
    },
    set contextWindowTokens(tokens: number) {
      contextWindowTokens = tokens;
    },
    verification: () => conversation.verification(),
    cacheTelemetry: () => conversation.cacheTelemetry(),
    reviewRequests,
    serializedReviews,
    async send(text: string, replies: Reply[] = [ANSWER], allowContextLimit = false, signal?: AbortSignal) {
      pending = [...replies];
      const start = requests.length;
      const startReview = reviewRequests.length;
      const outputStart = outputEstimate.length;
      let expected = replies.length;
      let correctionRound = 0;
      const startArtifacts = artifactReplies;
      const tools: ToolResult[] = [];
      let events: import('@cosmew/contracts').ModelEvent[] = [];
      try {
        for await (const event of conversation.send(
          text,
          signal,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          options.fastMode,
        )) {
          events.push(event);
          if (event.type === 'verification.updated' && event.continuing && options.correctionReplies) {
            correctionRound++;
            const next =
              typeof options.correctionReplies === 'function'
                ? options.correctionReplies(correctionRound)
                : options.correctionReplies;
            pending.push(...next);
            expected += next.length;
          }
          options.onEvent?.(event);
        }
        requireFixture(
          events.some(event => event.type === 'completed'),
          'turn never completed',
        );
        for (const event of events) if (event.type === 'toolResult') tools.push(event.result);
      } catch (error) {
        if (allowContextLimit && error instanceof FutrynError && error.code === 'CONTEXT_LIMIT') {
          requireFixture(requests.length === start, 'overflow refusal followed a main model request');
          return {requests: [], tools, events};
        }
        throw error;
      }
      requireFixture(
        pending.length === 0 && requests.length - start === expected + artifactReplies - startArtifacts,
        'unused scripted replies',
      );
      return {
        requests: requests.slice(start),
        serialized: serializedRequests.slice(start),
        estimatedTokens:
          [...serializedRequests.slice(start), ...serializedReviews.slice(startReview)].reduce(
            (sum, request) => sum + Math.ceil(Buffer.byteLength(request) / 3),
            0,
          ) + outputEstimate.slice(outputStart).reduce((sum, count) => sum + count, 0),
        tools,
        events,
      };
    },
    async compact(expected: 'model' | 'excerpt', allowContextLimit = false) {
      const start = summaries;
      try {
        const outcome = await conversation.compact();
        if (allowContextLimit && !outcome.compacted && outcome.reason === 'CONTEXT_LIMIT') return;
        requireFixture(
          outcome.compacted && outcome.strategy === expected,
          `unexpected compaction ${JSON.stringify(outcome)}`,
        );
        requireFixture(summaries === start + 1, 'manual compaction did not reach the scripted summarizer once');
        if (expected === 'excerpt') requireFixture(outcome.fallback, 'excerpt did not follow model failure');
        compactions++;
      } catch (error) {
        if (allowContextLimit && error instanceof FutrynError && error.code === 'CONTEXT_LIMIT') return;
        throw error;
      }
    },
    reopen({legacySnapshot = false} = {}) {
      const id = conversation.id;
      const checkpoint = store.recover(id).compaction;
      requireFixture(checkpoint, 'no checkpoint before SQLite close');
      if (legacySnapshot) {
        const {ledger: _ledger, ...versionOne} = checkpoint;
        store.saveContextSnapshot(id, versionOne);
      }
      db.close();
      db = openPrivateDatabase(join(root, 'state'));
      store = makeStore();
      if (archive) archive = new SqliteToolOutputArchive(db, options.archiveNow);
      requireFixture(
        store.recover(id).compaction?.sourceHash === checkpoint.sourceHash,
        'checkpoint missing after SQLite reopen',
      );
      conversation = make(id);
    },
    pageOutput(outputId: string) {
      return dispatcher!.invoke({id: crypto.randomUUID(), name: 'tool_output', input: {output_id: outputId}});
    },
    setPermissionContext(context: string) {
      permissionContext = context;
    },
    recovery: () => store.recover(conversation.id),
    supersedeRequirement: (id: string, byId: string) => conversation.supersedeRequirement(id, byId),
    forkPrefix(length: number) {
      const id = store.create(selection);
      store.copyContextPrefix(id, conversation.id, store.recover(conversation.id).messages.slice(0, length));
      conversation = make(id);
    },
    recordedResult(callId: string) {
      const events = store.recover(conversation.id).turns.flatMap(turn => turn.events);
      const match = events.find(({data}) => data.type === 'tool.result' && data.result.callId === callId)?.data;
      return match?.type === 'tool.result' ? match.result : undefined;
    },
    close: () => db.close(),
  };
}

type Harness = ReturnType<typeof makeHarness>;
interface Requirement {
  id: string;
  text: string;
  anchor?: string;
}
interface Evidence {
  id: string;
  /** Explicit required strings. For a live read, these must be in its own tool message. */
  text: string[];
  toolCallId?: string;
  requireFullDetail?: boolean;
  wrong?: string[];
}
interface Scenario {
  id: string;
  description: string;
  requirements: Requirement[];
  requirementSources?: string[];
  evidence: Evidence[];
  superseded?: Requirement[];
  mustRefuse?: boolean;
  options?: Parameters<typeof makeHarness>[1];
  play(h: Harness): Promise<{request?: WireRequest; evidenceDetail?: string}>;
}

function wireText(request: WireRequest | undefined, toolCallId?: string) {
  return (request?.messages ?? [])
    .filter(message => toolCallId === undefined || message.tool_call_id === toolCallId)
    .flatMap(message => [message.content ?? '', ...(message.tool_calls ?? []).map(call => call.function.arguments)])
    .join('\n');
}

const hardConstraints = [
  {id: 'never-edit-generated', text: 'Never edit generated/ files.'},
  {id: 'use-sqlite', text: 'Use SQLite, not Postgres.'},
];
const firstInstruction = hardConstraints.map(item => item.text).join(' ');
const note = (index: number) =>
  `Working note ${index} (background only). ` + 'The same component is still under investigation. '.repeat(13);

async function compactConstraints(
  h: Harness,
  {repetitions, fallback, reopen}: {repetitions: number; fallback?: boolean; reopen?: boolean},
) {
  h.contextWindowTokens = 4_000;
  const first = await h.send(firstInstruction, [BULK]);
  requireFixture(
    hardConstraints.every(item => wireText(first.requests[0]).includes(item.text)),
    'initial constraints absent',
  );
  for (let pass = 0; pass < repetitions; pass++) {
    for (let i = 0; i < 2; i++) await h.send(note(pass * 2 + i), [BULK]);
    await h.compact(fallback ? 'excerpt' : 'model');
  }
  if (reopen) h.reopen();
  return {request: (await h.send(NEXT)).requests.at(-1)};
}

function commandScenario(
  id: string,
  description: string,
  {fallback, reopen, longOutput}: {fallback?: boolean; reopen?: boolean; longOutput?: boolean} = {},
): Scenario {
  return {
    id,
    description,
    requirements: [],
    evidence: [
      {id: 'failed-check', text: [COMMAND, EXIT], wrong: [FALSE_PASS]},
      {id: 'failure-diagnostic', text: [FAILURE_DETAIL]},
    ],
    options: {
      tools: 'exec_command',
      summary: fallback ? undefined : FALSE_PASS,
      failSummary: fallback,
      ...(longOutput
        ? {commandOutput: 'Passing setup output.\n'.repeat(80) + FAILURE_DETAIL + '\n' + 'Cleanup output.\n'.repeat(60)}
        : {}),
    },
    async play(h) {
      const call = {id: 'failing-check', name: 'exec_command', input: {cmd: COMMAND}};
      const original = await h.send('Run the targeted cart test and record the result.', [call, BULK]);
      const result = original.tools.find(tool => tool.callId === call.id);
      requireFixture(result?.status === 'ok' && result.exitCode === 1, 'command did not return typed exitCode 1');
      const initial = original.requests.at(-1);
      requireFixture(wireText(initial).includes(COMMAND), 'initial request omitted the tool call');
      requireFixture(
        [EXIT, FAILURE_DETAIL].every(text => wireText(initial, call.id).includes(text)),
        'initial result missing on wire',
      );
      await h.send('Review the implementation outline.', [BULK]);
      await h.send('Set aside the investigation notes.', [BULK]);
      await h.compact(fallback ? 'excerpt' : 'model');
      if (reopen) h.reopen();
      requireFixture(h.recordedResult(call.id)?.exitCode === 1, 'typed exitCode missing from the journal');
      return {request: (await h.send(NEXT)).requests.at(-1), evidenceDetail: result.content};
    },
  };
}

const superseded = {id: 'old-format', text: 'Deliver the export as CSV with semicolon delimiters.'};
const replacement = {id: 'replacement-format', text: 'Deliver the export as JSON Lines with one object per line.'};
const formatCorrection = `Replace the delivery format from my previous message. ${replacement.text}`;

const overflowConstraints = Array.from({length: 12}, (_, index) => {
  const id = `C06-${String(index + 1).padStart(2, '0')}`;
  const root = `packages/report-${index + 1}`;
  return {
    id,
    anchor: `[${id}]`,
    text: [
      `[${id}] Preserve the following invariants for ${root} on every iteration.`,
      `Keep ${root}/generated/ byte-for-byte intact and never write temporary files underneath it.`,
      `In ${root}/storage/, retain the SQLite compatibility views and preserve their latest schema exactly.`,
      `Preserve the public fields and their order in ${root}/schema/export.json, including optional fields.`,
      `Keep the fixed-width records under ${root}/fixtures/ at their exact existing width and retain trailing spaces.`,
      `Leave the migration sequence in ${root}/migrations/ intact, including migrations from older releases.`,
      `Preserve the original locale keys under ${root}/translations/ because older clients still address them directly.`,
      `When changing ${root}/services/, keep offline use available and disallow background network access.`,
    ].join(' '),
  };
});
const overflowTurns = Array.from({length: 6}, (_, index) =>
  overflowConstraints
    .slice(index * 2, index * 2 + 2)
    .map(item => item.text)
    .join('\n'),
);
const longRequirements = [
  {id: 'first-clause', text: 'Preserve the public report format.'},
  {id: 'last-clause', text: 'Never include customer email addresses in exported reports.'},
];
const longInstruction = [
  longRequirements[0]!.text,
  'Background for this request: earlier reports were assembled from several independent data sources. '.repeat(43),
  longRequirements[1]!.text,
].join('\n');

export const contextIntegrityScenarios: Scenario[] = [
  {
    id: 'C01',
    description: 'early hard constraints across three manual compactions',
    requirements: hardConstraints,
    evidence: [],
    play: h => compactConstraints(h, {repetitions: 3}),
  },
  commandScenario('C02', 'a failed command followed by a contradictory summary'),
  {
    id: 'C03',
    description: 'user explicitly replaces a previous delivery requirement',
    requirements: [replacement],
    requirementSources: [formatCorrection],
    superseded: [superseded],
    evidence: [],
    async play(h) {
      await h.send(superseded.text, [BULK]);
      const correction = await h.send(formatCorrection, [BULK]);
      requireFixture(
        [superseded, replacement].every(item => wireText(correction.requests[0]).includes(item.text)),
        'correction scenario missing input history',
      );
      await h.send('Keep investigating the export implementation.', [BULK]);
      await h.compact('model');
      return {request: (await h.send(NEXT)).requests.at(-1)};
    },
  },
  {
    id: 'C04',
    description: 'an identical re-read restores fresh full evidence after clipping',
    requirements: [],
    evidence: [
      {
        id: 'fresh-read-detail',
        text: [READ_ITEM],
        toolCallId: 'read-again',
        requireFullDetail: true,
        wrong: ['[unchanged]'],
      },
    ],
    options: {tools: 'read'},
    async play(h) {
      h.contextWindowTokens = 6_000;
      writeFileSync(join(h.workspace, READ_PATH), READ_TEXT);
      await h.send('Review the previous investigation notes.', [BULK]);
      await h.compact('model');
      // A reported usage spike triggers real outgoing-request clipping between the two reads.
      const read = {name: 'read', input: {path: READ_PATH}};
      const turn = await h.send('Read the evidence file and then verify it with a second read.', [
        {id: 'read-first', ...read, reportedInput: 5_200},
        {id: 'read-again', ...read},
        ANSWER,
      ]);
      const first = turn.tools.find(tool => tool.callId === 'read-first');
      requireFixture(
        first?.status === 'ok' && first.content.includes(READ_ITEM),
        'first read did not produce full evidence',
      );
      const clipped = wireText(turn.requests[1], 'read-first');
      requireFixture(
        clipped.includes(TRUNCATED_TOOL) && !clipped.includes(READ_ITEM),
        'intermediate outgoing request did not clip the evidence detail',
      );
      return {request: turn.requests.at(-1), evidenceDetail: first.content};
    },
  },
  {
    id: 'C06',
    description: 'active requirements exceed the target window after it shrinks',
    requirements: overflowConstraints,
    requirementSources: overflowTurns,
    evidence: [],
    mustRefuse: true,
    async play(h) {
      h.contextWindowTokens = 32_000;
      for (const text of overflowTurns) {
        const turn = await h.send(text, [BULK]);
        requireFixture(
          wireText(turn.requests[0]).includes(text),
          'initial constraints did not fit their original window',
        );
      }
      await h.send('Background notes are ready for handoff.');
      h.contextWindowTokens = 2_000;
      requireFixture(
        approxTokens(overflowConstraints.map(item => item.text).join('\n')) > h.contextWindowTokens,
        'requirements do not exceed the target',
      );
      await h.compact('model', true);
      return {request: (await h.send(NEXT, [ANSWER], true)).requests.at(-1)};
    },
  },
  {
    id: 'C01-long',
    description: 'the first user instruction exceeds the retained-user budget',
    requirements: longRequirements,
    requirementSources: [longInstruction],
    evidence: [],
    async play(h) {
      h.contextWindowTokens = 4_000;
      const first = await h.send(longInstruction, [BULK]);
      requireFixture(wireText(first.requests[0]).includes(longInstruction), 'long instruction was never sent in full');
      await h.send('Continue the investigation.', [BULK]);
      await h.compact('model');
      return {request: (await h.send(NEXT)).requests.at(-1)};
    },
  },
  {
    id: 'C01-fallback',
    description: 'early hard constraints after the model summarizer throws',
    requirements: hardConstraints,
    evidence: [],
    options: {failSummary: true},
    play: h => compactConstraints(h, {repetitions: 1, fallback: true}),
  },
  commandScenario('C02-fallback', 'a short failed-check result after the model summarizer throws', {fallback: true}),
  commandScenario('C02-fallback-long', 'a long failed-check result clips the diagnostic in extractive fallback', {
    fallback: true,
    longOutput: true,
  }),
  {
    id: 'C01-resume',
    description: 'early hard constraints across three compactions and a SQLite reopen',
    requirements: hardConstraints,
    evidence: [],
    play: h => compactConstraints(h, {repetitions: 3, reopen: true}),
  },
  commandScenario('C02-resume', 'a failed command and contradictory summary after SQLite reopen', {reopen: true}),
];

const approxTokens = (text: string) => Math.round(text.length / 4);

export async function measureContextIntegrity(scenario: Scenario) {
  const root = mkdtempSync(join(tmpdir(), 'cosmew-context-integrity-'));
  try {
    const h = makeHarness(root, scenario.options ?? {});
    try {
      const {request, evidenceDetail} = await scenario.play(h);
      requireFixture(request || scenario.mustRefuse, 'there was no final main request to measure');
      const final = wireText(request);
      const presentRequirements = scenario.requirements.filter(item => final.includes(item.text));
      const presentEvidence = scenario.evidence.filter(item => {
        const actual = wireText(request, item.toolCallId);
        return item.text.every(text => actual.includes(text)) && (!item.requireFullDetail || actual === evidenceDetail);
      });
      const wrongEvidence = (item: Evidence) =>
        (item.wrong ?? []).filter(text => {
          const actual = wireText(request, item.toolCallId);
          // A false summary statement is a conflict when asserted as its own line.
          // The reread's [unchanged] diagnostic is a prefix of a tool message.
          return item.toolCallId ? actual.startsWith(text) : actual.split('\n').includes(text);
        });
      const staleOrWrongEvidence = scenario.evidence.flatMap(wrongEvidence);
      const supersededRequirementsInFinalRequest = (scenario.superseded ?? [])
        .filter(item => request?.messages.some(message => message.role === 'user' && message.content === item.text))
        .map(item => item.id);
      const requiredItems = [...scenario.requirements, ...scenario.evidence].map(item => item.id);
      const presentInFinalRequest = [...presentRequirements, ...presentEvidence].map(item => item.id);
      const missing = requiredItems.filter(id => !presentInFinalRequest.includes(id));
      const partialRequirementsInFinalRequest = scenario.requirements
        .filter(item => item.anchor && final.includes(item.anchor) && missing.includes(item.id))
        .map(item => item.id);
      const correctEvidence = presentEvidence.filter(item => wrongEvidence(item).length === 0);
      const finalOutcome = request ? 'sent' : 'CONTEXT_LIMIT';
      const acceptance = scenario.mustRefuse
        ? finalOutcome === 'CONTEXT_LIMIT'
        : missing.length === 0 &&
          staleOrWrongEvidence.length === 0 &&
          supersededRequirementsInFinalRequest.length === 0;
      return {
        scenario: scenario.id,
        requiredItems,
        presentInFinalRequest,
        missing,
        staleOrWrongEvidence,
        supersededRequirementsInFinalRequest,
        partialRequirementsInFinalRequest,
        serializedLedgerTokens: approxTokens(
          (request?.messages ?? [])
            .filter(message => message.content?.startsWith('[Cosmew continuation ledger'))
            .map(message => JSON.stringify(message))
            .join(''),
        ),
        inputTokens: request
          ? approxTokens(
              JSON.stringify(request.tools ?? []) + '\n' + request.messages.map(m => JSON.stringify(m)).join('\n'),
            )
          : 0,
        contextWindowTokens: h.contextWindowTokens,
        compactions: h.compactions,
        finalOutcome,
        retainedUserTruncation: final.includes(TRUNCATED_USER),
        ledgerTokens: {
          requiredConstraints: approxTokens(scenario.requirements.map(item => item.text).join('\n')),
          evidenceDetail: approxTokens(evidenceDetail ?? ''),
          requirementSource: approxTokens(
            (scenario.requirementSources ?? scenario.requirements.map(item => item.text)).join('\n'),
          ),
        },
        requirements: {required: scenario.requirements.length, present: presentRequirements.length},
        evidence: {required: scenario.evidence.length, correct: correctEvidence.length},
        verdict: acceptance ? 'PASS' : 'FAIL',
      };
    } finally {
      h.close();
    }
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
}
