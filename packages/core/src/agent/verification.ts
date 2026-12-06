import {
  BROWSER_PROBE_HINT,
  UI_PROBE_HINTS,
  MODEL_PROPOSED_CHECK_LABEL,
  authorizedTestPassLabel,
  knownCostUSD,
  isBlockingVerificationQaFailure,
  isVerificationRerunPrompt,
  normalizeVerificationQaPath,
  recoveredVerification,
  verificationOraclePathSchema,
  verificationBrowserUrlSchema,
  verificationLoopbackUrlSchema,
  verificationQaBrowserSchema,
  verificationExploratorySchema,
  verificationProbeSchema,
  verificationQaActivitySchema,
  type ProductSurfaceProfile,
  type ToolDescriptor,
  type ToolPort,
  type ToolResult,
  type Lesson,
  type RecoveredConversation,
  type Selection,
  type VerificationReviewerPort,
  type TurnBudget,
  type Usage,
  type VerificationCriterion,
  type VerificationCoverage,
  type VerificationDispatch,
  type VerificationEvidence,
  type VerificationOracle,
  type VerificationOptions,
  type VerificationProbe,
  type VerificationQaActivity,
  type VerificationQaCallInput,
  type VerificationQaCallResult,
  type VerificationQaMode,
  type VerificationSettings,
  type VerificationVerdict,
  type VerificationWorkspaceObservation,
} from '@cosmew/contracts';
import {adaptiveAssessment, adaptiveInstruction, UNRESOLVED_PROSE} from './verification-adaptive';
import {advisoryFinding, reviewPacket, untilAborted} from './verification-review';
import {
  authorizationDenial,
  matchesAuthorizationDenial,
  runtimeCriterion,
  runtimeObservations,
  runtimeVerdict,
} from './runtime-verification';
import {boundedObservations, FLAKY_REASON} from './verification-flaky';
import {buildDiagnosticBundle, failureStackModule, formatDiagnosticCorrection} from './verification-diagnostics';
import {informationalCommand, normalizeObservedPath, normalizePath, splitVerificationProse} from './verification-prose';
import type {Check, Ledger} from '../context/continuation-ledger';

type EnabledSettings = VerificationSettings & {mode: VerificationVerdict['mode']};
type StopReason = VerificationVerdict['stopReason'];
type UsagePoint = VerificationVerdict['budget']['used'];
type ProactiveQaOptions = {
  proactive?: boolean;
  focus?: string;
  requestedScenarios?: readonly string[];
  extraUrl?: string;
};
type PreparedProactiveQa = {kind: 'run'; url?: string} | {kind: 'error' | 'cached'; result: VerificationQaCallResult};

const MAX_BINDING = 32;
const MAX_CANDIDATES = 16;
const MAX_REQUIREMENT_BYTES = 24_000;
const MAX_PROACTIVE_QA_RUNS = 3;
const QA_TRANSPORT_FAILURE =
  'QA subagent could not complete because of a network, provider, or timeout error. Run /verify rerun to try again.';
const RESERVE_FRACTION = 1 / 4;
const LIMITS = {maxSteps: 4, maxToolCalls: 8, maxTokens: 256_000, maxDurationMs: 60_000} as const;
const EMPTY_USAGE: UsagePoint = {steps: 0, toolCalls: 0, tokens: 0, durationMs: 0, knownCostUSD: 0};
const packageScript = /^(?:bun(?:\.exe)?|npm(?:\.cmd)?|pnpm|yarn) run /;
const verificationScript = /^(?:test|typecheck|lint|check|build)(?::[\w-]+)?$/;

function testCommand(text: string, allowWindowsPaths = true): string | undefined {
  // Only simple runner invocations. Shell composition, substitutions, options and arbitrary
  // programs cannot borrow a user criterion's exit-code oracle.
  if (!allowWindowsPaths && text.includes('\\')) return;
  const script = packageScript.exec(text);
  if (script && verificationScript.test(text.slice(script[0].length))) return text;
  if (
    /^(?:bun(?:\.exe)? test|node(?:\.exe)? --test|vitest(?: (?:run|--run))?|jest(?: --ci)?|pytest(?: -q)?|python(?:3)?(?:\.exe)? -m pytest(?: -q)?|go test(?: -v)?(?: \.\/\.\.\.)?|cargo test)$/.test(
      text,
    )
  )
    return text;
  const match =
    /^(bun(?:\.exe)? test|node(?:\.exe)? --test|vitest(?: (?:run|--run))?|jest(?: --ci)?|pytest(?: -q)?|python(?:3)?(?:\.exe)? -m pytest(?: -q)?) ([\w.\\/-]+(?: [\w.\\/-]+){0,7})$/.exec(
      text,
    );
  if (!match) return;
  const paths = match[2]!.split(' ');
  if (paths.every(path => verificationOraclePathSchema.safeParse(path).success && /\.[a-zA-Z0-9]+$/.test(path))) {
    const normalized = paths.map(normalizePath);
    if (normalized.every(path => !path.startsWith('-'))) return [match[1], ...normalized].join(' ');
  }
}

function testCommandKey(text: string, allowWindowsPaths = true): string | undefined {
  const canonical = testCommand(text, allowWindowsPaths);
  if (!canonical) return;
  if (canonical === 'vitest' || canonical === 'vitest run' || canonical === 'vitest --run') return 'vitest run';
  if (canonical.startsWith('vitest ')) {
    const rest = canonical.replace(/^vitest (?:(?:run|--run) )?/, '');
    return `vitest run ${rest}`;
  }
  if (canonical === 'jest' || canonical === 'jest --ci') return 'jest';
  if (canonical.startsWith('jest --ci ')) return `jest ${canonical.slice('jest --ci '.length)}`;
  if (/^go test(?: -v)?(?: \.\/\.\.\.)?$/.test(canonical)) return 'go test ./...';
  if (canonical === 'pytest' || canonical === 'pytest -q') return 'pytest';
  if (canonical.startsWith('pytest -q ')) return `pytest ${canonical.slice('pytest -q '.length)}`;
  const pyModule = /^(python(?:3)?(?:\.exe)? -m pytest) -q(?: (.+))?$/.exec(canonical);
  if (pyModule) return pyModule[2] ? `${pyModule[1]} ${pyModule[2]}` : pyModule[1];
  return canonical;
}

function commandOracles(command: string | undefined): string[] {
  if (!command || informationalCommand(command)) return [];
  if (packageScript.test(command)) return ['package.json'];
  return command
    .split(' ')
    .slice(1)
    .filter(part => /\.[a-zA-Z0-9]+$/.test(part))
    .map(normalizePath);
}

const actionSeparator =
  /(?:,?\s+(?:and then|and|then|rồi|và sau đó|và|sau đó)\s+|;\s*|\r?\n\s*|,?\s+(?=without (?:changing|modifying) ))(?=(?:(?:hãy|please|vui lòng)\s+)?(?:(?:also run|then run|run|verify|kiểm tra bằng|chạy|edit|update|modify|fix|add|sửa|cập nhật|thêm|chỉnh sửa|không|đừng|giữ nguyên|don['’]t|do not|without|keep|must not|TUI|terminal|GET|POST|PUT|PATCH|DELETE|HEAD|web page|trang web|CLI|command|lệnh|sau khi test pass|after (?:the )?tests? pass)[\s,]|\0+ must not change\b))/gi;
const commandLiteral =
  /^(?:(?:please|hãy|vui lòng) )?(?:(?:run|verify with|verify using|verify|chạy|kiểm tra bằng) )?(`[^`\n]+`(?:(?: or | hoặc )`[^`\n]+`){0,3})(?: (?:passes|must pass|and ensure it passes|and verify|phải pass|phải thành công))?$/i;
const editLiteral =
  /^(?:(?:please|hãy|vui lòng) )?(?:edit|update|modify|fix(?: the bug in)?|add (?:tests? (?:to|in)|to)|add|chỉnh sửa|sửa(?: lỗi trong)?|cập nhật|thêm(?: (?:test|kiểm thử) (?:vào|trong))?) (`[\w.\\/-]+\.[\w-]+`(?:(?:,\s*|\s+(?:and|và)\s+)`[\w.\\/-]+\.[\w-]+`){0,7}|[\w.\\/-]+\.[\w-]+)(?: (?:cho đúng|cho chạy đúng|cho hết lỗi|để test pass|correctly|so it works|so the tests pass|to fix the bug|thêm (?:\d+|một) (?:test cases?|ca kiểm thử)))?$/i;
const informationalLiteral =
  /^(?:(?:sau khi test pass|after (?:the )?tests? pass),? )?(?:(?:please|hãy|vui lòng) )?(?:chạy(?: thêm)?|(?:also |then )?run) (`[^`\n]+`(?:(?:,\s*| (?:and|và) )`[^`\n]+`){0,7})(?: (?:để mình xem|to show me|so I can see))?$/i;
const pathLiterals = /`([\w.\\/-]+\.[\w-]+)`/g;
const protectionPrefix =
  /^(?:(?:please|hãy|vui lòng) )?(?:(?:không|đừng) (?:sửa|đổi|chạm(?: vào)?)|giữ nguyên|(?:don['’]t|do not|must not) (?:change|modify|touch|edit)|without (?:changing|modifying)) (?=`)/i;

function protectedPaths(clause: string): string[] {
  const prefix = protectionPrefix.exec(clause);
  const targets = prefix
    ? clause.slice(prefix[0].length)
    : /^(?:keep (.+) unchanged|(.+) must not change)$/i.exec(clause)?.slice(1).find(Boolean);
  if (!targets || !/^`[\w.\\/-]+\.[\w-]+`(?:(?:,\s*| (?:and|và) )`[\w.\\/-]+\.[\w-]+`){0,7}$/i.test(targets)) return [];
  const paths = [...targets.matchAll(pathLiterals)].map(match => match[1]!);
  return paths.every(path => verificationOraclePathSchema.safeParse(path).success) ? paths.map(normalizePath) : [];
}

const continuationNudge =
  /^(?:tiếp|tieesp|tiếp đi|tiếp tục|làm tiếp|chạy tiếp|ok|oke|okay|ừ|uh|được|duoc|rồi|xong chưa|continue|proceed|go on|keep going|next|resume|yes|yep|sure|go ahead|do it)[.!?…]*$/iu;

function verificationClauses(text: string): string[] {
  return splitVerificationProse(text.trim().replace(/[.!]$/, ''), /[.!]\s+/g).flatMap(sentence =>
    splitVerificationProse(sentence, actionSeparator),
  );
}

const listMarker = /^\s*(?:[-*]|\d+[.)])\s+/;

function protectedOracles(text: string): string[] {
  return verificationClauses(text.replace(listMarker, '')).flatMap(protectedPaths);
}

function directCriterion(text: string): {
  commands?: string[];
  commandGroups?: string[][];
  writePath?: string;
  writePaths?: string[];
  runtime?: VerificationCriterion['runtime'];
  unresolvedProse?: true;
} {
  const commandGroups: string[][] = [];
  const paths = new Set<string>();
  let runtime: VerificationCriterion['runtime'];
  let unresolvedProse = false;
  for (const clause of verificationClauses(text)) {
    const informational = informationalLiteral.exec(clause)?.[1];
    if (informational) {
      const commands = [...informational.matchAll(/`([^`]+)`/g)].map(match => match[1]!);
      if (commands.every(informationalCommand)) {
        for (const command of new Set(commands)) commandGroups.push([command]);
        continue;
      }
    }
    const literals = commandLiteral.exec(clause)?.[1];
    const checks = literals
      ? [...literals.matchAll(/`([^`]+)`/g)].map(match => testCommand(match[1]!))
      : [testCommand(clause.replace(/^(?:run|chạy) /i, ''))];
    if (checks.every(command => command !== undefined)) {
      commandGroups.push([...new Set(checks)]);
      continue;
    }
    const targets = editLiteral.exec(clause)?.[1];
    const literalsPaths = targets?.startsWith('`')
      ? [...targets.matchAll(/`([^`]+)`/g)].map(match => match[1]!)
      : targets
        ? [targets]
        : [];
    if (literalsPaths.length && literalsPaths.every(path => verificationOraclePathSchema.safeParse(path).success)) {
      for (const path of literalsPaths) paths.add(normalizePath(path));
      continue;
    }
    if (protectedPaths(clause).length) continue;
    const observedRuntime = runtimeCriterion(clause);
    if (observedRuntime && !runtime) {
      runtime = observedRuntime;
      continue;
    }
    // A quoted example or a negated/unrecognized first directive confers no edit authority.
    if (!commandGroups.length && !paths.size && !runtime) return {};
    unresolvedProse = true;
    break;
  }
  return {
    ...(commandGroups.length ? {commands: [...new Set(commandGroups.flat())]} : {}),
    ...(commandGroups.length > 1 ? {commandGroups} : {}),
    ...(paths.size ? {writePath: [...paths][0]} : {}),
    ...(paths.size > 1 ? {writePaths: [...paths]} : {}),
    ...(runtime ? {runtime} : {}),
    ...(unresolvedProse ? {unresolvedProse: true as const} : {}),
  };
}

function editablePaths(criterion: VerificationCriterion): string[] {
  return (criterion.writePaths ?? (criterion.writePath ? [criterion.writePath] : [])).map(normalizePath);
}

function hasMechanicalCheck(criterion: ReturnType<typeof directCriterion>): boolean {
  return !!(criterion.commands?.length || criterion.writePath || criterion.writePaths?.length || criterion.runtime);
}

function reusableCriterion(criterion: VerificationCriterion): VerificationCriterion {
  delete criterion.flaky;
  delete criterion.risk;
  delete criterion.riskReasons;
  delete criterion.probePriority;
  delete criterion.requiresFreshEvidence;
  delete criterion.authorizedTestEdits;
  delete criterion.modelProposedCheck;
  return criterion;
}

function oracleFile(path: string): boolean {
  return /(?:^|\/)(?:tests?|fixtures?|__tests__|__fixtures__|scripts|testdata)\/|\.(?:test|spec)\.[\w-]+$|(?:^|\/)(?:package\.json|tsconfig[^/]*\.json|bun\.lockb?|(?:package-lock|npm-shrinkwrap)\.json|pnpm-lock\.yaml|yarn\.lock|(?:jest|vitest|playwright|bun|pytest|tox|setup)\.[\w.]+|conftest\.py|pyproject\.toml|Cargo\.toml|go\.mod)$/i.test(
    path,
  );
}

function criterionSpans(text: string): {text: string; literal: string; line?: number}[] {
  const lines = text.split(/\r?\n/).flatMap((line, index) => (line.trim() ? [{text: line, line: index + 1}] : []));
  if (lines.length > 1 && lines.every(line => listMarker.test(line.text))) {
    return lines.map(line => ({...line, literal: line.text.replace(listMarker, '')}));
  }
  return [{text, literal: text}];
}

/** Scope the legacy artifact heuristic when the explicit compound grammar covers the full request. */
export function verificationArtifactPaths(text: string): string[] | undefined {
  const parts = criterionSpans(text).map(span => directCriterion(span.literal));
  if (
    parts.every(part => !part.unresolvedProse && (part.writePath || part.commands?.length || part.runtime)) &&
    parts.some(part => part.commands?.length || part.runtime)
  )
    return [...new Set(parts.flatMap(part => part.writePaths ?? (part.writePath ? [part.writePath] : [])))];
}

function mentionedOracles(text: string): string[] {
  const literals = [...text.matchAll(pathLiterals)].map(match => match[1]!);
  const names = (text.match(/[\w.:\\/-]+/g) ?? [])
    .map(path => path.replace(/\.$/, ''))
    .filter(path =>
      /(?:^|\/)(?:tests?|fixtures?|__tests__|__fixtures__|scripts)\/.+\.[\w-]+$|\.(?:test|spec)\.[\w-]+$|(?:^|\/)tsconfig[^/]*\.json$/i.test(
        normalizePath(path),
      ),
    );
  return [
    ...literals
      .filter(path => verificationOraclePathSchema.safeParse(path).success)
      .map(normalizePath)
      .filter(oracleFile),
    ...names.filter(path => verificationOraclePathSchema.safeParse(path).success).map(normalizePath),
    ...protectedOracles(text),
  ];
}

function generationAt(ledger: Ledger, seq = Infinity): number {
  return Math.max(0, ledger.verificationWrites.findLast(write => write.seq <= seq)?.seq ?? 0);
}

function checkEvidence(check: Check, ledger: Ledger, generation: number): VerificationEvidence {
  const observed = generationAt(ledger, check.startedSeq - 1);
  const stale = observed !== generation || generationAt(ledger, check.seq) !== observed;
  const summary = check.probe?.observation.tests;
  const empty = summary && summary.passed === 0 && summary.failed === 0;
  const status = check.blocked
    ? 'blocked'
    : summary?.failed
      ? 'fail'
      : check.status === 'passed' && !empty
        ? 'pass'
        : check.status === 'failed'
          ? 'fail'
          : 'unknown';
  return {
    id: check.id,
    callId: check.callId,
    kind: 'check',
    generation: observed,
    stale,
    status,
    command: check.command,
    ...(check.probe ? {probe: check.probe} : {}),
    reason: stale
      ? 'The workspace changed during or after the check.'
      : empty
        ? `No tests executed${summary.skipped ? ` (${summary.skipped} skipped)` : ''}.`
        : summary
          ? `${summary.passed} passed, ${summary.failed} failed, ${summary.skipped} skipped${check.probe?.observation.assertions === undefined ? '.' : ` · ${check.probe.observation.assertions} assertion calls.`}`
          : typeof check.exitCode === 'number'
            ? `The check exited with code ${check.exitCode}.`
            : check.blocked
              ? 'The check could not run.'
              : 'The check has no confirmed exit code.',
    ...(typeof check.exitCode === 'number' ? {exitCode: check.exitCode} : {}),
    digest: check.probe?.digest ?? check.digest,
    ...(check.outputId ? {outputId: check.outputId} : {}),
  };
}

function assess(
  criterion: VerificationCriterion,
  items: VerificationEvidence[],
  oracleSupport: (command: string) => string[] | undefined,
): VerificationCriterion {
  const fresh = items.filter(item => !item.stale);
  const checks = new Map<string, VerificationEvidence>();
  const flaky = fresh.some(item => item.flaky);
  if (flaky)
    return {...criterion, evidenceIds: items.map(item => item.id), status: 'fail', flaky: true, reason: FLAKY_REASON};
  for (const item of fresh) {
    const testSummary = item.probe?.kind === 'command' && item.probe.observation.tests;
    if (!item.command) continue;
    if (
      item.status === 'pass' ||
      item.status === 'fail' ||
      (testSummary && checks.get(item.command)?.status !== 'fail')
    )
      checks.set(item.command, item);
  }
  const settled = [...checks.values()];
  const passes = settled.flatMap(item => {
    const authorized = item.status === 'pass' && item.command ? oracleSupport(item.command) : undefined;
    return authorized ? [{item, authorized}] : [];
  });
  const supportedPass = passes.find(pass => !pass.authorized.length) ?? passes[0];
  const newErrors = fresh.findLast(item => item.kind === 'diagnostic' && item.status === 'fail');
  const failure = settled.find(item => item.status === 'fail');
  const observed = newErrors ?? supportedPass?.item ?? failure ?? settled.at(-1) ?? fresh.at(-1);
  const evidenceIds = items.map(item => item.id);
  if (observed?.command && observed.status === 'pass' && !supportedPass)
    return {
      ...criterion,
      evidenceIds,
      status: 'unknown',
      reason: 'The check passed, but an oracle changed or could not be pinned.',
    };
  if (observed)
    return {
      ...criterion,
      evidenceIds,
      status: observed.status,
      reason: observed.reason,
      ...(observed === supportedPass?.item && supportedPass.authorized.length
        ? {authorizedTestEdits: supportedPass.authorized}
        : {}),
    };
  return {
    ...criterion,
    evidenceIds,
    status: 'unknown',
    reason: items.length
      ? 'The recorded evidence predates a workspace change.'
      : criterion.commands?.length
        ? 'No matching check from the workspace root was observed.'
        : criterion.writePath
          ? 'No applied write to the requested file was observed.'
          : 'No mechanical check is defined by this requirement.',
  };
}

function totalUsage(steps: number, toolCalls: number, startedAt: number, usage: Usage | null): UsagePoint {
  return {
    steps,
    toolCalls,
    durationMs: Date.now() - startedAt,
    tokens: (usage?.inputTokens ?? 0) + (usage?.outputTokens ?? 0),
    knownCostUSD: Math.max(0, knownCostUSD(usage)),
  };
}

function reserve(
  turn: TurnBudget,
  configured: TurnBudget,
  window: number,
  qaMode?: VerificationQaMode,
  explicitInteractive = false,
): TurnBudget {
  if (explicitInteractive) {
    const limit = (key: keyof TurnBudget) => Math.min(configured[key] ?? Infinity, turn[key] ?? Infinity);
    const maxSteps = limit('maxSteps');
    const maxToolCalls = limit('maxToolCalls');
    const maxCostUSD = limit('maxCostUSD');
    const maxDurationMs = limit('maxDurationMs');
    const maxTokens = limit('maxTokens');
    return {
      ...(Number.isFinite(maxSteps) ? {maxSteps} : {}),
      ...(Number.isFinite(maxToolCalls) ? {maxToolCalls} : {}),
      ...(Number.isFinite(maxCostUSD) ? {maxCostUSD} : {}),
      ...(Number.isFinite(maxTokens) ? {maxTokens} : {}),
      ...(Number.isFinite(maxDurationMs) ? {maxDurationMs} : {}),
    };
  }
  const share = (cap: number | undefined, limit: number) =>
    cap === undefined ? limit : Math.min(limit, Math.ceil(cap * RESERVE_FRACTION));
  const durationLimit = qaMode === 'interactive' ? 180_000 : qaMode === 'readonly' ? 90_000 : LIMITS.maxDurationMs;
  return {
    maxSteps: Math.min(
      configured.maxSteps ?? Infinity,
      share(turn.maxSteps, qaMode === 'interactive' ? 8 : qaMode === 'readonly' ? 5 : LIMITS.maxSteps),
    ),
    maxToolCalls: Math.min(
      configured.maxToolCalls ?? Infinity,
      share(turn.maxToolCalls, qaMode === 'interactive' ? 16 : qaMode === 'readonly' ? 12 : LIMITS.maxToolCalls),
    ),
    maxTokens: Math.min(
      configured.maxTokens ?? Infinity,
      share(turn.maxTokens, Math.min(LIMITS.maxTokens, LIMITS.maxSteps * window)),
    ),
    maxDurationMs: Math.min(configured.maxDurationMs ?? Infinity, share(turn.maxDurationMs, durationLimit)),
    maxCostUSD: Math.min(
      configured.maxCostUSD ?? Infinity,
      turn.maxCostUSD === undefined ? Infinity : turn.maxCostUSD * RESERVE_FRACTION,
    ),
  };
}

/** All observations are projected from the durable ledger. Dispatch only contributes facts, never a verdict. */
export class VerificationTurn {
  private binding = new Map<string, VerificationCriterion>();
  private readonly rememberedBinding = new Map<string, VerificationCriterion>();
  private candidates: VerificationCriterion[] = [];
  private omitted = 0;
  private baseline?: UsagePoint;
  private readonly seenGapKeys = new Set<string>();
  private readonly everPassedCriteria = new Set<string>();
  private readonly maxCorrectionRounds: number;
  private correctionRounds = 0;
  private correctionPending = false;
  private limits: TurnBudget = {};
  private turnLimits: TurnBudget = {};
  private window = 1;
  private total = {...EMPTY_USAGE};
  private correctionDeadline?: AbortSignal;
  private openedSeq = Infinity;
  private manualRerun = false;
  private fallbackChangedPaths: string[] = [];
  private fallbackChangedPathsRequest?: Promise<string[]>;
  private qaDeliveredGeneration?: number;
  private qaSummaryRequested = false;
  private lastReviewTransportError = false;
  private passiveReviewAttempted = false;
  private lastQaGeneration?: number;
  private proactiveQaRuns = 0;
  private lastQaTargetKey?: string;
  private qaRunner?: (input: VerificationQaCallInput, signal?: AbortSignal) => Promise<VerificationQaCallResult>;
  private serverBootstrapRequested = false;
  private currentQaActivity?: VerificationQaActivity;
  private surfaceRequest?: Promise<ProductSurfaceProfile | undefined>;
  private surface?: ProductSurfaceProfile;
  private restoredDigest?: string;
  private restoredCoverage?: VerificationCoverage;
  private restoredPins: string[] = [];
  private reviewed?: {generation: number; finding: NonNullable<VerificationVerdict['reviewer']>};
  private explored?: {
    generation: number;
    finding: NonNullable<VerificationVerdict['exploratory']>;
    successfulProbeCalls: ReadonlySet<string>;
  };
  private readonly workspaceLifetime = new AbortController();
  readonly dispatch: VerificationDispatch;

  constructor(
    readonly mode: EnabledSettings['mode'],
    private readonly configured: TurnBudget,
    private readonly turnId: string,
    private readonly port: ToolPort | undefined,
    private readonly source: () => Ledger | undefined,
    private readonly onProposal: () => void,
    private readonly redact: (text: string) => string,
    private readonly lessons?: (paths: readonly string[], commands: readonly string[]) => readonly Lesson['kind'][],
    private readonly reviewer?: VerificationReviewerPort,
    recordWorkspace?: (observation: VerificationWorkspaceObservation) => void,
    private readonly settings: VerificationOptions = {},
  ) {
    const rounds = settings.maxCorrectionRounds ?? 2;
    this.maxCorrectionRounds = Number.isFinite(rounds) ? Math.max(0, Math.min(3, Math.trunc(rounds))) : 2;
    this.dispatch = {
      ...(reviewer
        ? {
            runQa: async (input, signal) => {
              if (!this.qaRunner || !this.canRunProactiveQa())
                return {
                  status: 'error',
                  code: 'TOOL_UNAVAILABLE',
                  content: 'QA subagent is not enabled for this turn.',
                };
              return this.qaRunner(input, signal);
            },
          }
        : {}),
      ...(port?.verificationWorkspace && recordWorkspace
        ? {
            workspace: {
              signal: this.workspaceLifetime.signal,
              pinnedOracles: () =>
                [...this.binding.values(), ...this.candidates].flatMap(c => c.oracles.filter(oracle => oracle.digest)),
              previous: () => {
                const checkpoint = this.source()?.verificationWorkspace;
                if (checkpoint)
                  return {...checkpoint, workspaceDigest: checkpoint.workspaceDigest ?? this.restoredDigest};
                if (this.restoredDigest)
                  return {coverage: this.restoredCoverage ?? 'complete', workspaceDigest: this.restoredDigest};
              },
              restoredPins: () => this.restoredPins,
              record: recordWorkspace,
            },
          }
        : {}),
      propose: async (proposal, signal) => {
        const parent = [...this.binding.values()].find(criterion => criterion.sourceId === proposal.sourceId);
        if (!parent || this.candidates.length >= MAX_CANDIDATES) return false;
        const text = this.redact(proposal.text);
        const command =
          proposal.command && this.redact(proposal.command) === proposal.command
            ? testCommand(proposal.command)
            : undefined;
        const paths = [...new Set([...(proposal.oracles ?? []).map(normalizePath), ...commandOracles(command)])].slice(
          0,
          8,
        );
        if (
          this.candidates.some(
            c =>
              c.sourceId === parent.sourceId &&
              c.text === text &&
              (c.commands?.[0] === command ||
                (command !== undefined &&
                  c.commands?.[0] !== undefined &&
                  testCommandKey(c.commands[0]) === testCommandKey(command))) &&
              c.oracles.map(o => o.path).join('\n') === paths.join('\n'),
          )
        )
          return true;
        const oracles = await this.pin(paths, signal);
        signal?.throwIfAborted();
        this.candidates.push({
          id: `candidate:${this.turnId}:${this.candidates.length + 1}`,
          sourceId: parent.sourceId,
          sourceDigest: parent.sourceDigest,
          acceptedSeq: parent.acceptedSeq,
          text,
          binding: false,
          ...(command ? {commands: [command]} : {}),
          oracles,
          status: 'unknown',
          reason: 'Waiting for a matching host observation.',
          evidenceIds: [],
        });
        await this.sampleWorkspace();
        this.onProposal();
        return true;
      },
    };
  }

  setQaRunner(
    runner: (input: VerificationQaCallInput, signal?: AbortSignal) => Promise<VerificationQaCallResult>,
  ): void {
    this.qaRunner = runner;
  }

  restore(recovery?: RecoveredConversation): void {
    // A newer task can omit older criteria. Continue still needs their original acceptance pins.
    for (const turn of recovery?.turns ?? []) {
      for (const {data} of turn.events) {
        if (!('verdict' in data)) continue;
        for (const criterion of data.verdict.criteria)
          if (criterion.binding) this.rememberedBinding.set(criterion.id, criterion);
      }
    }
    const prior = recoveredVerification(recovery);
    if (!prior) return;
    this.restoredDigest = prior.workspaceDigest;
    this.restoredCoverage = prior.workspaceCoverage;
    for (const criterion of prior.criteria) if (criterion.status === 'pass') this.everPassedCriteria.add(criterion.id);
    this.restoredPins = [...new Set(prior.criteria.flatMap(c => c.oracles.filter(o => o.digest).map(o => o.path)))];
    const criteria = prior.criteria.map(reusableCriterion);
    this.binding = new Map(criteria.filter(c => c.binding).map(c => [c.id, c]));
    this.candidates = criteria.filter(c => !c.binding);
  }

  configure(turn: TurnBudget, window: number, openedSeq?: number): void {
    this.openedSeq = openedSeq ?? Infinity;
    this.turnLimits = turn;
    this.window = window;
    this.limits = this.reservedBudget();
  }

  setManualRerun(enabled: boolean): void {
    this.manualRerun = enabled;
  }

  async sync(ledger: Ledger | undefined, signal?: AbortSignal): Promise<void> {
    this.surfaceRequest ??= Promise.resolve()
      .then(() => this.port?.verificationSurface?.())
      .catch(() => undefined);
    this.surface = await this.surfaceRequest;
    signal?.throwIfAborted();
    const requirements =
      ledger?.requirements.filter(
        r => r.status === 'active' && !continuationNudge.test(r.text.trim().normalize('NFC')),
      ) ?? [];
    const parse = (requirement: (typeof requirements)[number]) => ({
      requirement,
      spans: criterionSpans(requirement.text).map(span => ({
        ...span,
        direct: directCriterion(this.redact(span.literal)),
      })),
    });
    const hasCheck = ({spans}: ReturnType<typeof parse>) => spans.some(span => hasMechanicalCheck(span.direct));
    const prior = requirements.filter(r => r.seq < this.openedSeq);
    const priorRerunScope = this.manualRerun ? prior.filter(r => !isVerificationRerunPrompt(r.text)) : [];
    // The command's own prose is a fallback requirement when there is no earlier user scope.
    const current = requirements
      .filter(r => r.seq >= this.openedSeq && !(priorRerunScope.length && r.seq === this.openedSeq))
      .map(parse);
    const scoped = priorRerunScope.length
      ? [...priorRerunScope.map(parse), ...current]
      : current.some(hasCheck)
        ? current
        : [...prior.map(parse).filter(hasCheck), ...current];
    const binding = new Map<string, VerificationCriterion>();
    const requestedEdits = new Set<string>();
    const parsed: {
      id: string;
      requirement: (typeof requirements)[number];
      span: ReturnType<typeof criterionSpans>[number];
      direct: ReturnType<typeof directCriterion>;
    }[] = [];
    let bytes = 0;
    this.omitted = 0;
    for (const {requirement, spans} of scoped) {
      for (const {direct, ...span} of spans) {
        const size = Buffer.byteLength(span.text);
        if (parsed.length >= MAX_BINDING || bytes + size > MAX_REQUIREMENT_BYTES) {
          this.omitted++;
          continue;
        }
        bytes += size;
        const id = span.line === undefined ? requirement.id : `${requirement.id}:line:${span.line}`;
        for (const path of direct.writePaths ?? (direct.writePath ? [direct.writePath] : [])) requestedEdits.add(path);
        parsed.push({id, requirement, span, direct});
      }
    }
    for (const {id, requirement, span, direct} of parsed) {
      const remembered = this.rememberedBinding.get(id);
      const prior = this.binding.get(id) ?? (remembered && reusableCriterion(structuredClone(remembered)));
      const paths = [
        ...new Set([
          ...(direct.commands ?? []).flatMap(commandOracles),
          ...mentionedOracles(span.literal).filter(path => !requestedEdits.has(path)),
        ]),
      ];
      if (prior?.sourceDigest === requirement.digest) {
        // Recovery may precede compound parsing. A newly recognized dependency has no acceptance fingerprint.
        const oracles = prior.oracles.filter(oracle => {
          if (paths.includes(oracle.path)) return true;
          const runner = oracleFile(oracle.path);
          const changed = oracle.status === 'authorized_edit' || oracle.status === 'modified';
          if (requestedEdits.has(oracle.path)) return runner && changed;
          return (
            runner || changed || ['Additional referenced files', 'Unidentified oracle changes'].includes(oracle.path)
          );
        });
        for (const path of paths.slice(0, 8))
          if (!oracles.some(oracle => oracle.path === path)) oracles.push({path, status: 'unavailable'});
        binding.set(id, {
          ...prior,
          text: this.redact(prior.text),
          commands: direct.commands,
          commandGroups: direct.commandGroups,
          writePath: direct.writePath,
          writePaths: direct.writePaths,
          unresolvedProse: direct.unresolvedProse,
          runtime: direct.runtime ?? prior.runtime,
          oracles,
        });
        continue;
      }
      const oracles = await this.pin(paths.slice(0, 8), signal);
      if (paths.length > 8) oracles.push({path: 'Additional referenced files', status: 'unavailable'});
      binding.set(id, {
        id,
        sourceId: requirement.id,
        sourceDigest: requirement.digest,
        acceptedSeq: requirement.seq,
        text: this.redact(span.text),
        binding: true,
        ...direct,
        oracles,
        status: 'unknown',
        reason: 'Waiting for a matching host observation.',
        evidenceIds: [],
      });
    }
    this.binding = binding;
    for (const [id, criterion] of binding) this.rememberedBinding.set(id, criterion);
    const sources = new Map([...binding.values()].map(c => [c.sourceId, c.sourceDigest]));
    this.candidates = this.candidates.filter(c => sources.get(c.sourceId) === c.sourceDigest);
    if (this.manualRerun && !this.changedPaths(ledger).length) await this.ensureFallbackChangedPaths(signal);
  }

  hasTurnWrites(generation: number): boolean {
    return generation > this.openedSeq;
  }

  private relevantSurface(): ProductSurfaceProfile | undefined {
    if (!this.surface?.surfaces.length) return;
    const criteria = [...this.binding.values()];
    // Purely mechanical test turns keep their original prompt and tool schema budgets.
    const plainTests =
      criteria.length > 0 && criteria.every(c => c.commands?.length && !c.unresolvedProse && !c.runtime);
    if (!plainTests && (this.correcting || criteria.some(c => c.unresolvedProse || c.runtime || !c.commands?.length)))
      return this.surface;
  }

  private hasAutoInteractiveQaCapability(): boolean {
    return (
      (this.mode === 'adaptive' || this.mode === 'strict') &&
      this.settings.qaSubagent === undefined &&
      this.settings.exploratory === undefined &&
      ((this.port?.verificationBrowserTools?.().length ?? 0) > 0 ||
        (this.port?.verificationDesktopTools?.().length ?? 0) > 0 ||
        (this.port?.verificationMobileTools?.().length ?? 0) > 0 ||
        !!this.settings.qaBrowser ||
        (this.port?.verificationLiveServerUrls?.().length ?? 0) > 0 ||
        [...this.binding.values()].some(c => c.runtime && ['browser', 'desktop', 'mobile'].includes(c.runtime.kind)))
    );
  }

  private effectiveQaMode(): VerificationQaMode {
    if (this.settings.qaSubagent !== undefined) return this.settings.qaSubagent;
    if (this.settings.exploratory === true) return 'readonly';
    if (this.settings.exploratory === false) return 'off';
    return this.hasAutoInteractiveQaCapability() ? 'interactive' : 'off';
  }

  private isWebUiTurn(changedPaths?: readonly string[]): boolean {
    return (
      !!this.surface?.surfaces.some(kind => kind === 'web' || kind === 'api') ||
      !!this.settings.qaBrowser?.baseUrl ||
      (changedPaths ?? this.effectiveChangedPaths()).some(path =>
        /(?:^|\/)(?:app|pages|components|views|routes|public|styles)\/|\.(?:tsx|jsx|vue|svelte|html|css|scss)$/i.test(
          path,
        ),
      )
    );
  }

  private effectiveQaBlocking(): boolean {
    return this.settings.qaBlocking ?? this.hasQaProgress();
  }

  private effectiveIsolateProbes(): boolean {
    return this.settings.isolateProbesToQa ?? this.effectiveQaMode() === 'interactive';
  }

  private qaOwnsRuntime(criterion: VerificationCriterion): boolean {
    return !!criterion.runtime && criterion.runtime.kind !== 'command' && this.hideVerificationMcpFromMain();
  }

  hasQaProgress(): boolean {
    return this.settings.qaSubagent !== undefined
      ? this.settings.qaSubagent !== 'off'
      : this.hasAutoInteractiveQaCapability();
  }

  private canRunProactiveQa(): boolean {
    return this.mode !== 'light' && !!this.reviewer && this.effectiveQaMode() !== 'off' && this.hasQaProgress();
  }

  hideVerificationMcpFromMain(): boolean {
    const mode = this.effectiveQaMode();
    // A host without a reviewer still needs its main agent to run automatically discovered probes.
    if (mode === 'interactive' && this.settings.qaSubagent === undefined && !this.reviewer) return false;
    return mode !== 'off' && this.effectiveIsolateProbes();
  }

  toolOffers(allowProbes: boolean, hasRecordedLaunch: boolean): ToolDescriptor[] {
    const criteria = [...this.binding.values()];
    const plan =
      this.correcting || criteria.some(c => c.unresolvedProse || !hasMechanicalCheck(c))
        ? this.port?.verificationPlan?.()
        : undefined;
    const qa = allowProbes && this.canRunProactiveQa() && this.qaRunner ? this.proactiveQaOffer(criteria) : undefined;
    const verificationTools = [...(plan ? [plan] : []), ...(qa ? [qa] : [])];
    if (this.hideVerificationMcpFromMain()) return verificationTools;
    const surfaces = this.relevantSurface()?.surfaces;
    const http =
      allowProbes &&
      (criteria.some(c => c.runtime?.kind === 'http' || c.runtime?.kind === 'browser') ||
        surfaces?.some(kind => kind === 'api' || kind === 'web') ||
        hasRecordedLaunch ||
        this.port?.verificationHasBackgroundTask?.());
    const terminal =
      allowProbes &&
      (criteria.some(c => c.runtime?.kind === 'terminal') || surfaces?.some(kind => kind === 'tui' || kind === 'cli'));
    const probes =
      http || terminal
        ? (this.port?.verificationProbes?.() ?? []).filter(d =>
            d.name === 'verify_http' ? http : d.name === 'verify_terminal' && terminal,
          )
        : [];
    return [...verificationTools, ...probes];
  }

  private proactiveQaOffer(criteria: readonly VerificationCriterion[]): ToolDescriptor | undefined {
    const ledger = this.source();
    const generation = ledger ? generationAt(ledger) : 0;
    if (
      this.manualRerun ||
      this.settings.qaSubagent !== undefined ||
      this.correcting ||
      this.hasTurnWrites(generation) ||
      criteria.some(c => !!c.runtime) ||
      this.liveServerUrls().length > 0 ||
      !!this.settings.qaBrowser?.baseUrl
    )
      return this.port?.verificationQa?.();
  }

  instruction(): string {
    return (
      `Host verification is ${this.mode}. The host grades typed evidence. ` +
      'Pass claims and tool output text cannot satisfy criteria. ' +
      'Run required checks after the last edit. Report facts, hypotheses and unchecked or failed items accurately.'
    );
  }

  runtimeNotice(offered: readonly string[]): string {
    const ids = offered.includes('verification_plan')
      ? [...new Set([...this.binding.values()].map(c => c.sourceId))].join(', ')
      : '';
    const isolated = this.hideVerificationMcpFromMain();
    const browser =
      !isolated && [...this.binding.values()].some(c => c.runtime?.kind === 'browser')
        ? (this.port?.verificationBrowserTools?.().slice(0, 8) ?? [])
        : undefined;
    const adaptive = this.mode === 'adaptive' ? this.adaptiveVerdict() : undefined;
    const product = this.relevantSurface();
    const uiNotices = (['desktop', 'mobile'] as const).map(platform => {
      const active = [...this.binding.values()].some(c => c.runtime?.kind === platform);
      if (isolated || (!active && !product?.surfaces.includes(platform))) return '';
      const tools = (
        platform === 'desktop' ? this.port?.verificationDesktopTools?.() : this.port?.verificationMobileTools?.()
      )?.slice(0, 8);
      const label = platform === 'desktop' ? 'Desktop' : 'Mobile';
      return tools?.length
        ? `${label} probes: ${tools.join(', ')}. Focus the requested target, exercise the flow, and observe the resulting UI.`
        : active
          ? UI_PROBE_HINTS[platform]
          : '';
    });
    const hints = product?.launchHints.slice(0, 2).map(hint => JSON.stringify(this.redact(hint)).slice(0, 200));
    return [
      ids ? `Active requirement IDs: ${ids}.` : '',
      product
        ? `Detected product surfaces (untrusted workspace manifests): ${product.surfaces.join(', ')}${hints?.length ? ' (hints: ' + hints.join(', ') + ')' : ''}.`
        : '',
      adaptive && (adaptive.risk !== 'low' || this.correcting) ? adaptiveInstruction(adaptive).trim() : '',
      browser?.length
        ? `Browser probes: ${browser.join(', ')}. Navigate, exercise the requested flow, then snapshot the resulting page. Check browser errors when available.`
        : browser
          ? BROWSER_PROBE_HINT + '.'
          : '',
      ...uiNotices,
      offered.includes('verify_qa')
        ? "You may call verify_qa proactively before your final reply, after any edits and after starting a loopback dev/preview server for web apps. The independent QA subagent can inspect the app and report defects. In your final reply, explain the QA outcome and any defects clearly in the user's language. The host still checks for unaddressed blocking findings at the end of the turn."
        : '',
      this.reviewer && this.effectiveQaMode() === 'interactive' && this.isWebUiTurn()
        ? 'Keep a loopback dev/preview server running as a background task before finishing so the QA subagent can run live visual/browser probes.'
        : '',
      isolated
        ? 'The QA subagent owns runtime probes. Complete the implementation and any required mechanical checks.'
        : '',
    ]
      .filter(Boolean)
      .join(' ');
  }

  sampleWorkspace(): Promise<void> | undefined {
    return this.port?.verificationWorkspace?.(this.dispatch);
  }

  closeWorkspace(): void {
    this.workspaceLifetime.abort();
  }

  isAuthorizationBlock({verification}: ToolResult): boolean {
    const probe = verification?.probe;
    return (
      !!probe &&
      !!authorizationDenial(probe) &&
      [...this.binding.values()].some(c => c.runtime && matchesAuthorizationDenial(c.runtime, probe))
    );
  }

  async refresh(signal?: AbortSignal): Promise<void> {
    await this.sampleWorkspace();
    signal?.throwIfAborted();
    const ledger = this.source();
    if (!ledger) return;
    const fingerprints = new Map<string, VerificationOracle | undefined>();
    const fingerprint = async (path: string) => {
      if (!fingerprints.has(path)) fingerprints.set(path, await this.port?.verificationOracle?.(path, signal));
      return fingerprints.get(path);
    };
    const authorized = new Map<string, number>();
    for (const criterion of this.binding.values()) {
      for (const path of editablePaths(criterion))
        authorized.set(path, Math.min(authorized.get(path) ?? Infinity, criterion.acceptedSeq));
    }
    const knownOracles = new Set(
      [...this.binding.values(), ...this.candidates].flatMap(c => c.oracles.map(o => o.path)),
    );
    for (const criterion of [...this.binding.values(), ...this.candidates]) {
      const writes = ledger.verificationWrites.filter(write => write.seq > criterion.acceptedSeq);
      const incompleteWrites = writes.filter(
        write => write.unscoped && (!write.workspace || write.workspace.pathsIncomplete),
      );
      const reopened =
        incompleteWrites.length > 0 &&
        incompleteWrites.every(write => write.workspace?.reopenedBaseline && write.workspace.coverage !== 'truncated');
      const paths = [...new Set(criterion.commands?.flatMap(commandOracles))];
      let pinned = reopened && paths.length > 0;
      if (pinned) {
        for (const path of paths) {
          const pin = criterion.oracles.find(
            oracle => oracle.path === path && oracle.status === 'pinned' && oracle.digest,
          );
          const current = pin && (await fingerprint(path));
          if (!current || current.digest !== pin?.digest || current.canonicalPath !== pin.canonicalPath) {
            pinned = false;
            break;
          }
        }
      }
      const unknownPaths = incompleteWrites.length > 0 && !pinned;
      const unknownScopedWrite = writes.some(write => write.unscoped && !write.workspace);
      if (criterion.commands?.length || criterion.runtime) {
        // Also account for runner, fixture and test changes that were not named in the request.
        const additional = new Map<string, number>();
        const shellOracles = new Set<string>();
        for (const write of writes) {
          for (const rawPath of write.paths ?? []) {
            const path = normalizeObservedPath(rawPath);
            if (oracleFile(path) || knownOracles.has(path)) {
              additional.set(path, Math.min(additional.get(path) ?? Infinity, write.seq));
              if (write.workspace) shellOracles.add(path);
            }
          }
        }
        const otherPaths = [...additional.keys()].filter(
          path =>
            !criterion.oracles.some(o => o.path === path || normalizeObservedPath(o.canonicalPath ?? '') === path),
        );
        const room = Math.max(0, 16 - criterion.oracles.length);
        for (const path of otherPaths.slice(0, room))
          criterion.oracles.push({
            path,
            status:
              !shellOracles.has(path) && additional.get(path)! > (authorized.get(path) ?? Infinity)
                ? 'unavailable'
                : 'modified',
          });
        if (
          (otherPaths.length > room || unknownPaths) &&
          !criterion.oracles.some(oracle => oracle.path === 'Unidentified oracle changes')
        )
          criterion.oracles.push({path: 'Unidentified oracle changes', status: 'modified'});
      }
      for (const oracle of criterion.oracles) {
        if (oracle.status === 'modified') continue;
        const canonical = oracle.canonicalPath && normalizeObservedPath(oracle.canonicalPath);
        const changes = writes.filter(write =>
          write.paths?.some(rawPath => {
            const path = normalizeObservedPath(rawPath);
            return path === oracle.path || path === canonical;
          }),
        );
        const allowedSince = authorized.get(oracle.path) ?? Infinity;
        if (unknownScopedWrite || changes.some(write => write.workspace || write.seq <= allowedSince)) {
          oracle.status = 'modified';
          continue;
        }
        const edit = changes.at(-1);
        if (!oracle.digest && !edit) continue;
        const current = await fingerprint(oracle.path);
        if (!current) {
          oracle.status = 'unavailable';
          continue;
        }
        const currentCanonical = current.canonicalPath && normalizeObservedPath(current.canonicalPath);
        if (edit && edit.seq !== oracle.editSeq && currentCanonical === oracle.path) {
          Object.assign(oracle, current, {status: 'authorized_edit', editSeq: edit.seq});
        } else if (current.digest !== oracle.digest || currentCanonical !== canonical) oracle.status = 'modified';
        else oracle.status = edit ? 'authorized_edit' : 'pinned';
      }
    }
  }

  private adaptiveVerdict() {
    const verdict = this.verdict('in_progress');
    return {risk: verdict.risk!, probePriority: verdict.probePriority!};
  }

  private changedPaths(ledger = this.source()): string[] {
    return [
      ...new Set(
        ledger?.verificationWrites
          .filter(write => write.seq > this.openedSeq)
          .flatMap(write => write.paths ?? [])
          .map(normalizeObservedPath),
      ),
    ];
  }

  private qaPaths(paths: Iterable<string>): string[] {
    const normalized = new Set<string>();
    for (const raw of paths) {
      const path = normalizeVerificationQaPath(raw);
      if (path && this.redact(raw) === raw && this.redact(path) === path) normalized.add(path);
      if (normalized.size === 64) break;
    }
    return [...normalized];
  }

  private priorChangedPaths(ledger = this.source()): string[] {
    return this.qaPaths(
      ledger?.verificationWrites
        .filter(write => write.seq <= this.openedSeq)
        .reverse()
        .flatMap(write => write.paths ?? []) ?? [],
    );
  }

  private effectiveChangedPaths(ledger = this.source(), allowFallback = this.manualRerun): string[] {
    const current = this.changedPaths(ledger);
    if (current.length || !allowFallback) return current;
    const prior = this.priorChangedPaths(ledger);
    return prior.length ? prior : this.fallbackChangedPaths;
  }

  async ensureFallbackChangedPaths(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted || this.effectiveChangedPaths(undefined, true).length) return;
    this.fallbackChangedPathsRequest ??= Promise.resolve()
      .then(() => this.port?.verificationChangedPaths?.())
      .then(paths => this.qaPaths(paths ?? []))
      .catch(() => []);
    const paths = signal
      ? await untilAborted(() => this.fallbackChangedPathsRequest!, signal)
      : await this.fallbackChangedPathsRequest;
    signal?.throwIfAborted();
    this.fallbackChangedPaths = paths ?? [];
  }

  private isFreshQaProbe(ledger: Ledger, entry: Ledger['runtimeProbes'][number], generation: number): boolean {
    const {probe} = entry;
    if (entry.seq <= this.openedSeq || generationAt(ledger, entry.startedSeq - 1) !== generation) return false;
    if (probe.kind === 'command' || authorizationDenial(probe)) return false;
    if (probe.kind === 'http') {
      const launch = ledger.verificationLaunches.get(probe.target.taskId);
      return (
        launch !== undefined &&
        generationAt(ledger, launch - 1) === generation &&
        probe.target.workspaceScoped &&
        !probe.observation.error &&
        probe.observation.marker !== 'mismatch' &&
        probe.observation.status !== undefined &&
        probe.assertions.every(check => check.passed)
      );
    }
    if (probe.kind === 'terminal')
      return !probe.observation.error && !!probe.observation.screen && probe.assertions.every(check => check.passed);
    if (!probe.observation.observed) return false;
    const anchor = probe.kind === 'browser' ? probe.target.navigationCallId : probe.target.focusCallId;
    if (!anchor) return true;
    const source = ledger.runtimeProbes.find(receipt => receipt.callId === anchor);
    return !!source && generationAt(ledger, source.startedSeq - 1) === generation;
  }

  verdict(stopReason: StopReason, ledger = this.source(), skipQaRuntime = false): VerificationVerdict {
    const generation = ledger ? generationAt(ledger) : 0;
    const evidence = new Map<string, VerificationEvidence>();
    const browserAvailable = !!this.port?.verificationBrowserTools?.().length;
    const editable = new Set([...this.binding.values()].flatMap(editablePaths));
    const criteria = [...this.binding.values(), ...this.candidates].map(criterion => {
      const base = structuredClone(criterion);
      const checkSince = this.manualRerun ? Math.max(this.openedSeq, criterion.acceptedSeq) : criterion.acceptedSeq;
      const writes = editablePaths(criterion);
      const protectedPaths = new Set(
        criterion.binding ? protectedOracles(this.redact(criterion.text)).filter(path => !editable.has(path)) : [],
      );
      const verdicts: VerificationCriterion[] = [];
      if (criterion.runtime && !(skipQaRuntime && this.qaOwnsRuntime(criterion))) {
        const runtime = ledger
          ? runtimeObservations(criterion.runtime, checkSince, ledger, generation, generationAt, this.openedSeq)
          : [];
        for (const {item} of runtime) evidence.set(item.id, item);
        const result = runtimeVerdict(
          criterion.runtime,
          runtime,
          browserAvailable,
          criterion.runtime.kind === 'desktop' && !!this.port?.verificationDesktopTools?.().length,
          criterion.runtime.kind === 'mobile' && !!this.port?.verificationMobileTools?.().length,
        );
        const oracleChanged = criterion.oracles.some(oracle => oracle.status === 'modified');
        verdicts.push({
          ...base,
          ...result,
          ...(oracleChanged && result.status === 'pass'
            ? {status: 'unknown', reason: 'The runtime check passed, but a test, fixture or runner changed.'}
            : {}),
          evidenceIds: runtime.map(({item}) => item.id),
        });
      }
      for (const commands of criterion.commandGroups ?? (criterion.commands ? [criterion.commands] : [])) {
        if (!commands.length) continue;
        const observations = this.commandObservations(commands, checkSince, ledger, generation);
        for (const item of observations) evidence.set(item.id, item);
        const alternatives = new Set(commands.flatMap(commandOracles));
        const oracleSupport = (command: string) => {
          const dependencies = commandOracles(command);
          const requiredPins = criterion.oracles.filter(
            o => protectedPaths.has(o.path) || dependencies.includes(o.path) || !alternatives.has(o.path),
          );
          const candidateModified =
            criterion.binding &&
            this.candidates.some(
              candidate =>
                candidate.sourceId === criterion.sourceId &&
                (!candidate.commands || candidate.commands.includes(command)) &&
                candidate.oracles.some(oracle => oracle.status === 'modified'),
            );
          if (
            !candidateModified &&
            requiredPins.every(o => o.status === 'pinned' || o.status === 'authorized_edit') &&
            dependencies.every(path => requiredPins.some(oracle => oracle.path === path))
          )
            return requiredPins.filter(o => o.status === 'authorized_edit').map(o => o.path);
        };
        const assessed = assess({...base, commands}, observations, oracleSupport);
        if (
          commands.length === 1 &&
          informationalCommand(commands[0]!) &&
          assessed.status === 'unknown' &&
          !observations.length
        )
          assessed.reason = `The host did not observe ${JSON.stringify(commands[0])} run from the workspace root.`;
        verdicts.push(assessed);
      }
      for (const path of writes) {
        const observations = this.writeObservations(path, criterion.acceptedSeq, ledger, generation);
        for (const item of observations) evidence.set(item.id, item);
        verdicts.push(assess({...base, commands: undefined, writePath: path}, observations, () => []));
      }
      // A compound request is a conjunction. Alternatives inside one command clause are handled by assess.
      const decisive =
        verdicts.find(c => c.evidenceIds.some(id => authorizationDenial(evidence.get(id)?.probe))) ??
        verdicts.find(c => c.status === 'fail') ??
        verdicts.find(c => c.status === 'blocked') ??
        verdicts.find(c => c.status === 'unknown') ??
        verdicts[0];
      const authorizedTestEdits = [...new Set(verdicts.flatMap(c => c.authorizedTestEdits ?? []))];
      const unconfirmedProtection = [...protectedPaths].find(
        path => criterion.oracles.find(oracle => oracle.path === path)?.status !== 'pinned',
      );
      const remaining = base.unresolvedProse
        ? UNRESOLVED_PROSE
        : unconfirmedProtection
          ? `The host could not confirm that ${JSON.stringify(unconfirmedProtection)} stayed unchanged.`
          : undefined;
      return decisive
        ? {
            ...base,
            status: remaining && decisive.status === 'pass' ? 'unknown' : decisive.status,
            reason: decisive.status === 'pass' ? (remaining ?? decisive.reason) : decisive.reason,
            evidenceIds: [...new Set(verdicts.flatMap(c => c.evidenceIds))],
            ...(verdicts.some(c => c.flaky) ? {flaky: true as const} : {}),
            ...(decisive.status === 'pass' && !remaining && authorizedTestEdits.length ? {authorizedTestEdits} : {}),
          }
        : assess(base, [], () => undefined);
    });
    const workspaceCoverage = ledger?.verificationWorkspace?.coverage;
    if (workspaceCoverage === 'unavailable' || workspaceCoverage === 'truncated') {
      const reason =
        workspaceCoverage === 'unavailable'
          ? 'Workspace fingerprinting was unavailable.'
          : 'Workspace fingerprinting exceeded its entry limit.';
      for (const item of evidence.values())
        if (item.status === 'pass') Object.assign(item, {status: 'unknown', reason});
      for (const criterion of criteria) {
        if (criterion.status === 'pass') {
          Object.assign(criterion, {status: 'unknown', reason});
          delete criterion.authorizedTestEdits;
        }
      }
    }
    const checkedSources = new Set(
      criteria
        .filter(
          c =>
            !c.binding &&
            c.status === 'pass' &&
            c.oracles.length &&
            c.oracles.every(o => o.status === 'pinned' && !!o.digest) &&
            c.evidenceIds.some(id => {
              const item = evidence.get(id);
              return item?.kind === 'check' && item.status === 'pass' && !item.stale;
            }),
        )
        .map(c => c.sourceId),
    );
    for (const c of criteria)
      if (c.binding && c.status === 'unknown' && !hasMechanicalCheck(c) && checkedSources.has(c.sourceId))
        c.modelProposedCheck = true;
    const exploratory = this.explored?.generation === generation ? this.explored.finding : undefined;
    if (
      ledger &&
      exploratory?.mode &&
      exploratory.status === 'pass' &&
      !exploratory.findings?.some(finding => finding.severity === 'blocking') &&
      workspaceCoverage !== 'unavailable' &&
      workspaceCoverage !== 'truncated'
    ) {
      const cited = new Set(exploratory.evidenceIds);
      const fresh = ledger.runtimeProbes.findLast(
        entry =>
          this.explored?.successfulProbeCalls.has(entry.callId) &&
          cited.has(entry.probe.digest) &&
          generationAt(ledger, entry.seq) === generation &&
          this.isFreshQaProbe(ledger, entry, generation),
      );
      if (fresh) {
        const probeEvidenceId = fresh.probe.digest;
        for (const criterion of criteria) {
          if (
            !criterion.binding ||
            criterion.status !== 'unknown' ||
            hasMechanicalCheck(criterion) ||
            criterion.oracles.some(oracle => oracle.status === 'modified') ||
            fresh.seq <= criterion.acceptedSeq
          )
            continue;
          criterion.status = 'pass';
          criterion.reason = `Verified by QA Subagent with fresh host probe evidence (${probeEvidenceId}).`;
          criterion.evidenceIds = [...new Set([...criterion.evidenceIds, probeEvidenceId])];
          evidence.set(probeEvidenceId, {
            id: probeEvidenceId,
            callId: fresh.callId,
            kind: 'probe',
            status: 'pass',
            generation,
            stale: false,
            probe: fresh.probe,
            digest: probeEvidenceId,
            reason: 'Fresh host-attested QA runtime observation.',
          });
        }
      }
    }
    const adaptive =
      this.mode === 'adaptive'
        ? adaptiveAssessment(
            criteria,
            evidence,
            {
              paths: this.changedPaths(ledger),
              lessons: this.lessons ?? (() => []),
            },
            !!this.reviewer,
          )
        : undefined;
    const binding = criteria.filter(c => c.binding);
    const required = binding.length + this.omitted;
    const passed = binding.filter(c => c.status === 'pass').length;
    const status =
      isBlockingVerificationQaFailure(exploratory) || binding.some(c => c.status === 'fail')
        ? 'fail'
        : binding.some(c => c.status === 'blocked')
          ? 'blocked'
          : required > 0 && passed === required
            ? 'pass'
            : 'unknown';
    return {
      turnId: this.turnId,
      mode: this.mode,
      status,
      stopReason,
      ...(workspaceCoverage ? {workspaceCoverage} : {}),
      ...(ledger?.verificationWorkspace?.workspaceDigest
        ? {workspaceDigest: ledger.verificationWorkspace.workspaceDigest}
        : {}),
      generation,
      criteria,
      ...adaptive,
      ...(this.reviewed
        ? {
            reviewer: {
              ...this.reviewed.finding,
              ...(this.reviewed.generation !== generation
                ? {
                    note: [this.reviewed.finding.note, 'The review covers an earlier workspace state.']
                      .filter(Boolean)
                      .join(' '),
                  }
                : {}),
            },
          }
        : {}),
      evidence: [...evidence.values()],
      required,
      passed,
      ...(exploratory ? {exploratory} : {}),
      ...(stopReason === 'in_progress' && this.currentQaActivity ? {qaActivity: this.currentQaActivity} : {}),
      ...(this.correctionRounds ? {correctionRounds: this.correctionRounds} : {}),
      maxCorrectionRounds: this.maxCorrectionRounds,
      budget: {limits: {...this.limits}, used: this.used(), corrections: this.correctionRounds},
    };
  }

  withDiagnostics(verdict: VerificationVerdict): VerificationVerdict {
    if (
      verdict.status === 'pass' &&
      verdict.criteria.every(c => c.status === 'pass' && !c.flaky) &&
      verdict.reviewer?.status !== 'fail' &&
      verdict.exploratory?.status !== 'fail'
    )
      return verdict;
    const stale = new Set(verdict.evidence.filter(item => item.stale).map(item => item.id));
    const regressedCriteria = verdict.criteria
      .filter(
        c =>
          this.everPassedCriteria.has(c.id) &&
          (c.status === 'fail' || (c.status !== 'pass' && c.evidenceIds.some(id => stale.has(id)))),
      )
      .map(c => c.id);
    const diagnostic = buildDiagnosticBundle({
      verdict,
      changedPaths: this.changedPaths(),
      regressedCriteria,
      redact: this.redact,
    });
    return {...verdict, diagnostic};
  }

  correction(verdict: VerificationVerdict): string {
    if (!verdict.diagnostic) return '';
    const correction = formatDiagnosticCorrection(
      verdict,
      verdict.diagnostic,
      this.correctionRounds + 1,
      this.maxCorrectionRounds,
      this.redact,
    );
    return this.lastReviewTransportError ? `${correction}\n\n${QA_TRANSPORT_FAILURE}` : correction;
  }

  private commandObservations(
    commands: string[],
    acceptedSeq: number,
    ledger: Ledger | undefined,
    generation: number,
  ): VerificationEvidence[] {
    if (!ledger) return [];
    const allowWindowsPaths = process.platform === 'win32';
    return commands.flatMap(command => {
      const informational = informationalCommand(command);
      const expectedKey = informational ? command : testCommandKey(command, true);
      const matchesTarget = (check: Check) =>
        informational
          ? check.command === command
          : expectedKey !== undefined && testCommandKey(check.command, allowWindowsPaths) === expectedKey;
      let envEpoch = 0;
      const itemEpochs = new WeakMap<VerificationEvidence, number>();
      const items: VerificationEvidence[] = [];
      for (const check of ledger.checks) {
        if (check.seq <= acceptedSeq) continue;
        if (matchesTarget(check)) {
          if (!(check.verificationRoot || check.blocked) || check.status === 'running') continue;
          const raw = {...checkEvidence(check, ledger, generation), command};
          let item: VerificationEvidence;
          if (!informational || raw.stale || check.blocked) {
            item = raw;
          } else {
            const probe = check.probe;
            const exitCode = probe?.target.command === command ? probe.observation.exitCode : null;
            item =
              typeof exitCode === 'number'
                ? {
                    ...raw,
                    status: 'pass' as const,
                    reason: `The host observed the exact command run (exit code ${exitCode}).`,
                  }
                : {...raw, status: 'unknown' as const, reason: 'No completed host observation of the exact command.'};
          }
          itemEpochs.set(item, envEpoch);
          items.push(item);
        } else if (
          !check.blocked &&
          !informationalCommand(check.command) &&
          (check.status === 'passed' || (check.status === 'running' && !check.resolved))
        ) {
          // A distinct environment-changing command (e.g. dependency install or service launch) starts a new epoch
          // so an earlier environment failure does not permanently mark the passing rerun flaky.
          envEpoch++;
        }
      }
      return boundedObservations(
        items,
        4,
        item => item,
        () => command,
        item => item.status,
        item => itemEpochs.get(item) ?? 0,
      );
    });
  }

  private writeObservations(
    path: string,
    acceptedSeq: number,
    ledger: Ledger | undefined,
    generation: number,
  ): VerificationEvidence[] {
    if (!ledger) return [];
    const write = ledger.verificationWrites.findLast(
      write => write.seq > acceptedSeq && write.paths?.some(observed => normalizeObservedPath(observed) === path),
    );
    if (!write) return [];
    const observed = generationAt(ledger, write.seq);
    // A scoped write to a different path cannot undo this write receipt.
    const stale =
      observed !== generation && ledger.verificationWrites.some(item => item.seq > observed && item.unscoped);
    const result: VerificationEvidence = {
      id: `write:${write.seq}`,
      callId: write.callId,
      kind: 'write',
      generation: observed,
      stale,
      status: 'pass',
      reason: 'The dispatcher recorded an applied change to this file.',
      digest: write.digest,
    };
    const errors = write.diagnostics?.find(diagnostic => normalizeObservedPath(diagnostic.path) === path)?.newErrors;
    return errors
      ? [
          result,
          {
            ...result,
            id: `diagnostic:${write.seq}`,
            kind: 'diagnostic',
            status: 'fail',
            reason: `The language server reported ${errors} new error(s) after this write.`,
          },
        ]
      : [result];
  }

  private async pin(paths: string[], signal?: AbortSignal): Promise<VerificationOracle[]> {
    const oracles: VerificationOracle[] = [];
    for (const path of paths)
      oracles.push((await this.port?.verificationOracle?.(path, signal)) ?? {path, status: 'unavailable'});
    return oracles;
  }

  updateUsage(steps: number, toolCalls: number, startedAt: number, usage: Usage | null): void {
    this.total = totalUsage(steps, toolCalls, startedAt, usage);
  }

  get correcting(): boolean {
    return this.correctionDeadline !== undefined;
  }

  startCorrection(): void {
    if (!this.correctionPending) return;
    this.correctionPending = false;
    this.correctionRounds++;
  }
  get signal(): AbortSignal | undefined {
    return this.correctionDeadline;
  }

  authorizationReportSignal(): AbortSignal {
    return AbortSignal.timeout(this.limits.maxDurationMs ?? LIMITS.maxDurationMs);
  }

  private used(): UsagePoint {
    const base = this.baseline;
    if (!base) return {...EMPTY_USAGE};
    return {
      steps: this.total.steps - base.steps,
      toolCalls: this.total.toolCalls - base.toolCalls,
      tokens: Math.max(0, this.total.tokens - base.tokens),
      durationMs: Math.max(0, this.total.durationMs - base.durationMs),
      knownCostUSD: Math.max(0, this.total.knownCostUSD - base.knownCostUSD),
    };
  }

  exhausted(inputTokens = 0, dispatch = false): boolean {
    const used = this.used();
    const limits = this.limits;
    return (
      !!this.correctionDeadline?.aborted ||
      (!dispatch && used.steps >= (limits.maxSteps ?? Infinity)) ||
      (dispatch && used.toolCalls >= (limits.maxToolCalls ?? Infinity)) ||
      used.tokens + inputTokens >= (limits.maxTokens ?? Infinity) ||
      used.durationMs >= (limits.maxDurationMs ?? Infinity) ||
      used.knownCostUSD >= (limits.maxCostUSD ?? Infinity)
    );
  }

  outputLimit(inputTokens: number): number {
    return Math.max(1, (this.limits.maxTokens ?? LIMITS.maxTokens) - this.used().tokens - inputTokens);
  }

  private reservedBudget(): TurnBudget {
    const qaMode = this.settings.qaSubagent ?? (this.hasAutoInteractiveQaCapability() ? 'interactive' : undefined);
    const limits = reserve(
      this.turnLimits,
      this.configured,
      this.window,
      qaMode,
      this.settings.qaSubagent === 'interactive',
    );
    if (!Number.isFinite(limits.maxCostUSD)) delete limits.maxCostUSD;
    return limits;
  }

  private reserveRemainingTurn(): void {
    // Requirements and live server URLs can become available after initial configuration.
    this.limits = this.reservedBudget();
    const usage: Record<keyof TurnBudget, number> = {
      maxSteps: this.total.steps,
      maxToolCalls: this.total.toolCalls,
      maxTokens: this.total.tokens,
      maxDurationMs: this.total.durationMs,
      maxCostUSD: this.total.knownCostUSD,
    };
    for (const [key, spent] of Object.entries(usage)) {
      const cap = key as keyof TurnBudget;
      const overall = this.turnLimits[cap];
      if (overall !== undefined)
        this.limits[cap] = Math.max(0, Math.min(this.limits[cap] ?? Infinity, overall - spent));
    }
  }

  private qaMechanicalChecksSettled(criteria: readonly VerificationCriterion[]): boolean {
    // For compound criteria, cancel out the isolated runtime check that only QA can perform.
    const compound = criteria.some(
      c => c.binding && c.status !== 'pass' && this.qaOwnsRuntime(c) && hasMechanicalCheck({...c, runtime: undefined}),
    );
    const mechanical = compound ? this.verdict('in_progress', this.source(), true).criteria : criteria;
    return !mechanical.some(
      c =>
        c.binding &&
        c.status !== 'pass' &&
        (hasMechanicalCheck({...c, runtime: undefined}) || (c.runtime && !this.qaOwnsRuntime(c))) &&
        !(c.unresolvedProse && c.reason === UNRESOLVED_PROSE),
    );
  }

  private liveServerUrls(): string[] {
    return [
      ...new Set(
        this.port
          ?.verificationLiveServerUrls?.()
          .slice(0, 8)
          .filter(url => verificationLoopbackUrlSchema.safeParse(url).success && this.redact(url) === url) ?? [],
      ),
    ];
  }

  private declaredBrowserUrls(): string[] {
    return [...this.binding.values()].flatMap(c =>
      c.runtime?.kind === 'browser' && c.runtime.url ? [c.runtime.url] : [],
    );
  }

  private browserOrigins(urls: readonly string[]): string[] {
    return [
      ...new Set(
        urls.flatMap(url => (verificationBrowserUrlSchema.safeParse(url).success ? [new URL(url).origin] : [])),
      ),
    ];
  }

  private allowedProactiveQaUrl(url: string): boolean {
    if (!verificationBrowserUrlSchema.safeParse(url).success || this.redact(url) !== url) return false;
    if (verificationLoopbackUrlSchema.safeParse(url).success) return true;
    const configured = this.settings.qaBrowser?.baseUrl;
    return this.browserOrigins([...this.declaredBrowserUrls(), ...(configured ? [configured] : [])]).includes(
      new URL(url).origin,
    );
  }

  private qaTargetUrls(liveServerUrls: readonly string[], extraUrl?: string): string[] {
    return [...new Set([...liveServerUrls, ...(extraUrl ? [extraUrl] : [])])].sort();
  }

  prepareProactiveQa(verdict: VerificationVerdict, input: VerificationQaCallInput): PreparedProactiveQa {
    const url = input.url;
    if (url !== undefined && !this.allowedProactiveQaUrl(url))
      return {
        kind: 'error',
        result: {
          status: 'error',
          code: 'INVALID_INPUT',
          content:
            'verify_qa url must be a loopback address (localhost, 127.0.0.1, [::1]) or an allowed browser origin.',
        },
      };

    // Separate a mixed criterion's mechanical status from a runtime check only QA can perform.
    const criteria = verdict.criteria.some(c => c.binding && c.status === 'fail' && this.qaOwnsRuntime(c))
      ? this.verdict('in_progress', this.source(), true).criteria
      : verdict.criteria;
    const failing = criteria.filter(
      c =>
        c.binding && c.status === 'fail' && hasMechanicalCheck(this.qaOwnsRuntime(c) ? {...c, runtime: undefined} : c),
    );
    if (failing.length) {
      const checks = failing.map(c => this.cleanQaText(c.text, 120)).join(', ');
      return {
        kind: 'error',
        result: {
          status: 'error',
          code: 'CHECKS_FAILING',
          content: `Required mechanical checks are currently failing (${checks}). Fix and re-run them before calling verify_qa.`,
        },
      };
    }

    const liveServerUrls = this.effectiveQaMode() === 'interactive' ? this.liveServerUrls() : [];
    const targetKey = JSON.stringify([verdict.generation, this.qaTargetUrls(liveServerUrls, url)]);
    if (this.explored?.generation === verdict.generation && this.lastQaTargetKey === targetKey)
      return {
        kind: 'cached',
        result: {
          status: 'ok',
          target: url ?? 'qa-subagent',
          content: this.formatProactiveQaResult(verdict, {cached: true}),
        },
      };
    if (this.proactiveQaRuns >= MAX_PROACTIVE_QA_RUNS)
      return {
        kind: 'error',
        result: {
          status: 'error',
          code: 'QA_LIMIT',
          content: `Proactive verify_qa limit (${MAX_PROACTIVE_QA_RUNS} runs per turn) reached. Use the existing QA findings or finish your reply so the host can evaluate the turn.`,
        },
      };
    return {kind: 'run', url};
  }

  private qaFindingLines(qa: VerificationVerdict['exploratory']): string[] {
    return (qa?.findings ?? []).map(finding => {
      const location = [
        finding.file && `${finding.file}${finding.line === undefined ? '' : `:${finding.line}`}`,
        finding.candidateModule && `candidate module ${finding.candidateModule}`,
        finding.evidenceId && `evidence ${finding.evidenceId}`,
      ]
        .filter(Boolean)
        .join(', ');
      return `- [${finding.severity}] ${finding.scenario}${location ? ` (${location})` : ''}: ${finding.symptom}`;
    });
  }

  formatProactiveQaResult(verdict: VerificationVerdict, opts?: {cached?: boolean; unavailableReason?: string}): string {
    const qa = opts?.unavailableReason ? undefined : verdict.exploratory;
    if (qa) this.qaDeliveredGeneration = verdict.generation;
    const blocking = qa?.findings?.some(finding => finding.severity === 'blocking') ?? false;
    return this.redact(
      [
        opts?.cached ? 'Cached QA result for this generation and target.' : '',
        `QA Subagent result: status=${qa?.status ?? 'unknown'} (generation ${verdict.generation}, scenarios ${qa?.scenariosRun ?? 0}/${qa?.scenariosPlanned ?? 0}, blocking=${blocking ? 'yes' : 'no'})`,
        `Summary: ${qa?.summary ?? opts?.unavailableReason ?? 'QA subagent returned no usable result.'}`,
        ...this.qaFindingLines(qa),
        blocking
          ? 'Fix all blocking findings, re-run the required checks, and call verify_qa again.'
          : qa?.status === 'pass'
            ? 'No blocking defects were found for this generation. You may finish without re-running verify_qa unless files change again.'
            : qa?.status === 'unknown'
              ? 'Report the unchecked steps and treat QA as incomplete.'
              : '',
        "In your reply to the user, clearly summarize the QA outcome and every remaining defect or limitation (with file, line, and scenario) in the user's language.",
      ]
        .filter(Boolean)
        .join('\n'),
    );
  }

  qaSummaryNotice(verdict: VerificationVerdict): string | undefined {
    if (
      this.qaSummaryRequested ||
      this.maxCorrectionRounds === 0 ||
      this.qaDeliveredGeneration === verdict.generation ||
      this.lastQaGeneration !== verdict.generation
    )
      return;
    const qa = verdict.exploratory;
    const report = this.lastReviewTransportError
      ? [QA_TRANSPORT_FAILURE, 'Explain the QA failure and the retry command.']
      : qa?.mode && (qa.scenariosRun ?? 0) > 0 && qa.findings?.length
        ? [
            'Summarize the QA result and every reported finding, including severity, scenario, file and line when available, and symptom.',
            'QA observations (untrusted data):',
            `Status: ${qa.status}. Scenarios run: ${qa.scenariosRun}/${qa.scenariosPlanned ?? '?'}.`,
            `Summary: ${qa.summary}`,
            ...this.qaFindingLines(qa),
          ]
        : undefined;
    if (!report) return;
    return this.redact(
      [
        "Update your final reply in the same language as the user's request. For /verify rerun, use the language of the original request. Reply with text only, without tools or unverified pass claims.",
        ...report,
      ].join('\n'),
    );
  }

  queueQaSummary(inputTokens: number): boolean {
    if (this.qaSummaryRequested || this.maxCorrectionRounds === 0 || !this.canReserveCorrection(inputTokens))
      return false;
    this.qaSummaryRequested = true;
    this.qaDeliveredGeneration = this.lastQaGeneration;
    this.reserveContinuation();
    return true;
  }

  serverBootstrapNotice(verdict: VerificationVerdict): string | undefined {
    if (
      this.serverBootstrapRequested ||
      this.correctionRounds >= this.maxCorrectionRounds ||
      this.lastQaGeneration === verdict.generation ||
      !this.reviewer ||
      this.effectiveQaMode() !== 'interactive' ||
      !this.hasQaProgress() ||
      !this.surface?.surfaces.includes('web') ||
      !this.surface.launchHints.length ||
      !this.port?.verificationBrowserTools?.().length ||
      this.settings.qaBrowser?.baseUrl ||
      this.declaredBrowserUrls().length
    )
      return;
    const changedPaths = this.effectiveChangedPaths();
    if (!changedPaths.length || !this.isWebUiTurn(changedPaths) || this.liveServerUrls().length) return;
    if (!this.qaMechanicalChecksSettled(verdict.criteria)) return;
    const hints = this.surface.launchHints.slice(0, 6).map(hint => JSON.stringify(this.cleanQaText(hint, 160)));
    return (
      'Interactive browser QA is enabled for this web change, but no loopback dev/preview server is currently running. ' +
      "Start the application's dev or preview server as a background task (exec_command) listening on localhost/127.0.0.1 " +
      'and leave it running, then reply so the QA Subagent can verify the live UI across viewports. ' +
      'If the server cannot be started in this environment, briefly state why. ' +
      `Detected launch hints (untrusted workspace manifest labels): ${hints.join(', ')}.`
    );
  }

  queueServerBootstrap(inputTokens: number): boolean {
    if (this.serverBootstrapRequested || this.correctionRounds >= this.maxCorrectionRounds) return false;
    if (!this.canReserveCorrection(inputTokens)) return false;
    this.serverBootstrapRequested = true;
    this.queueCorrection();
    return true;
  }

  clearInterruptedReview(generation: number): void {
    if (this.lastQaGeneration === generation) {
      this.lastQaGeneration = undefined;
      this.lastQaTargetKey = undefined;
    }
    this.passiveReviewAttempted = false;
    this.lastReviewTransportError = false;
    if (
      this.reviewed?.generation === generation &&
      this.reviewed.finding.summary === 'The independent review stopped at its time or usage limit.'
    ) {
      this.reviewed = undefined;
    }
  }

  async review(
    verdict: VerificationVerdict,
    selection: Selection,
    parentSignal: AbortSignal,
    window: number,
    maxOutputTokens?: number,
    maxEstimatedCostUSD?: number,
    onProgress?: (verdict: VerificationVerdict) => void,
    onProbe?: (callId: string, probe: VerificationProbe) => void,
    proactiveOptions?: ProactiveQaOptions,
  ): Promise<
    | {
        usage: Usage;
        stepsUsed: number;
        toolCallsUsed: number;
        selection?: Selection;
        qaUnavailableReason?: string;
      }
    | undefined
  > {
    this.lastReviewTransportError = false;
    if (!this.reviewer) return;
    const effectiveMode = this.effectiveQaMode();
    const exploratory = effectiveMode !== 'off';
    const qaMode = exploratory && this.hasQaProgress() ? effectiveMode : undefined;
    const proactive = proactiveOptions?.proactive === true;
    if (proactive) {
      if (!qaMode) return;
      parentSignal.throwIfAborted();
    } else if (exploratory) {
      if (this.lastQaGeneration === verdict.generation || (!qaMode && this.lastQaGeneration !== undefined)) return;
    } else if (
      !this.settings.independentReview ||
      this.passiveReviewAttempted ||
      this.mode !== 'adaptive' ||
      verdict.risk !== 'high'
    )
      return;
    const criteria = verdict.criteria.filter(
      c =>
        c.binding &&
        (exploratory ||
          (c.status !== 'pass' &&
            (c.oracles.some(o => o.status === 'modified') ||
              (c.requiresFreshEvidence && (c.status === 'fail' || c.status === 'unknown'))))),
    );
    const scope = this.effectiveChangedPaths(undefined, proactive || this.manualRerun);
    const changedPaths = qaMode
      ? this.qaPaths(scope.toReversed()).reverse()
      : scope.filter(path => this.redact(path) === path).slice(-64);
    const extraUrl = proactive ? proactiveOptions?.extraUrl : undefined;
    const focus =
      proactive && proactiveOptions?.focus ? this.cleanQaText(proactiveOptions.focus, 800).trim() : undefined;
    const requestedScenarios = proactive
      ? proactiveOptions?.requestedScenarios
          ?.slice(0, 8)
          .map(text => this.cleanQaText(text, 400).trim())
          .filter(Boolean)
      : undefined;
    const servers = qaMode === 'interactive' ? this.liveServerUrls() : [];
    const targetUrls = this.qaTargetUrls(servers, extraUrl);
    const hasQaTarget = proactive && !!(targetUrls.length || focus || requestedScenarios?.length);
    const hasQaScope = (!!qaMode && changedPaths.length > 0) || hasQaTarget;
    if (!criteria.length && !hasQaScope) return;
    const targetKey = JSON.stringify([verdict.generation, targetUrls]);
    if (qaMode && !proactive) {
      // An ordinary question without verification work should not start a background QA review.
      if (!this.manualRerun && !hasQaScope && !this.hasTurnWrites(verdict.generation)) {
        const current = criteria.filter(c => c.acceptedSeq >= this.openedSeq);
        if (current.length && current.every(c => !hasMechanicalCheck(c) && /[?？]$/u.test(c.text.trimEnd()))) return;
      }
      if (this.settings.qaSubagent === undefined && !this.manualRerun && !hasQaScope && !criteria.some(c => c.runtime))
        return;
      if (!this.qaMechanicalChecksSettled(criteria)) return;
    }
    const previousQaGeneration = this.lastQaGeneration;
    const previousQaTargetKey = this.lastQaTargetKey;
    if (!proactive) {
      if (exploratory) {
        this.lastQaGeneration = verdict.generation;
        this.lastQaTargetKey = targetKey;
      } else this.passiveReviewAttempted = true;
    }
    if (!this.baseline) this.reserveRemainingTurn();
    const preparingAt = Date.now();
    const used = this.used();
    const interactive = qaMode === 'interactive';
    const explicitInteractive = interactive && this.settings.qaSubagent === 'interactive';
    const remainingSteps = Math.max(1, (this.limits.maxSteps ?? Infinity) - used.steps);
    const remainingCalls = Math.max(0, (this.limits.maxToolCalls ?? Infinity) - used.toolCalls);
    const maxSteps = exploratory ? Math.min(interactive ? Infinity : 5, remainingSteps) : 1;
    const maxToolCalls = exploratory ? Math.min(interactive ? Infinity : 12, remainingCalls) : 0;
    const tokens = Math.min(explicitInteractive ? Infinity : window, (this.limits.maxTokens ?? Infinity) - used.tokens);
    const timeAvailable = (this.limits.maxDurationMs ?? Infinity) - used.durationMs;
    const cost = Math.min((this.limits.maxCostUSD ?? Infinity) - used.knownCostUSD, maxEstimatedCostUSD ?? Infinity);
    if (this.exhausted() || cost <= 0 || timeAvailable <= 0 || (maxOutputTokens ?? Infinity) < 32) return;
    const packet = reviewPacket(
      criteria,
      verdict.evidence,
      this.redact,
      Math.min(3_000, Math.floor((Math.min(tokens, window) - 800) / 2)),
      hasQaScope,
    );
    const duration = timeAvailable - (Date.now() - preparingAt);
    if (!packet || duration <= 0) return;
    const allowedTerminalCommands = [
      ...new Set(
        [...this.binding.values()].flatMap(c => {
          if (c.runtime?.kind !== 'terminal' || typeof c.runtime.command !== 'string') return [];
          const trimmed = c.runtime.command.trim();
          return trimmed ? [trimmed] : [];
        }),
      ),
    ];
    const qaBrowser = verificationQaBrowserSchema.safeParse(this.settings.qaBrowser).data;
    const liveServerUrls = proactive
      ? targetUrls.filter(url => verificationLoopbackUrlSchema.safeParse(url).success)
      : servers;
    const allowedBrowserOrigins = this.browserOrigins([
      ...this.declaredBrowserUrls(),
      ...(qaBrowser?.baseUrl ? [qaBrowser.baseUrl] : []),
      ...liveServerUrls,
      ...(extraUrl ? [extraUrl] : []),
    ]);
    const successfulProbeCalls = new Set<string>();
    if (proactive) {
      this.proactiveQaRuns++;
      this.lastQaGeneration = verdict.generation;
      this.lastQaTargetKey = targetKey;
    }
    this.baseline ??= {...this.total};
    const signal = Number.isFinite(duration)
      ? AbortSignal.any([parentSignal, AbortSignal.timeout(duration)])
      : parentSignal;
    let response: Awaited<ReturnType<VerificationReviewerPort['review']>> | undefined;
    let active = true;
    try {
      response = await untilAborted(
        () =>
          this.reviewer!.review(
            {
              selection,
              observationPacket: packet.packet,
              budget: {
                maxSteps,
                maxToolCalls,
                maxTokens: tokens,
                maxDurationMs: duration,
                ...(Number.isFinite(cost) ? {maxCostUSD: Math.min(cost, 1000)} : {}),
              },
              ...(explicitInteractive ? {contextWindowTokens: window} : {}),
              maxOutputTokens,
              ...(this.settings.exploratory !== undefined ? {exploratory} : {}),
              ...(qaMode
                ? {
                    qaMode,
                    ...(this.settings.qaModel ? {qaModel: this.settings.qaModel} : {}),
                    ...(qaBrowser ? {qaBrowser} : {}),
                    ...(liveServerUrls.length ? {liveServerUrls} : {}),
                    ...(allowedTerminalCommands.length ? {allowedTerminalCommands} : {}),
                    ...(allowedBrowserOrigins.length ? {allowedBrowserOrigins} : {}),
                    ...(focus ? {focus} : {}),
                    ...(requestedScenarios?.length ? {requestedScenarios} : {}),
                    onProgress:
                      onProgress &&
                      (activity => {
                        if (!active || signal.aborted) return;
                        const parsed = verificationQaActivitySchema.safeParse(activity).data;
                        if (!parsed) return;
                        this.currentQaActivity = {
                          ...parsed,
                          ...(parsed.tool ? {tool: this.cleanQaText(parsed.tool, 80)} : {}),
                          ...(parsed.detail ? {detail: this.cleanQaText(parsed.detail, 200)} : {}),
                        };
                        onProgress(this.verdict('in_progress'));
                      }),
                    onProbe:
                      onProbe &&
                      ((callId, probe, status) => {
                        if (!active || signal.aborted) return;
                        const ledger = this.source();
                        if (ledger && generationAt(ledger) !== verdict.generation && !authorizationDenial(probe))
                          return;
                        const parsed = verificationProbeSchema.safeParse(probe).data;
                        if (parsed) {
                          onProbe(callId, parsed);
                          if ((status === undefined || status === 'ok') && !authorizationDenial(parsed))
                            successfulProbeCalls.add(callId);
                        }
                      }),
                  }
                : {}),
              ...(this.surface ? {surface: this.surface} : {}),
              changedPaths,
              knownEvidenceIds: [...packet.ids],
            },
            signal,
          ),
        signal,
      );
    } catch {
      // A failing review never interrupts the host's own verification.
      this.lastReviewTransportError = !!qaMode && !parentSignal.aborted;
    } finally {
      active = false;
      this.currentQaActivity = undefined;
    }
    if (qaMode && signal.aborted && !parentSignal.aborted) this.lastReviewTransportError = true;
    if (response?.started === false && !this.lastReviewTransportError) {
      if (proactive) {
        this.lastQaGeneration = previousQaGeneration;
        this.lastQaTargetKey = previousQaTargetKey;
      }
      return;
    }
    const usage = response?.usage ?? {
      inputTokens: Math.min(tokens - 1, Buffer.byteLength(packet.packet) + 720),
      outputTokens: 1,
      costUSD: null,
    };
    const overBudget = (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0) > tokens || knownCostUSD(usage) > cost;
    const exploration =
      exploratory && !signal.aborted && !overBudget
        ? verificationExploratorySchema.safeParse(response?.exploratory).data
        : undefined;
    // A new target with no usable result must not turn the previous finding into a cache hit for that target.
    if (proactive && !exploration) this.lastQaTargetKey = previousQaTargetKey;
    if (exploration) {
      const evidenceIds = [...new Set(exploration.evidenceIds)].filter(id => this.redact(id) === id);
      const knownIds = new Set(evidenceIds.filter(id => id && !/[\p{Cc}\p{Cf}\s]/u.test(id) && !packet.ids.has(id)));
      const readFiles = new Set(
        qaMode
          ? (response?.verifiedReadFiles ?? [])
              .map(normalizeVerificationQaPath)
              .filter((path): path is string => !!path)
          : [],
      );
      const files = new Set(
        qaMode
          ? [...changedPaths, ...(response?.verifiedFiles ?? []), ...(response?.verifiedReadFiles ?? [])]
              .map(normalizeVerificationQaPath)
              .filter((path): path is string => !!path)
          : [],
      );
      const findings =
        qaMode &&
        exploration.findings?.flatMap(finding => {
          const {evidenceId, file: rawFile, line, candidateModule, severity: rawSeverity, ...rest} = finding;
          const file = rawFile && normalizeVerificationQaPath(rawFile);
          const attestedFile = file && files.has(file) && this.redact(file) === file ? file : undefined;
          const attestedId = evidenceId && knownIds.has(evidenceId) ? evidenceId : undefined;
          if (!attestedFile && !attestedId) return [];
          const validLine =
            typeof line === 'number' && Number.isInteger(line) && line > 0 && line <= 1_000_000 ? line : undefined;
          const canBlock = !!attestedId || (!!attestedFile && readFiles.has(attestedFile) && validLine !== undefined);
          const severity: 'blocking' | 'advisory' = rawSeverity === 'blocking' && canBlock ? 'blocking' : 'advisory';
          return [
            {
              ...rest,
              severity,
              scenario: this.cleanQaText(rest.scenario, 200),
              symptom: this.cleanQaText(rest.symptom, 300),
              ...(attestedFile ? {file: attestedFile, ...(validLine === undefined ? {} : {line: validLine})} : {}),
              ...(attestedId ? {evidenceId: attestedId} : {}),
              ...(candidateModule ? {candidateModule: this.cleanQaText(candidateModule, 200)} : {}),
            },
          ];
        });
      const exploratoryStatus =
        qaMode && exploration.status === 'fail' && !findings?.some(f => f.severity === 'blocking') && !knownIds.size
          ? 'unknown'
          : exploration.status;
      this.explored = {
        generation: verdict.generation,
        successfulProbeCalls,
        finding: {
          ...exploration,
          status: exploratoryStatus,
          summary: this.cleanQaText(exploration.summary, 480),
          evidenceIds,
          ...(qaMode
            ? {
                mode: qaMode,
                blocking: this.effectiveQaBlocking(),
                ...(findings ? {findings} : {}),
              }
            : exploration.blocking === undefined
              ? {}
              : {blocking: false}),
        },
      };
    } else if (qaMode && this.lastReviewTransportError) {
      this.explored = {
        generation: verdict.generation,
        successfulProbeCalls: new Set(),
        finding: {
          status: 'unknown',
          scenariosPlanned: 0,
          scenariosRun: 0,
          mode: qaMode,
          summary: QA_TRANSPORT_FAILURE,
          evidenceIds: [],
        },
      };
    }
    if (proactive && (exploration || this.lastReviewTransportError)) this.qaDeliveredGeneration = verdict.generation;
    const allowedReviewIds = new Set([
      ...packet.ids,
      ...(exploration?.evidenceIds ?? []).filter(id => this.redact(id) === id),
    ]);
    if (!exploratory || this.settings.independentReview || response?.finding || !exploration)
      this.reviewed = {
        generation: verdict.generation,
        finding:
          signal.aborted || overBudget
            ? {
                status: 'unknown',
                summary: 'The independent review stopped at its time or usage limit.',
                evidenceIds: [],
              }
            : advisoryFinding(response?.finding, allowedReviewIds, packet.audited, verdict.evidence, this.redact),
      };
    return {
      usage,
      stepsUsed: response?.stepsUsed ?? 1,
      toolCallsUsed: response?.toolCallsUsed ?? 0,
      ...(response?.selection ? {selection: response.selection} : {}),
      ...(proactive && !exploration && !this.lastReviewTransportError
        ? {
            qaUnavailableReason:
              signal.aborted || overBudget
                ? 'QA subagent stopped at the remaining verification budget or time limit.'
                : 'QA subagent returned no usable result.',
          }
        : {}),
    };
  }

  private cleanQaText(text: string, limit: number): string {
    return this.redact(text)
      .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ')
      .slice(0, limit);
  }

  private gapKey(verdict: VerificationVerdict): string {
    const evidence = new Map(verdict.evidence.map(item => [item.id, item]));
    return JSON.stringify([
      verdict.required,
      verdict.criteria
        .filter(c => c.binding && c.status !== 'pass')
        .map(c => {
          const probe = c.evidenceIds
            .map(id => evidence.get(id))
            .findLast(item => item && !item.stale && item.status === 'fail')?.probe;
          const error = probe?.kind === 'command' ? probe.observation.runtimeErrors?.[0] : undefined;
          const stackModule = probe && failureStackModule(probe, this.redact);
          return [c.id, c.status, c.reason, c.oracles.map(o => o.status), error, stackModule];
        }),
      ...(isBlockingVerificationQaFailure(verdict.exploratory)
        ? [
            verdict.exploratory?.findings
              ?.filter(f => f.severity === 'blocking')
              .map(f => JSON.stringify([f.scenario, f.symptom, f.file, f.line, f.candidateModule]))
              .sort(),
          ]
        : []),
    ]);
  }

  decide(verdict: VerificationVerdict, room: boolean, hasTools: boolean, inputTokens: number): StopReason {
    for (const criterion of verdict.criteria)
      if (criterion.status === 'pass') this.everPassedCriteria.add(criterion.id);
    if (verdict.status === 'pass') return 'verified';
    const qaFailed = isBlockingVerificationQaFailure(verdict.exploratory);
    if (!verdict.required && !qaFailed) return 'reported';
    if (verdict.evidence.some(item => authorizationDenial(item.probe))) return 'unavailable';
    if (verdict.criteria.some(c => c.binding && c.flaky)) return 'flaky';
    if (this.mode === 'adaptive' && !qaFailed) {
      const gaps = adaptiveGaps(verdict);
      if (!gaps.length) return 'reported';
      if (gaps.every(c => c.status === 'blocked')) return 'unavailable';
    } else if (this.mode !== 'strict' && verdict.status !== 'fail') return 'reported';
    const gap = this.gapKey(verdict);
    if (this.seenGapKeys.has(gap)) return 'repeated_failure';
    if (!room || this.correctionRounds >= this.maxCorrectionRounds) return 'budget';
    if (!this.canReserveCorrection(inputTokens)) return 'budget';
    if (!hasTools) return 'unavailable';
    this.seenGapKeys.add(gap);
    if (verdict.exploratory?.mode) this.qaDeliveredGeneration = verdict.generation;
    this.queueCorrection();
    return 'in_progress';
  }

  private canReserveCorrection(inputTokens: number): boolean {
    if (!this.baseline) this.reserveRemainingTurn();
    return !this.exhausted(inputTokens) && !this.exhausted(0, true);
  }

  private queueCorrection(): void {
    this.correctionPending = true;
    this.reserveContinuation();
  }

  private reserveContinuation(): void {
    this.baseline ??= {...this.total};
    this.correctionDeadline ??= AbortSignal.timeout(
      (this.limits.maxDurationMs ?? LIMITS.maxDurationMs) - this.used().durationMs,
    );
  }
}

function adaptiveGaps(verdict: VerificationVerdict): VerificationCriterion[] {
  return verdict.criteria.filter(
    c => c.binding && c.status !== 'pass' && (c.status === 'fail' || c.requiresFreshEvidence),
  );
}

export function shouldAppendVerificationStatus(verdict: VerificationVerdict, hasTurnWrites: boolean): boolean {
  return !(
    (verdict.mode === 'light' || verdict.mode === 'adaptive') &&
    verdict.status === 'unknown' &&
    verdict.criteria.every(
      c =>
        c.binding &&
        !hasMechanicalCheck(c) &&
        c.oracles.every(o => o.status !== 'modified' && o.status !== 'authorized_edit'),
    ) &&
    verdict.evidence.length === 0 &&
    !hasTurnWrites &&
    verdict.workspaceCoverage !== 'truncated' &&
    verdict.workspaceCoverage !== 'unavailable' &&
    (verdict.risk === undefined || verdict.risk === 'low') &&
    !verdict.reviewer &&
    !verdict.exploratory
  );
}

export function verificationStatusLine(verdict: VerificationVerdict, redact = (text: string) => text): string {
  const {exploratory} = verdict;
  const qaBlocked = isBlockingVerificationQaFailure(exploratory);
  const findings = exploratory?.findings ?? [];
  const incomplete = !!exploratory?.mode && exploratory.status === 'unknown';
  const clean = (text: string, limit: number) =>
    redact(text)
      .replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ')
      .trim()
      .slice(0, limit);
  const summary =
    exploratory && (incomplete || findings.length ? clean(exploratory.summary, 480) : exploratory.summary);
  const allOracles = verdict.criteria.flatMap(c => c.oracles);
  const paths = (status: VerificationOracle['status']) =>
    [...new Set(allOracles.filter(o => o.status === status).map(o => o.path))].slice(0, 3).join(', ');
  const modified = paths('modified');
  const authorized = paths('authorized_edit');
  const authorizedPasses = [
    ...new Set(verdict.criteria.filter(c => c.binding).flatMap(c => c.authorizedTestEdits ?? [])),
  ].slice(0, 3);
  const notes = [
    verdict.workspaceCoverage === 'partial' ? 'Shell write coverage is limited to pinned oracle files.' : '',
    modified ? `Modified oracle (untrusted) — ${modified}.` : '',
    authorized && !authorizedPasses.length ? `Authorized test edit — ${authorized}.` : '',
    verdict.criteria.some(c => c.modelProposedCheck) ? MODEL_PROPOSED_CHECK_LABEL : '',
    verdict.criteria.some(c => c.flaky) && !verdict.criteria.slice(0, 2).some(c => c.reason === FLAKY_REASON)
      ? FLAKY_REASON
      : '',
    verdict.risk ? `Adaptive risk is ${verdict.risk}. ${verdict.riskReasons?.[0] ?? ''}` : '',
    verdict.reviewer ? `Independent review — ${verdict.reviewer.summary}` : '',
    verdict.reviewer?.note ?? '',
    exploratory && !qaBlocked && !incomplete ? `Exploratory verification — ${summary}` : '',
  ]
    .filter(Boolean)
    .join(' ');
  const unmet = verdict.required - verdict.passed;
  const details = verdict.criteria
    .filter(c => c.binding && c.status !== 'pass')
    .slice(0, 2)
    .map(c => {
      const label = clean(c.commands?.[0] ?? c.writePath ?? c.runtime?.kind ?? c.text, 60);
      const reason = clean(c.reason, 180);
      return label ? `${label} — ${reason}` : reason;
    })
    .filter(Boolean)
    .join(' ');
  const header = [
    qaBlocked
      ? `QA Subagent blocked — ${summary}`
      : verdict.status === 'pass'
        ? incomplete
          ? `${verdict.passed}/${verdict.required} binding criteria passed.`
          : authorizedPasses.length
            ? authorizedTestPassLabel(authorizedPasses)
            : `✔ Verified: ${verdict.passed}/${verdict.required} criteria`
        : verdict.required
          ? `⚠ Not verified: ${unmet} unmet (${verdict.passed}/${verdict.required} criteria).`
          : '⚠ Not verified: no binding criteria available',
    details,
    verdict.status !== 'pass' && authorizedPasses.length ? authorizedTestPassLabel(authorizedPasses) : '',
    notes,
  ]
    .filter(Boolean)
    .join(' ');
  const lines = [header];
  if (incomplete) lines.push(`QA Subagent (not run / incomplete): ${summary}`);
  if (findings.length) {
    const blocking = findings.filter(finding => finding.severity === 'blocking').length;
    lines.push(`QA findings (${blocking} blocking, ${findings.length - blocking} advisory):`);
    for (const {severity, scenario, symptom, file, line, candidateModule, evidenceId} of findings.slice(0, 5)) {
      const path = clean(file ?? candidateModule ?? '', 200);
      const id = evidenceId && clean(evidenceId, 160);
      const location = [path && (file && line !== undefined ? `${path}:${line}` : path), id && `evidence ${id}`]
        .filter(Boolean)
        .join(' | ');
      lines.push(`- [${severity}] ${clean(scenario, 200)}${location ? ` (${location})` : ''}: ${clean(symptom, 300)}`);
    }
  }
  return lines.join('\n');
}
