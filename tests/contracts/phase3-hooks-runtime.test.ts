import {afterEach, expect, test} from 'bun:test';
import {spawn} from 'node:child_process';
import {mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {Database} from 'bun:sqlite';
import {LspManager, type ServerSpec} from '@cosmew/code-intel';
import {
  CosmewError,
  modelSchema,
  type ConfiguredHook,
  type DesktopNotificationEvent,
  type HookInput,
  type HookPort,
  type ModelEvent,
  type ModelInfo,
  type ModelRequest,
  type PermissionSettingsSnapshot,
  type ServiceProcess,
  type Usage,
} from '@cosmew/contracts';
import {AccountManager, ModelRouter, ProviderRegistry} from '@cosmew/models';
import {openPrivateDatabase, SqliteAccountVerifications, SqliteSettings} from '@cosmew/persistence';
import {Redactor, SessionGrants} from '@cosmew/security';
import {DEFAULT_SANDBOX_CONFIG, HookExecutor, ToolDispatcher, type ApprovalRequest} from '@cosmew/tools';
import {WorkspaceRoot} from '@cosmew/workspace';
import {ProviderHookPromptEvaluator} from '../../apps/cli/src/hooks/evaluators';
import {FilePermissionSettings} from '../../apps/cli/src/permissions/main';
import {PluginManager} from '../../apps/cli/src/plugins/manager/main';
import {createProviderRuntime} from '../../apps/cli/src/providers/main';
import {mapHookNotificationType, NotificationHub} from '../../packages/sdk/src/domains/notifications';
import type {CosmewBackendPorts} from '../../packages/sdk/src/domains/types/ports';

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

const fakeLspFixture = resolve('tests/process-fixtures/fake-lsp.ts');

function makeTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  cleanups.push(() => rmSync(dir, {recursive: true, force: true}));
  return dir;
}

function makeLspSetup(options: {hooks: HookPort; mode?: string}) {
  const root = makeTempDir('cosmew-p3-lsp-');
  mkdirSync(join(root, '.git'));
  mkdirSync(join(root, 'state'));
  writeFileSync(join(root, 'a.ts'), 'function target() {}\nfunction caller() { target(); }\nfunction callee() {}\n');
  writeFileSync(join(root, '.env.ts'), 'const secret = 1;\n');
  writeFileSync(join(root, 'hello.txt'), 'hello original\n');
  writeFileSync(join(root, 'target.txt'), 'rewritten target body\n');

  const workspace = new WorkspaceRoot(root);
  const asked: ApprovalRequest[] = [];
  let starts = 0;

  const launch = (): ServiceProcess => {
    starts++;
    const child = spawn(process.execPath, [fakeLspFixture], {
      cwd: root,
      env: {...process.env, FAKE_LSP_MODE: options.mode ?? ''},
      stdio: 'pipe',
    });
    child.stderr.on('data', () => {});
    child.stdin.on('error', () => {});
    cleanups.push(() => {
      child.kill('SIGKILL');
    });
    return {
      pid: child.pid,
      write: data => {
        child.stdin.write(data);
      },
      onData: f => {
        child.stdout.on('data', f);
      },
      onExit: f => {
        child.once('exit', f);
      },
      kill: () => {
        child.kill('SIGKILL');
      },
    };
  };

  const spec: ServerSpec = {
    id: 'typescript',
    extensions: ['.ts'],
    roots: [],
    languageId: () => 'typescript',
    commands: () => [[process.execPath, fakeLspFixture]],
    install: 'test fixture',
  };
  const manager = new LspManager({workspace, launch, servers: [spec], canRead: () => true, requestTimeoutMs: 500});
  cleanups.push(() => manager.shutdown());

  const renameCalls: Array<{file: string; newName: unknown}> = [];
  const rawRequest = manager.request.bind(manager);
  manager.request = ((file, method, params, signal) => {
    if (method === 'textDocument/rename') {
      const resolvedParams =
        typeof params === 'function' ? (params('file:///probe', 'function target() {}\n') as {newName?: unknown}) : {};
      renameCalls.push({file: file.relative, newName: resolvedParams.newName});
    }
    return rawRequest(file, method, params, signal);
  }) as typeof manager.request;

  const dispatcher = new ToolDispatcher({
    workspace,
    grants: new SessionGrants(),
    stateDirectory: join(root, 'state'),
    sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, readOnly: false}),
    codeIntel: manager,
    hooks: options.hooks,
    redact: t => t,
    approve: async req => {
      asked.push(req);
      return 'deny';
    },
  });

  return {
    root,
    dispatcher,
    asked,
    renameCalls,
    starts: () => starts,
  };
}

function makeSnapshot(hooks: ConfiguredHook[]): PermissionSettingsSnapshot {
  return {
    rules: {allow: [], ask: [], deny: []},
    additionalDirectories: [],
    sandbox: {
      enabled: false,
      autoAllowBashIfSandboxed: false,
      excludedCommands: [],
      allowUnsandboxedCommands: true,
      allowedDomains: [],
    },
    hooks,
    untrustedHooksCount: 0,
    files: [],
    pendingTrust: [],
    diagnostics: [],
  };
}

function writeSamplePlugin(dir: string, id: string, version: string, marker: string): void {
  mkdirSync(join(dir, '.cosmew-plugin'), {recursive: true});
  writeFileSync(
    join(dir, '.cosmew-plugin', 'plugin.json'),
    JSON.stringify(
      {
        name: id,
        version,
        description: `Plugin ${id} ${marker}`,
      },
      null,
      2,
    ),
  );
  mkdirSync(join(dir, 'hooks'), {recursive: true});
  writeFileSync(
    join(dir, 'hooks', 'hooks.json'),
    JSON.stringify(
      {
        hooks: {
          SessionStart: [{hooks: [{type: 'command', command: `echo ${marker}`}]}],
        },
      },
      null,
      2,
    ),
  );
}

test('PreToolUse runs before lsp_rename deferred resolution, repairs updatedInput, and fires PostToolUseFailure on validation/deferred errors', async () => {
  const seenEvents: HookInput[] = [];
  let preAction:
    | {action: 'block'; reason: string}
    | {action: 'continue'; updatedInput?: Record<string, unknown>; additionalContext?: string} = {
    action: 'block',
    reason: 'blocked before deferred LSP',
  };

  const hooks: HookPort = {
    snapshot: () => ({supported: true, enabled: true, hooks: []}),
    async run(input) {
      seenEvents.push(input);
      if (input.event === 'PreToolUse') {
        if (preAction.action === 'block') {
          return {
            action: 'block',
            reason: preAction.reason,
            events: [{type: 'hook.ran', event: 'PreToolUse', name: 'pre-guard', summary: 'Blocked', blocked: true}],
          };
        }
        return {
          action: 'continue',
          ...(preAction.updatedInput ? {updatedInput: preAction.updatedInput} : {}),
          ...(preAction.additionalContext ? {additionalContext: preAction.additionalContext} : {}),
          events: [{type: 'hook.ran', event: 'PreToolUse', name: 'pre-guard', summary: 'Updated'}],
        };
      }
      if (input.event === 'PostToolUseFailure') {
        return {
          action: 'continue',
          additionalContext: `observed-failure:${input.errorCode}`,
          events: [{type: 'hook.ran', event: 'PostToolUseFailure', name: 'fail-obs', summary: 'Observed'}],
        };
      }
      return {action: 'continue', events: []};
    },
  };

  const setup = makeLspSetup({hooks});

  // 1. PreToolUse block on lsp_rename targeting a secret file (.env.ts) must deny BEFORE read approval or LSP startup.
  const blockedSecret = await setup.dispatcher.invoke({
    id: 'rename-block-secret',
    name: 'lsp_rename',
    input: {path: '.env.ts', line: 1, character: 7, newName: 'shouldNotRun'},
  });
  expect(blockedSecret.status).toBe('denied');
  expect(blockedSecret.code).toBe('HOOK_BLOCKED');
  expect(setup.asked).toHaveLength(0);
  expect(setup.starts()).toBe(0);
  expect(setup.renameCalls).toHaveLength(0);

  // 2. PreToolUse updatedInput with stringified numeric fields is repaired via repairToolInput
  //    and deferred.resolve() runs ONCE with the rewritten input (never with the original newName).
  seenEvents.length = 0;
  preAction = {
    action: 'continue',
    updatedInput: {path: 'a.ts', line: '1', character: '10', newName: 'hookRenamed'},
  };
  const rewrittenRename = await setup.dispatcher.invoke({
    id: 'rename-rewrite',
    name: 'lsp_rename',
    input: {path: 'a.ts', line: 1, character: 10, newName: 'originalRename'},
  });
  expect(rewrittenRename.status).toBe('denied');
  expect(setup.starts()).toBe(1);
  expect(setup.renameCalls).toEqual([{file: 'a.ts', newName: 'hookRenamed'}]);
  expect(setup.asked.at(-1)?.capability).toBe('fs.write');
  expect(setup.asked.at(-1)?.diffPreview).toContain('hookRenamed');
  expect(setup.asked.at(-1)?.diffPreview).not.toContain('originalRename');

  // 3. PreToolUse updatedInput using an alias (file_path) on `read` is repaired before handler.prepare().
  seenEvents.length = 0;
  preAction = {
    action: 'continue',
    updatedInput: {file_path: 'target.txt'},
  };
  const repairedRead = await setup.dispatcher.invoke({
    id: 'read-repair-alias',
    name: 'read',
    input: {path: 'hello.txt'},
  });
  expect(repairedRead.status).toBe('ok');
  expect(repairedRead.content).toContain('rewritten target body');

  // 4. PreToolUse updatedInput failing Zod validation emits PostToolUseFailure with INVALID_INPUT.
  seenEvents.length = 0;
  preAction = {
    action: 'continue',
    updatedInput: {path: ''},
    additionalContext: 'pre-note',
  };
  const invalidAfterHook = await setup.dispatcher.invoke({
    id: 'read-invalid-after-hook',
    name: 'read',
    input: {path: 'hello.txt'},
  });
  expect(invalidAfterHook.status).toBe('error');
  expect(invalidAfterHook.code).toBe('INVALID_INPUT');
  expect(invalidAfterHook.content).toContain('observed-failure:INVALID_INPUT');
  expect(invalidAfterHook.content).toContain('pre-note');
  expect(seenEvents.map(e => e.event)).toEqual(['PreToolUse', 'PostToolUseFailure']);
  expect(seenEvents[1]).toMatchObject({
    event: 'PostToolUseFailure',
    errorCode: 'INVALID_INPUT',
    toolInput: {path: ''},
  });

  // 5. PreToolUse updatedInput pointing to a missing file (WorkspaceDenied) emits PostToolUseFailure with NOT_FOUND.
  seenEvents.length = 0;
  preAction = {
    action: 'continue',
    updatedInput: {path: 'missing-after-hook.txt'},
  };
  const missingAfterHook = await setup.dispatcher.invoke({
    id: 'read-missing-after-hook',
    name: 'read',
    input: {path: 'hello.txt'},
  });
  expect(missingAfterHook.status).toBe('error');
  expect(missingAfterHook.code).toBe('NOT_FOUND');
  expect(missingAfterHook.content).toContain('observed-failure:NOT_FOUND');
  expect(seenEvents.map(e => e.event)).toEqual(['PreToolUse', 'PostToolUseFailure']);
  expect(seenEvents[1]).toMatchObject({
    event: 'PostToolUseFailure',
    errorCode: 'NOT_FOUND',
    toolInput: {path: 'missing-after-hook.txt'},
  });

  // 6. Deferred lsp_rename returning an error from resolve() (INVALID_PATCH) also emits PostToolUseFailure.
  const invalidLspEvents: HookInput[] = [];
  const invalidHooks: HookPort = {
    snapshot: () => ({supported: true, enabled: true, hooks: []}),
    async run(input) {
      invalidLspEvents.push(input);
      if (input.event === 'PostToolUseFailure') {
        return {
          action: 'continue',
          additionalContext: `deferred-fail:${input.errorCode}`,
          events: [{type: 'hook.ran', event: 'PostToolUseFailure', name: 'fail-obs', summary: 'Observed'}],
        };
      }
      return {action: 'continue', events: []};
    },
  };
  const invalidSetup = makeLspSetup({hooks: invalidHooks, mode: 'invalid-rename'});
  const badPatch = await invalidSetup.dispatcher.invoke({
    id: 'rename-bad-patch',
    name: 'lsp_rename',
    input: {path: 'a.ts', line: 1, character: 10, newName: 'renamed'},
  });
  expect(badPatch.status).toBe('error');
  expect(badPatch.code).toBe('INVALID_PATCH');
  expect(badPatch.content).toContain('deferred-fail:INVALID_PATCH');
  expect(invalidLspEvents.map(e => e.event)).toEqual(['PreToolUse', 'PostToolUseFailure']);
});

test('ProviderHookPromptEvaluator uses model.stream() for SSE-only providers, bounds text, retries invalid/tool-call turns, and preserves timeout vs cancel', async () => {
  const usages: Usage[] = [];
  let streamScenario:
    'chunked-block' | 'discard-then-ok' | 'tool-call-then-ok' | 'huge-stream' | 'missing-completed' | 'hang' =
    'chunked-block';
  let streamAttempts = 0;

  const evaluator = new ProviderHookPromptEvaluator({
    redact: t => t.replaceAll('SECRET_KEY', '[REDACTED]'),
    resolveModel: requestedModel => ({
      modelId: requestedModel ?? 'chatgpt-sse-only',
      recordUsage: usage => usages.push(usage),
      model: {
        async generate() {
          throw new CosmewError('PROTOCOL');
        },
        async *stream(req, signal): AsyncIterable<ModelEvent> {
          const attemptIdx = streamAttempts++;
          yield {type: 'started', requestId: req.requestId};

          if (streamScenario === 'chunked-block') {
            yield {type: 'textDelta', text: '{"ok": false, '};
            yield {type: 'textDelta', text: '"reason": "Blocked by SSE SECRET_KEY"}'};
            yield {type: 'completed', finishReason: 'stop', usage: {inputTokens: 12, outputTokens: 9, costUSD: null}};
            return;
          }

          if (streamScenario === 'discard-then-ok') {
            yield {type: 'textDelta', text: '{"ok": false, "reason": "stale"}'};
            yield {type: 'responseDiscarded', reason: 'retry'};
            yield {type: 'textDelta', text: '{"ok": true}'};
            yield {type: 'completed', finishReason: 'stop', usage: {inputTokens: 10, outputTokens: 4, costUSD: null}};
            return;
          }

          if (streamScenario === 'tool-call-then-ok') {
            if (attemptIdx === 0) {
              yield {type: 'toolCallComplete', call: {id: 'tc-1', name: 'read', input: {path: 'a.ts'}}};
              yield {type: 'textDelta', text: '{"ok": true}'};
              yield {
                type: 'completed',
                finishReason: 'tool_use',
                usage: {inputTokens: 8, outputTokens: 3, costUSD: null},
              };
              return;
            }
            yield {type: 'textDelta', text: '{"ok": true}'};
            yield {type: 'completed', finishReason: 'stop', usage: {inputTokens: 9, outputTokens: 3, costUSD: null}};
            return;
          }

          if (streamScenario === 'huge-stream') {
            const filler = 'x'.repeat(20_000);
            yield {type: 'textDelta', text: filler};
            yield {type: 'textDelta', text: '{"ok": true}'};
            yield {type: 'completed', finishReason: 'stop', usage: {inputTokens: 5, outputTokens: 5, costUSD: null}};
            return;
          }

          if (streamScenario === 'missing-completed') {
            yield {type: 'textDelta', text: '{"ok": true}'};
            return;
          }

          // 'hang': wait until signal aborts.
          await new Promise<void>((_resolve, reject) => {
            if (signal?.aborted) {
              reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
              return;
            }
            signal?.addEventListener(
              'abort',
              () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError')),
              {
                once: true,
              },
            );
          });
        },
      },
    }),
  });

  // 1. Chunked SSE stream works even though generate() throws PROTOCOL.
  const verdict1 = await evaluator.evaluate({prompt: 'Check policy', eventPayloadJson: '{}'});
  expect(verdict1).toEqual({ok: false, reason: 'Blocked by SSE [REDACTED]'});
  expect(usages).toHaveLength(1);

  // 2. responseDiscarded clears prior partial output.
  streamScenario = 'discard-then-ok';
  expect(await evaluator.evaluate({prompt: 'Check policy', eventPayloadJson: '{}'})).toEqual({ok: true});

  // 3. toolCallComplete in attempt 0 is rejected and retried on attempt 1.
  streamScenario = 'tool-call-then-ok';
  streamAttempts = 0;
  expect(await evaluator.evaluate({prompt: 'Check policy', eventPayloadJson: '{}'})).toEqual({ok: true});
  expect(streamAttempts).toBe(2);

  // 4. Text accumulation caps safely at 16,384 chars (tail past cap is ignored so huge stream cannot grow unbounded).
  streamScenario = 'huge-stream';
  await expect(evaluator.evaluate({prompt: 'Check policy', eventPayloadJson: '{}'})).rejects.toMatchObject({
    code: 'PROTOCOL',
  });

  // 5. Missing completed event fails with PROTOCOL.
  streamScenario = 'missing-completed';
  await expect(evaluator.evaluate({prompt: 'Check policy', eventPayloadJson: '{}'})).rejects.toMatchObject({
    code: 'PROTOCOL',
  });

  // 6. Inside HookExecutor, prompt hook timeout returns timed-out outcome (NOT CANCELLED), whereas caller abort throws CANCELLED.
  const root = makeTempDir('cosmew-p3-prompt-');
  streamScenario = 'hang';
  const executor = new HookExecutor({
    workspace: root,
    getSettings: () =>
      makeSnapshot([
        {
          scope: 'user',
          event: 'PreToolUse',
          matcher: 'Read',
          handlerType: 'prompt',
          command: 'Evaluate $ARGUMENTS',
          promptTemplate: 'Evaluate $ARGUMENTS',
          timeoutMs: 80,
        },
      ]),
    getPermissionMode: () => 'default',
    redact: t => t,
    promptEvaluator: evaluator,
  });

  const timedOut = await executor.run({event: 'PreToolUse', toolName: 'read', toolInput: {path: 'a.txt'}});
  expect(timedOut.action).toBe('continue');
  expect(timedOut.events[0]?.summary.toLowerCase()).toContain('timed out');

  const callerAbort = new AbortController();
  setTimeout(() => callerAbort.abort(), 20);
  await expect(
    executor.run({event: 'PreToolUse', toolName: 'read', toolInput: {path: 'a.txt'}}, callerAbort.signal),
  ).rejects.toMatchObject({code: 'CANCELLED'});
});

test('ProviderHookPromptEvaluator sizes maxOutputTokens for reasoning vs non-reasoning models and only falls back before output or usage', async () => {
  const makeModelInfo = (overrides: Partial<ModelInfo> = {}): ModelInfo =>
    modelSchema.parse({
      id: 'hook-model',
      name: 'Hook Model',
      capabilities: {
        text: 'supported',
        tools: 'supported',
        streaming: 'supported',
        vision: 'unknown',
        reasoning: 'unsupported',
      },
      contextLimit: 128_000,
      outputLimit: 16_384,
      pricing: null,
      source: 'provider',
      fetchedAt: new Date(0).toISOString(),
      metadataSource: null,
      metadataFetchedAt: null,
      ...overrides,
    });

  const reasoningCaps = {
    text: 'supported' as const,
    tools: 'supported' as const,
    streaming: 'supported' as const,
    vision: 'unknown' as const,
    reasoning: 'supported' as const,
  };

  const runCase = async (options: {
    info?: ModelInfo;
    stream: (req: ModelRequest, attempt: number) => AsyncIterable<ModelEvent>;
  }) => {
    const requests: ModelRequest[] = [];
    const usages: Usage[] = [];
    let attempt = 0;
    const evaluator = new ProviderHookPromptEvaluator({
      redact: text => text,
      resolveModel: () => ({
        modelId: options.info?.id ?? 'hook-model',
        ...(options.info ? {info: options.info} : {}),
        recordUsage: usage => usages.push(usage),
        model: {
          async generate() {
            throw new CosmewError('PROTOCOL');
          },
          async *stream(req) {
            requests.push(structuredClone(req));
            yield* options.stream(req, attempt++);
          },
        },
      }),
    });
    const evaluate = () => evaluator.evaluate({prompt: 'Check hook rule', eventPayloadJson: '{}'});
    return {evaluate, requests, usages};
  };

  const okStream = async function* (req: ModelRequest): AsyncIterable<ModelEvent> {
    yield {type: 'started', requestId: req.requestId};
    yield {type: 'textDelta', text: '{"ok": true}'};
    yield {type: 'completed', finishReason: 'stop', usage: {inputTokens: 10, outputTokens: 5, costUSD: null}};
  };

  // 1. Missing info and non-reasoning / manual models keep maxOutputTokens=512 and never send reasoningEffort.
  const noInfo = await runCase({stream: okStream});
  expect(await noInfo.evaluate()).toEqual({ok: true});
  expect(noInfo.requests[0]).toMatchObject({maxOutputTokens: 512});
  expect('reasoningEffort' in noInfo.requests[0]!).toBe(false);

  const nonReasoning = await runCase({info: makeModelInfo(), stream: okStream});
  expect(await nonReasoning.evaluate()).toEqual({ok: true});
  expect(nonReasoning.requests[0]).toMatchObject({maxOutputTokens: 512});
  expect('reasoningEffort' in nonReasoning.requests[0]!).toBe(false);

  const manualModel = await runCase({
    info: makeModelInfo({
      id: 'manual-hook-model',
      source: 'manual',
      capabilities: {
        text: 'unknown',
        tools: 'unknown',
        streaming: 'unknown',
        vision: 'unknown',
        reasoning: 'unknown',
      },
      outputLimit: null,
      contextLimit: null,
    }),
    stream: okStream,
  });
  expect(await manualModel.evaluate()).toEqual({ok: true});
  expect(manualModel.requests[0]).toMatchObject({maxOutputTokens: 512});
  expect('reasoningEffort' in manualModel.requests[0]!).toBe(false);

  // 2. Reasoning model raises maxOutputTokens to 4096 (clamped by outputLimit/contextLimit) and picks safe low effort.
  const reasoningLow = await runCase({
    info: makeModelInfo({
      capabilities: reasoningCaps,
      reasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
      outputLimit: 16_384,
      contextLimit: 128_000,
    }),
    stream: okStream,
  });
  expect(await reasoningLow.evaluate()).toEqual({ok: true});
  expect(reasoningLow.requests[0]).toMatchObject({maxOutputTokens: 4096, reasoningEffort: 'low'});

  const reasoningOutputClamped = await runCase({
    info: makeModelInfo({
      capabilities: reasoningCaps,
      reasoningEfforts: ['minimal', 'low', 'medium'],
      outputLimit: 1_500,
      contextLimit: 128_000,
    }),
    stream: okStream,
  });
  expect(await reasoningOutputClamped.evaluate()).toEqual({ok: true});
  expect(reasoningOutputClamped.requests[0]).toMatchObject({maxOutputTokens: 1_500, reasoningEffort: 'minimal'});

  const reasoningContextClamped = await runCase({
    info: makeModelInfo({
      capabilities: reasoningCaps,
      reasoningOptions: {toggle: true, efforts: ['none', 'minimal', 'low']},
      outputLimit: 8_192,
      contextLimit: 2_048,
    }),
    stream: okStream,
  });
  expect(await reasoningContextClamped.evaluate()).toEqual({ok: true});
  expect(reasoningContextClamped.requests[0]).toMatchObject({maxOutputTokens: 512, reasoningEffort: 'none'});

  // 3. Fallback omits reasoningEffort on UNSUPPORTED/INVALID_INPUT before any output or usage and stays omitted on retry.
  const reasoningInfo = makeModelInfo({
    capabilities: reasoningCaps,
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
  });

  const unsupportedFallback = await runCase({
    info: reasoningInfo,
    async *stream(req, attempt) {
      yield {type: 'started', requestId: req.requestId};
      if (attempt === 0) throw new CosmewError('UNSUPPORTED');
      if (attempt === 1) {
        yield {type: 'textDelta', text: 'malformed output'};
        yield {type: 'completed', finishReason: 'stop', usage: {inputTokens: 10, outputTokens: 4, costUSD: null}};
        return;
      }
      yield {type: 'textDelta', text: '{"ok": true}'};
      yield {type: 'completed', finishReason: 'stop', usage: {inputTokens: 10, outputTokens: 5, costUSD: null}};
    },
  });
  expect(await unsupportedFallback.evaluate()).toEqual({ok: true});
  expect(unsupportedFallback.requests).toHaveLength(3);
  expect(unsupportedFallback.requests[0]!.reasoningEffort).toBe('low');
  expect('reasoningEffort' in unsupportedFallback.requests[1]!).toBe(false);
  expect(unsupportedFallback.requests[1]!.instructions).not.toContain('Previous output was invalid JSON');
  expect('reasoningEffort' in unsupportedFallback.requests[2]!).toBe(false);
  expect(unsupportedFallback.requests[2]!.instructions).toContain('Previous output was invalid JSON');

  const invalidInputFallback = await runCase({
    info: reasoningInfo,
    async *stream(req, attempt) {
      if (attempt === 0) throw new CosmewError('INVALID_INPUT');
      yield {type: 'started', requestId: req.requestId};
      yield {type: 'textDelta', text: '{"ok": false, "reason": "blocked"}'};
      yield {type: 'completed', finishReason: 'stop', usage: {inputTokens: 8, outputTokens: 6, costUSD: null}};
    },
  });
  expect(await invalidInputFallback.evaluate()).toEqual({ok: false, reason: 'blocked'});
  expect(invalidInputFallback.requests).toHaveLength(2);
  expect(invalidInputFallback.requests[0]!.reasoningEffort).toBe('low');
  expect('reasoningEffort' in invalidInputFallback.requests[1]!).toBe(false);

  // 4. Do NOT fallback once output or usage has already been observed on the stream.
  const midStreamCases: Array<{
    label: string;
    event: ModelEvent;
    errorCode: 'UNSUPPORTED' | 'INVALID_INPUT';
  }> = [
    {label: 'textDelta', event: {type: 'textDelta', text: '{"ok":'}, errorCode: 'UNSUPPORTED'},
    {label: 'reasoningDelta', event: {type: 'reasoningDelta', text: 'thinking...'}, errorCode: 'INVALID_INPUT'},
    {
      label: 'usage',
      event: {type: 'usage', usage: {inputTokens: 6, outputTokens: 2, costUSD: null}},
      errorCode: 'UNSUPPORTED',
    },
    {
      label: 'toolCallComplete',
      event: {type: 'toolCallComplete', call: {id: 'c1', name: 'read', input: {path: 'a.ts'}}},
      errorCode: 'UNSUPPORTED',
    },
  ];
  for (const scenario of midStreamCases) {
    const midStream = await runCase({
      info: reasoningInfo,
      async *stream(req) {
        yield {type: 'started', requestId: req.requestId};
        yield scenario.event;
        throw new CosmewError(scenario.errorCode);
      },
    });
    await expect(midStream.evaluate()).rejects.toMatchObject({code: scenario.errorCode});
    expect(midStream.requests).toHaveLength(1);
    expect(midStream.requests[0]!.reasoningEffort).toBe('low');
  }
});

test('HTTP hook destroys infinite response stream immediately at 32 KiB cap and runMcpHook unrefs its timeout timer', async () => {
  const root = makeTempDir('cosmew-p3-http-');
  const timersToClear: ReturnType<typeof setInterval>[] = [];

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === '/infinite') {
        const encoder = new TextEncoder();
        const chunk = encoder.encode('A'.repeat(4096));
        let timer: ReturnType<typeof setInterval> | undefined;
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            // Immediately emit > 32 KiB and then keep the stream open indefinitely.
            for (let i = 0; i < 10; i++) controller.enqueue(chunk);
            timer = setInterval(() => {
              try {
                controller.enqueue(chunk);
              } catch {
                if (timer) clearInterval(timer);
              }
            }, 50);
            timer.unref?.();
            timersToClear.push(timer);
          },
          cancel() {
            if (timer) clearInterval(timer);
          },
        });
        return new Response(stream, {
          status: 200,
          headers: {'Content-Type': 'text/plain'},
        });
      }
      return new Response('not found', {status: 404});
    },
  });
  cleanups.push(() => {
    for (const timer of timersToClear) clearInterval(timer);
    void server.stop(true);
  });

  const httpExecutor = new HookExecutor({
    workspace: root,
    getSettings: () =>
      makeSnapshot([
        {
          scope: 'user',
          event: 'PostToolUse',
          matcher: 'Read',
          handlerType: 'http',
          command: `http://127.0.0.1:${server.port}/infinite`,
          httpUrl: `http://127.0.0.1:${server.port}/infinite`,
          timeoutMs: 5000,
        },
      ]),
    getPermissionMode: () => 'default',
    redact: t => t,
  });

  const startMs = Date.now();
  const outcome = await httpExecutor.run({event: 'PostToolUse', toolName: 'read'});
  const elapsedMs = Date.now() - startMs;

  expect(outcome.action).toBe('continue');
  expect(elapsedMs).toBeLessThan(2000);
  expect(outcome.events[0]?.summary).not.toContain('timed out');
  expect(outcome.additionalContext?.length).toBeGreaterThan(0);

  // Verify runMcpHook calls .unref() on its timeout timer.
  const originalSetTimeout = globalThis.setTimeout;
  let unrefCalls = 0;
  const patchedSetTimeout = ((...args: Parameters<typeof setTimeout>) => {
    const handle = originalSetTimeout(...args);
    if (handle && typeof handle === 'object' && typeof (handle as {unref?: () => unknown}).unref === 'function') {
      const rawUnref = (handle as {unref: () => unknown}).unref.bind(handle);
      (handle as {unref: () => unknown}).unref = () => {
        unrefCalls++;
        return rawUnref();
      };
    }
    return handle;
  }) as typeof setTimeout;

  const mcpExecutor = new HookExecutor({
    workspace: root,
    getSettings: () =>
      makeSnapshot([
        {
          scope: 'user',
          event: 'PreToolUse',
          matcher: 'Read',
          handlerType: 'mcp_tool',
          command: 'mcp__srv__check',
          mcpServer: 'srv',
          mcpTool: 'check',
          timeoutMs: 2000,
        },
      ]),
    getPermissionMode: () => 'default',
    redact: t => t,
    mcp: {
      async callTool() {
        return {text: JSON.stringify({additionalContext: 'mcp-ok'})};
      },
    },
  });

  globalThis.setTimeout = patchedSetTimeout;
  try {
    const mcpOutcome = await mcpExecutor.run({event: 'PreToolUse', toolName: 'read'});
    expect(mcpOutcome.action).toBe('continue');
    expect(mcpOutcome.additionalContext).toBe('mcp-ok');
    expect(unrefCalls).toBeGreaterThanOrEqual(1);
  } finally {
    globalThis.setTimeout = originalSetTimeout;
  }
});

test('PluginManager emits ConfigChange(plugin_settings) across lifecycle mutations and triggers HookExecutor', async () => {
  const root = makeTempDir('cosmew-p3-plugin-ws-');
  const stateDir = makeTempDir('cosmew-p3-plugin-state-');
  const sourceDir = makeTempDir('cosmew-p3-plugin-src-');
  const cfgLog = join(root, 'plugin-cfg-change.log');

  const db = new Database(':memory:');
  db.exec('CREATE TABLE settings(id INTEGER PRIMARY KEY, data TEXT)');
  const store = new SqliteSettings(db);
  cleanups.push(() => db.close());

  writeFileSync(
    join(stateDir, 'settings.json'),
    JSON.stringify({
      hooks: {
        ConfigChange: [
          {
            matcher: 'plugin_settings',
            hooks: [
              {
                type: 'command',
                command: `node -e "const fs=require('fs'),d=JSON.parse(fs.readFileSync(0,'utf8')); fs.appendFileSync('${cfgLog}', d.source + '|' + d.file_path + '\\n');"`,
              },
            ],
          },
        ],
      },
    }),
  );

  const permSettings = new FilePermissionSettings({workspace: root, stateDirectory: stateDir, store});
  const hookExec = new HookExecutor({
    workspace: root,
    getSettings: () => permSettings.snapshot(),
    getPermissionMode: () => 'default',
    redact: t => t,
  });

  const observed: Array<{source: 'plugin_settings'; filePath: string}> = [];
  const pendingHooks: Promise<unknown>[] = [];
  const manager = new PluginManager({
    directory: stateDir,
    workspace: root,
    onConfigChange: event => {
      observed.push(event);
      pendingHooks.push(
        hookExec.run({
          event: 'ConfigChange',
          configSource: event.source,
          configFilePath: event.filePath,
        }),
      );
    },
  });

  // Initial load / manual reload must not emit ConfigChange.
  expect(observed).toHaveLength(0);
  manager.manage({type: 'reload'});
  expect(observed).toHaveLength(0);

  // 1. Install v1
  writeSamplePlugin(sourceDir, 'sample-pack', '1.0.0', 'v1');
  const installed = manager.install(sourceDir);
  expect(installed.ok).toBe(true);
  const hashV1 = installed.plugin!.contentHash!;

  // 2. Disable & re-enable
  manager.setEnabled('sample-pack', false);
  manager.setEnabled('sample-pack', true);

  // 3. Trust & revoke trust
  manager.trust('sample-pack', hashV1);
  manager.revokeTrust('sample-pack');

  // 4. Update v1 -> v2 (creates rollback snapshot)
  writeSamplePlugin(sourceDir, 'sample-pack', '2.0.0', 'v2');
  const updated = await manager.updateAsync('sample-pack');
  expect(updated.ok).toBe(true);

  // 5. Rollback v2 -> v1
  const rolledBack = manager.rollback('sample-pack');
  expect(rolledBack.ok).toBe(true);

  // 6. Uninstall
  const uninstalled = manager.uninstall('sample-pack');
  expect(uninstalled.ok).toBe(true);

  expect(observed).toHaveLength(8);
  for (const event of observed) {
    expect(event).toEqual({source: 'plugin_settings', filePath: manager.registryPath});
  }

  await Promise.all(pendingHooks);
  const lines = (await Bun.file(cfgLog).text()).trim().split('\n');
  expect(lines).toHaveLength(8);
  for (const line of lines) {
    expect(line).toBe(`plugin_settings|${manager.registryPath}`);
  }
});

test('Notification(auth_success) maps cleanly in NotificationHub, fires HookExecutor, and emits from provider onboarding', async () => {
  const root = makeTempDir('cosmew-p3-auth-ws-');
  const stateDir = makeTempDir('cosmew-p3-auth-state-');
  const notifyLog = join(root, 'auth-notify.log');

  expect(mapHookNotificationType('approval_needed')).toBe('permission_prompt');
  expect(mapHookNotificationType('input_needed')).toBe('idle_prompt');
  expect(mapHookNotificationType('turn_completed')).toBe('turn_completed');
  expect(mapHookNotificationType('turn_failed')).toBe('turn_failed');
  expect(mapHookNotificationType('auth_success')).toBe('auth_success');

  const db = openPrivateDatabase(join(stateDir, 'auth.sqlite'));
  cleanups.push(() => db.close());
  const settings = new SqliteSettings(db);
  const accountVerifications = new SqliteAccountVerifications(db);

  writeFileSync(
    join(stateDir, 'settings.json'),
    JSON.stringify({
      hooks: {
        Notification: [
          {
            matcher: 'auth_success',
            hooks: [
              {
                type: 'command',
                command: `node -e "const fs=require('fs'),d=JSON.parse(fs.readFileSync(0,'utf8')); fs.appendFileSync('${notifyLog}', d.notification_type + '|' + d.message + '\\n');"`,
              },
            ],
          },
        ],
      },
    }),
  );

  const permSettings = new FilePermissionSettings({workspace: root, stateDirectory: stateDir, store: settings});
  const hookExec = new HookExecutor({
    workspace: root,
    getSettings: () => permSettings.snapshot(),
    getPermissionMode: () => 'default',
    redact: t => t,
  });

  const hookRuns: Promise<unknown>[] = [];
  const desktopEvents: DesktopNotificationEvent[] = [];
  const secretToken = 'sk-test-auth-secret-9999';
  const redactor = new Redactor();
  redactor.register(secretToken);

  const hubPorts: Pick<CosmewBackendPorts, 'workspace' | 'sanitizeText' | 'redactText' | 'onNotificationHook'> = {
    workspace: root,
    sanitizeText: t => t,
    redactText: t => redactor.text(t),
    onNotificationHook: event => {
      hookRuns.push(
        hookExec.run({
          event: 'Notification',
          sessionId: event.sessionId,
          notificationType: event.notificationType,
          notificationTitle: event.title,
          notificationMessage: event.message,
        }),
      );
    },
  };
  const hub = new NotificationHub({
    ports: hubPorts as unknown as CosmewBackendPorts,
    currentSessionId: () => 'sess-auth',
    userPreferences: () =>
      ({desktopNotifications: true}) as ReturnType<ConstructorParameters<typeof NotificationHub>[0]['userPreferences']>,
    clearStatusUsage: () => {},
    notifyStateChange: () => {},
  });
  hub.onDesktopNotification(ev => desktopEvents.push(ev));

  // Auth success notifies hooks with redaction & deduplication, and never leaks into DesktopNotificationEvent listeners.
  hub.notifyAuthSuccess({
    id: 'auth:acc-1:1',
    body: `Signed in to OpenRouter (${secretToken})`,
  });
  hub.notifyAuthSuccess({
    id: 'auth:acc-1:1',
    body: 'Duplicate auth event must be deduplicated',
  });
  await Promise.all(hookRuns);

  expect(desktopEvents).toHaveLength(0);
  const logged = (await Bun.file(notifyLog).text()).trim().split('\n');
  expect(logged).toHaveLength(1);
  expect(logged[0]).toStartWith('auth_success|Signed in to OpenRouter');
  expect(logged[0]).not.toContain(secretToken);

  // Provider onboarding emits onAuthSuccess on quickConnectProvider and validateAccount.
  const registry = new ProviderRegistry(settings);
  const secrets = new Map<string, string>();
  const vault = {
    async get(ref: {kind: string; key?: string}) {
      return ref.kind === 'keyring' && ref.key ? secrets.get(ref.key) : undefined;
    },
    async set(key: string, secret: string) {
      secrets.set(key, secret);
    },
    async delete(ref: {kind: string; key?: string}) {
      if (ref.kind === 'keyring' && ref.key) secrets.delete(ref.key);
    },
  };
  const accounts = new AccountManager(settings, vault);
  const router = new ModelRouter(settings);
  const authEvents: Array<{
    accountId: string;
    authGeneration: number;
    providerId: string;
    providerName: string;
    alias: string;
    validation: string;
  }> = [];

  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith('/models')) {
      return new Response(JSON.stringify({data: [{id: 'demo-coder-1'}]}), {
        status: 200,
        headers: {'Content-Type': 'application/json'},
      });
    }
    const rawBody =
      typeof init?.body === 'string' ? init.body : input instanceof Request ? await input.clone().text() : '';
    const isStream = rawBody.includes('"stream":true');
    if (isStream) {
      const chunks = [
        {
          id: 'chatcmpl-s1',
          object: 'chat.completion.chunk',
          choices: [{index: 0, delta: {role: 'assistant', content: 'OK'}}],
        },
        {
          id: 'chatcmpl-s1',
          object: 'chat.completion.chunk',
          choices: [{index: 0, delta: {}, finish_reason: 'stop'}],
          usage: {prompt_tokens: 4, completion_tokens: 2, total_tokens: 6},
        },
      ];
      const payload = chunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';
      return new Response(payload, {status: 200, headers: {'Content-Type': 'text/event-stream'}});
    }
    return new Response(
      JSON.stringify({
        id: 'cmpl-1',
        object: 'chat.completion',
        created: 1,
        model: 'demo-coder-1',
        choices: [{index: 0, message: {role: 'assistant', content: 'OK'}, finish_reason: 'stop'}],
        usage: {prompt_tokens: 4, completion_tokens: 2, total_tokens: 6},
      }),
      {status: 200, headers: {'Content-Type': 'application/json'}},
    );
  }) as unknown as typeof fetch;

  const runtime = createProviderRuntime({
    settings,
    registry,
    accounts,
    router,
    vault,
    redactor,
    tokens: {
      token: async () => undefined,
      invalidate: () => {},
    } as never,
    chatgpt: {
      accessToken: async () => 'unused',
      invalidate: () => {},
    } as never,
    accountVerifications,
    addHostProvider: entry => registry.add(entry.provider),
    removeProvider: id => registry.remove(id),
    offline: true,
    fetch: mockFetch,
    onAuthSuccess: event => {
      authEvents.push(event);
      hub.notifyAuthSuccess({
        id: `auth:${event.accountId}:${event.authGeneration}:${event.validation}`,
        body: `Authenticated ${event.alias} on ${event.providerName}`,
      });
    },
  });

  const connected = await runtime.quickConnectProvider({
    baseURL: 'https://demo.example.com/v1',
    apiKey: secretToken,
    alias: 'demo-account',
  });
  expect(connected.account.alias).toBe('demo-account');

  const validated = await runtime.validateAccount(connected.account);
  expect(validated.connection).toBe('validated');

  await Promise.all(hookRuns);
  expect(authEvents).toHaveLength(2);
  expect(authEvents[0]).toMatchObject({
    accountId: connected.account.id,
    providerId: connected.provider.id,
    alias: 'demo-account',
    validation: 'quick-connect',
  });
  expect(authEvents[1]).toMatchObject({
    accountId: connected.account.id,
    providerId: connected.provider.id,
    alias: 'demo-account',
    validation: 'model-discovery',
  });
  const allLogged = (await Bun.file(notifyLog).text()).trim().split('\n');
  expect(allLogged).toHaveLength(3);
  expect(allLogged[1]).toContain('auth_success|Authenticated demo-account');
  expect(allLogged[2]).toContain('auth_success|Authenticated demo-account');
  expect(allLogged.join('\n')).not.toContain(secretToken);
});
