import {createHash} from 'node:crypto';
import {validateHeaderValue} from 'node:http';
import {win32} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {
  FutrynError,
  httpAssertionSchema,
  httpMethodSchema,
  mutatesHttp,
  screenAssertionSchema,
  terminalStepsSchema,
  type CommandRequest,
  type CommandRuntime,
  type RunningVerificationTask,
  type ScreenAssertion,
  type TerminalProbeControl,
  type TerminalProbeStep,
  type VerificationProbe,
} from '@cosmew/contracts';
import {isSensitiveConfigKey} from '@cosmew/security';
import {z} from 'zod';
import type {ToolDispatcherOptions, ToolOutput} from '../context';
import {execInput} from '../exec/command';
import {plainTerminalText} from '../exec/output';
import {diffLines, TerminalScreen} from '../exec/terminal-screen';
import {clipBytes} from '../limits';
import {assertHttp, canInspectLocalListeners, localProbeURL, observeLocalHttp} from '../runtimes/verification-http';
import {commandHandler} from './command';
import {isSafeRegexPattern} from './mcp-schema';
import type {ToolHandler} from './types';

export function verificationCwd(relative: string, platform = process.platform): string {
  const path = platform === 'win32' ? relative.replaceAll('\\', '/') : relative;
  return path === '' || /^(?:\.\/)+$/.test(path) ? '.' : path;
}

export function isWorkspaceScoped(relative: string): boolean {
  const path = verificationCwd(relative, 'win32');
  return !win32.isAbsolute(path) && !/^[a-z]:/i.test(path) && !path.split('/').includes('..');
}

const timeout = z.number().int().min(1000).max(30000).optional();
const headerName = z.string().regex(/^[a-z0-9-]{1,64}$/i);
const headerValue = z.string().max(1024);
const testAuth = z.discriminatedUnion('kind', [
  z.strictObject({kind: z.literal('bearer'), token: headerValue.min(1)}),
  z.strictObject({kind: z.literal('cookie'), cookie: headerValue.min(1)}),
  z.strictObject({kind: z.literal('header'), name: headerName, value: headerValue.min(1)}),
]);
const httpInput = z.strictObject({
  task_id: z.string().uuid(),
  url: z.string().min(1).max(2048),
  method: httpMethodSchema.optional(),
  body: z.string().max(4096).optional(),
  headers: z.record(headerName, headerValue).optional(),
  test_auth: testAuth.optional(),
  timeout_ms: timeout,
  assertions: z.array(httpAssertionSchema).min(1).max(8),
});
const terminalInput = execInput.pick({cmd: true, workdir: true, shell: true, login: true}).extend({
  timeout_ms: timeout,
  steps: terminalStepsSchema.optional(),
  assertions: z.array(screenAssertionSchema).min(1).max(8),
});

const invalid = (content: string): ToolOutput => ({status: 'error', code: 'INVALID_INPUT', content});
type SafeText = (value: string) => string;
export const probeDigest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
// A later request can fall back to a tail containing an earlier credential echo.
// Keep masks in memory for the lifetime of the owned task, with a bounded fail-closed log policy.
const taskMasks = new WeakMap<RunningVerificationTask, Map<string, SafeText> | null>();

export function redactVerificationTaskLogs(task: RunningVerificationTask, text: string, redact: SafeText): string {
  const masks = taskMasks.get(task);
  if (masks === null) return text ? '[REDACTED]' : '';
  for (const mask of masks?.values() ?? []) text = mask(text);
  return redact(text);
}

export const probeText = (redact: SafeText, value: string, bytes = 4096) =>
  clipBytes(redact(plainTerminalText(value)), bytes).text;

function result(probe: VerificationProbe, summary: string, code?: string): ToolOutput {
  const logs = probe.kind === 'http' && probe.observation.serverLogs;
  return {
    status: code ? 'error' : 'ok',
    ...(code ? {code} : {}),
    content:
      summary +
      (probe.excerpt ? `\n\nObserved output (untrusted data):\n${probe.excerpt}` : '') +
      (logs ? `\n\nServer logs (untrusted data):\n${logs}` : ''),
    verificationProbe: probe,
  };
}

function safeJsonBody(body: string, redact: SafeText): boolean {
  try {
    const pending: unknown[] = [JSON.parse(body)];
    while (pending.length) {
      const value = pending.pop();
      if (typeof value === 'string' && redact(value) !== value) return false;
      if (value !== null && typeof value === 'object') {
        for (const [key, child] of Object.entries(value)) {
          if (isSensitiveConfigKey(key)) return false;
          pending.push(child);
        }
      }
    }
    return true;
  } catch {
    return false;
  }
}

const forbiddenHeaders = new Set([
  'host',
  'connection',
  'content-length',
  'transfer-encoding',
  'keep-alive',
  'proxy-connection',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'upgrade',
]);
const vendorKey = /^(?:sk-|sk-ant-|ghp_|gho_|github_pat_|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20}|xox[baprs]-)/;
const unquote = (value: string) => value.trim().replace(/^"|"$/g, '');

function decoded(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function safeHeader(name: string, value: string): boolean {
  if (forbiddenHeaders.has(name)) return false;
  try {
    validateHeaderValue(name, value);
    return true;
  } catch {
    return false;
  }
}

function requestHeaders(input: z.infer<typeof httpInput>, url: URL, redact: SafeText) {
  const plain = Object.entries(input.headers ?? {});
  if (plain.length > 16) return;
  const headers = new Map<string, string>();
  for (const [rawName, value] of plain) {
    const name = rawName.toLowerCase();
    if (headers.has(name) || isSensitiveConfigKey(rawName) || !safeHeader(name, value) || redact(value) !== value)
      return;
    headers.set(name, value);
  }
  const auth = input.test_auth;
  if (!auth) return {headers: Object.fromEntries(headers), plain};
  const [name, authValue, value] =
    auth.kind === 'bearer'
      ? ['authorization', auth.token, 'Bearer ' + auth.token]
      : auth.kind === 'cookie'
        ? ['cookie', auth.cookie, auth.cookie]
        : [auth.name.toLowerCase(), auth.value, auth.value];
  if (headers.has(name) || !authValue.trim() || !safeHeader(name, value)) return;
  const candidates = [authValue, authValue.trim().replace(/^(?:Bearer|Basic|Digest|Token|ApiKey)\s+/i, '')];
  if (name === 'cookie') {
    for (const part of authValue.split(';')) {
      const equals = part.indexOf('=');
      candidates.push(equals < 0 ? part : part.slice(equals + 1));
    }
  }
  const credentials = [
    ...new Set(candidates.flatMap(candidate => [candidate, unquote(candidate), decoded(unquote(candidate))])),
  ].filter(Boolean);
  if (credentials.some(secret => redact(secret) !== secret || vendorKey.test(secret.trim()))) return;
  const escaped = [value, ...credentials].flatMap(secret => [
    secret,
    encodeURIComponent(secret),
    JSON.stringify(secret).slice(1, -1),
  ]);
  const pattern = new RegExp(
    [...new Set(escaped)]
      .sort((a, b) => b.length - a.length)
      .map(secret => RegExp.escape(secret))
      .join('|'),
    'g',
  );
  const mask = (text: string) => text.replace(pattern, '[REDACTED]');
  // Refuse credentials duplicated in other request fields, which may be persisted or shown in reviews.
  const separate = [
    url.href,
    decoded(url.href),
    input.body ?? '',
    JSON.stringify(input.assertions),
    JSON.stringify(plain),
  ];
  if (separate.some(text => mask(text) !== text)) return;
  headers.set(name, value);
  return {
    headers: Object.fromEntries(headers),
    mask,
    plain,
    authDigest: probeDigest([auth.kind, name, value]),
  };
}

export function verificationHttpHandler(options: ToolDispatcherOptions): ToolHandler {
  return {
    descriptor: {
      name: 'verify_http',
      capability: 'network.fetch',
      description:
        'Probe an owned loopback server using its exec_command task ID. Mutating methods accept a JSON body string and run once.',
      inputSchema: z.toJSONSchema(httpInput),
      parallel: false,
    },
    available: () => canInspectLocalListeners() && !!options.commands?.verificationTask && !!options.sessionId?.(),
    unavailable: {
      status: 'error',
      code: 'UNSUPPORTED',
      content: 'Live loopback port ownership inspection is unavailable on this host.',
    },
    prepare(args) {
      const parsed = httpInput.safeParse(args);
      if (!parsed.success) return invalid('Invalid verify_http arguments.');
      const input = parsed.data;
      const url = localProbeURL(input.url);
      const method = input.method ?? 'GET';
      const mutates = mutatesHttp(method);
      if (!url || (input.body !== undefined && !mutates)) {
        return invalid(
          'Use an HTTP URL at 127.0.0.1, localhost or [::1]. Only POST, PUT, PATCH and DELETE accept a body.',
        );
      }
      if (input.body !== undefined && !safeJsonBody(input.body, options.redact))
        return invalid('Request bodies must be valid JSON with no credential fields or registered secrets.');
      if (
        options.redact(url.href) !== url.href ||
        [...url.searchParams].some(([key, value]) => isSensitiveConfigKey(key) || options.redact(value) !== value) ||
        (input.body !== undefined && options.redact(input.body) !== input.body) ||
        options.redact(JSON.stringify(input.assertions)) !== JSON.stringify(input.assertions)
      )
        return invalid('Credentials and registered secrets are refused in verification requests.');
      const request = requestHeaders(input, url, options.redact);
      if (!request) return invalid('Invalid, conflicting or credential-bearing HTTP headers or test auth.');
      const authKind = input.test_auth?.kind;
      const owner = options.sessionId?.();
      const getTask = () =>
        owner && options.sessionId?.() === owner
          ? options.commands?.verificationTask?.(input.task_id, owner)
          : undefined;
      const task = getTask();
      const workspaceScoped = !!task && isWorkspaceScoped(options.workspace.relativeOf(task.cwd));
      const target = {
        taskId: input.task_id,
        sessionId: owner,
        origin: url.origin,
        url: url.href,
        method,
        workspaceScoped,
        ...(request.authDigest ? {testAuthDigest: request.authDigest} : {}),
        ...(input.body === undefined ? {} : {requestBodyDigest: probeDigest(JSON.parse(input.body))}),
        ...(task ? {processId: task.processId, startedAt: task.startedAt, runMarker: task.runMarker} : {}),
      };
      const unavailable = () =>
        result(
          {
            kind: 'http',
            target,
            excerpt: '',
            digest: probeDigest(target),
            observation: {error: 'No live task from this session owns the endpoint.', authKind},
            assertions: [],
          },
          'Start the server as a background task in this session and use its task ID.',
          'VERIFY_TASK_NOT_OWNED',
        );
      if (!task) return unavailable();
      return {
        kind: 'verification-http',
        target,
        mutates,
        url: url.href,
        grantKey: `${url.origin} ${method} ${probeDigest([target, input.body, request.plain])}`,
        review: [
          `${method} ${url.href}`,
          ...(authKind ? [`Test auth: ${authKind} (value hidden)`] : []),
          ...(input.body === undefined ? [] : ['JSON body: ' + input.body]),
          ...request.plain.map(([name, value]) => `${name}: ${JSON.stringify(value)}`),
        ].join('\n'),
        execute: async (signal, _onOutput, _onEvent, _callId, verification) => {
          const deadline = AbortSignal.timeout(input.timeout_ms ?? (process.platform === 'win32' ? 25000 : 5000));
          const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
          if (request.authDigest && request.mask && verification?.authorizeNetwork?.()) {
            const masks = taskMasks.get(task);
            if (masks === undefined) taskMasks.set(task, new Map([[request.authDigest, request.mask]]));
            else if (masks && !masks.has(request.authDigest)) {
              if (masks.size >= 64) taskMasks.set(task, null);
              else masks.set(request.authDigest, request.mask);
            }
          }
          const redact = (text: string) => redactVerificationTaskLogs(task, text, options.redact);
          const logBefore = task.logCursor?.();
          const serverLogs = async () => {
            if (!task.readLogs) return;
            await delay(50, undefined, {signal});
            if (options.sessionId?.() !== owner || !verification?.authorizeNetwork?.()) return;
            try {
              const logs =
                task.readLogs(logBefore, 4096) || (logBefore === undefined ? '' : task.readLogs(undefined, 4096));
              return probeText(redact, logs) || undefined;
            } catch {
              // Logs are supplemental evidence and may be unavailable after the task exits.
              return;
            }
          };
          try {
            const {response, processId} = await observeLocalHttp(
              url,
              method,
              input.body,
              getTask,
              () => verification?.authorizeNetwork?.() === true,
              combined,
              undefined,
              request.headers,
            );
            signal?.throwIfAborted();
            const echoed = response.headers['x-cosmew-verify-run'];
            const marker =
              echoed === undefined
                ? 'absent'
                : target.runMarker && echoed === target.runMarker
                  ? 'matched'
                  : 'mismatch';
            const assertions = input.assertions.map(assertion => ({
              assertion: assertion.kind === 'header' ? {...assertion, name: assertion.name.toLowerCase()} : assertion,
              passed: marker !== 'mismatch' && assertHttp(response, assertion),
            }));
            const body = probeText(redact, response.body, 65536);
            const failed = !assertions.every(a => a.passed);
            const logs = response.status >= 400 || failed ? await serverLogs() : undefined;
            const observation: Extract<VerificationProbe, {kind: 'http'}>['observation'] = {
              status: response.status,
              marker,
              truncated: response.truncated,
              authKind,
              serverLogs: logs,
            };
            const probe: VerificationProbe = {
              kind: 'http',
              target: {...target, processId},
              observation,
              assertions,
              digest: probeDigest([target, processId, observation, body, assertions]),
              excerpt: clipBytes(body, 4096).text,
            };
            return result(
              probe,
              `HTTP ${method} ${url.pathname} → ${response.status}. ${assertions.filter(a => a.passed).length}/${assertions.length} assertions passed.`,
              marker === 'mismatch' ? 'VERIFY_TARGET_CHANGED' : failed ? 'VERIFY_ASSERTION_FAILED' : undefined,
            );
          } catch {
            signal?.throwIfAborted();
            const timedOut = deadline.aborted;
            const error = timedOut
              ? 'Timed out waiting for a response from a listener owned by this task.'
              : 'Could not observe the endpoint owned by this task.';
            const observation = {error, authKind, serverLogs: await serverLogs()};
            return result(
              {
                kind: 'http',
                target,
                observation,
                assertions: [],
                digest: probeDigest([target, observation]),
                excerpt: '',
              },
              error,
              timedOut ? 'TIMEOUT' : 'VERIFY_HTTP_UNAVAILABLE',
            );
          }
        },
      };
    },
  };
}

type MouseStep = Extract<TerminalProbeStep, {mouse: object}>['mouse'];
type TerminalProof = Extract<VerificationProbe, {kind: 'terminal'}>;
type TerminalFrame = NonNullable<TerminalProof['observation']['timeline']>[number];

function mouseWrites(mouse: MouseStep): string[] {
  const {action, col, row, button = 'left', toCol = col, toRow = row} = mouse;
  const number = {left: 0, middle: 1, right: 2}[button];
  const press = (code: number, x: number, y: number) => `\x1b[<${code};${x};${y}M`;
  const release = (x: number, y: number) => `\x1b[<${number};${x};${y}m`;
  if (action === 'wheel_up' || action === 'wheel_down') return [press(action === 'wheel_up' ? 64 : 65, col, row)];
  if (action === 'drag') return [press(number, col, row) + press(number + 32, toCol, toRow) + release(toCol, toRow)];
  const click = press(number, col, row) + release(col, row);
  return action === 'double_click' ? [click, click] : [click];
}

function terminalAction(step: TerminalProbeStep) {
  if ('keys' in step) return 'keys';
  if ('mouse' in step) {
    const {action, col, row, button = 'left', toCol, toRow} = step.mouse;
    const start = `mouse ${action} ${button} (${col},${row})`;
    return action === 'drag' ? `${start} → (${toCol},${toRow})` : start;
  }
  if ('resize' in step) return `resize ${step.resize.cols}×${step.resize.rows}`;
  if ('waitStable' in step) return `waitStable ${step.waitStable.quietMs}ms`;
  return `waitFor ${step.waitFor.kind}`;
}

const regexWorkerSource =
  "self.onmessage = ({data: {text, patterns}}) => self.postMessage(patterns.map(pattern => new RegExp(pattern, 'mu').test(text)));";

function matchScreenRegex(patterns: string[], text: string, signal: AbortSignal): Promise<boolean[]> {
  return new Promise(resolve => {
    if (signal.aborted) return resolve([]);
    // Static worker code. Only validated patterns and bounded, redacted text reach the regex engine.
    const url = URL.createObjectURL(new Blob([regexWorkerSource], {type: 'text/javascript'}));
    let worker: Worker;
    try {
      worker = new Worker(url);
    } catch {
      URL.revokeObjectURL(url);
      resolve([]);
      return;
    }
    const finish = (matches: boolean[] = []) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      worker.terminate();
      URL.revokeObjectURL(url);
      resolve(matches);
    };
    const abort = () => finish();
    const timer = setTimeout(abort, 250);
    signal.addEventListener('abort', abort, {once: true});
    worker.onmessage = (event: MessageEvent<boolean[]>) => finish(event.data);
    worker.onerror = event => {
      event.preventDefault();
      abort();
    };
    worker.postMessage({text, patterns});
  });
}

async function checkScreen(
  screen: TerminalScreen,
  assertions: ScreenAssertion[],
  redact: SafeText,
  signal: AbortSignal,
): Promise<TerminalProof['assertions']> {
  const text = screen.text();
  const safe = redact(plainTerminalText(text));
  const row = screen.cursorRow();
  const col = screen.cursorCol();
  const health = screen.renderHealth();
  // Redact before extracting or clipping spans, so a style boundary cannot reveal parts of a secret.
  const highlights = safe === text ? screen.highlightedLines() : [];
  const patterns = assertions.flatMap(assertion => (assertion.kind === 'matches_regex' ? [assertion.pattern] : []));
  const matches = patterns.length ? await matchScreenRegex(patterns, clipBytes(safe, 20000).text, signal) : [];
  let nextMatch = 0;
  return assertions.map(assertion => {
    let passed: boolean;
    switch (assertion.kind) {
      case 'cursor_row':
        passed = row === assertion.equals;
        break;
      case 'cursor_col':
        passed = col === assertion.equals;
        break;
      case 'text_present':
        passed = text.includes(assertion.text);
        break;
      case 'text_absent':
        passed = !text.includes(assertion.text);
        break;
      case 'highlighted_contains':
        passed = highlights.some(span => span.includes(assertion.text));
        break;
      case 'no_flicker':
        passed = health.redrawBursts <= (assertion.maxRedrawBursts ?? 0);
        break;
      case 'matches_regex':
        passed = matches[nextMatch++] ?? false;
        break;
    }
    return {assertion, passed};
  });
}

function timelineSummary(frames: TerminalFrame[]) {
  if (!frames.length) return '';
  const lines = frames.map(({stepIndex, action, cursorRow, cursorCol, changedLines}) => {
    const diff = changedLines
      .slice(0, 4)
      .map(line => `  ${clipBytes(line, 100).text}`)
      .join('\n');
    return clipBytes(`  ${stepIndex + 1}. ${action} (cursor ${cursorRow},${cursorCol})${diff ? `\n${diff}` : ''}`, 210)
      .text;
  });
  return '\n\nTimeline (untrusted screen diffs, - before, + after):\n' + clipBytes(lines.join('\n'), 3500).text;
}

async function runTerminalProbe(
  runtime: CommandRuntime,
  request: CommandRequest,
  control: TerminalProbeControl,
  signal?: AbortSignal,
) {
  try {
    return await runtime.runTerminalProbe!(request, control, signal);
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof FutrynError && error.code === 'UNSUPPORTED') return;
    throw error;
  }
}

export function verificationTerminalHandler(options: ToolDispatcherOptions): ToolHandler {
  const command = commandHandler(options);
  return {
    descriptor: {
      name: 'verify_terminal',
      capability: 'process.execute',
      description:
        'Check a command in an owned PTY. Run up to 32 steps with input approvals, wait for screen stability, and assert screen text, cursor, focus, or redraw activity.',
      inputSchema: z.toJSONSchema(terminalInput),
      parallel: false,
    },
    available: () =>
      !!options.commands?.runTerminalProbe && options.commands.capabilities?.().tty === true && command.available(),
    unavailable: {status: 'error', code: 'UNSUPPORTED', content: 'A native PTY is unavailable on this host.'},
    prepare(args) {
      const parsed = terminalInput.safeParse(args);
      if (!parsed.success) return invalid('Invalid verify_terminal arguments.');
      const {steps = [], assertions, timeout_ms = 5000, ...input} = parsed.data;
      for (const step of steps) {
        if (
          'mouse' in step &&
          step.mouse.action === 'drag' &&
          (step.mouse.toCol === undefined || step.mouse.toRow === undefined)
        )
          return invalid('Terminal drags require both destination coordinates.');
      }
      const predicates = [...assertions, ...steps.flatMap(step => ('waitFor' in step ? [step.waitFor] : []))];
      const redact = options.redact;
      const safe = (text: string) => redact(text) === text;
      for (const predicate of predicates) {
        if (predicate.kind === 'matches_regex' && (!safe(predicate.pattern) || !isSafeRegexPattern(predicate.pattern)))
          return invalid('Terminal regex must be valid, safe to evaluate, and free of registered secrets.');
      }
      const rawKeys = steps.flatMap(step => ('keys' in step ? [step.keys] : []));
      const writes = steps.map(step => ('keys' in step ? [step.keys] : 'mouse' in step ? mouseWrites(step.mouse) : []));
      const keys = writes.flat();
      const preview = steps.flatMap(step =>
        'keys' in step ? [step.keys] : 'mouse' in step ? [terminalAction(step)] : [],
      );
      if (
        JSON.stringify(rawKeys).length > 900 ||
        JSON.stringify(preview).length > 4096 ||
        !safe(JSON.stringify(preview)) ||
        !safe(rawKeys.join('')) ||
        !safe(keys.join('')) ||
        keys.some(key => key.includes('\0') || !safe(key)) ||
        !safe(JSON.stringify(predicates)) ||
        predicates.some(predicate => 'text' in predicate && !safe(predicate.text))
      )
        return invalid(
          'Terminal input must fit in the approval preview and contain no NUL bytes or registered secrets.',
        );
      const prepared = command.prepare({...input, tty: true, timeout_ms});
      if (!('kind' in prepared) || prepared.kind !== 'command') return prepared;
      const launch = prepared.execute;
      prepared.toolName = 'verify_terminal';
      prepared.probeKeys = keys;
      prepared.probeInputPreview = preview;
      prepared.executionKey = JSON.stringify([prepared.executionKey, 'verify_terminal', steps]);
      prepared.execute = (signal, _onOutput, _onEvent, _callId, verification) =>
        launch(signal, undefined, undefined, undefined, {
          enabled: true,
          run: async request => {
            let rows = 40;
            let cols = 120;
            let bytes = 0;
            let responseAt: number | undefined;
            let rejectedInput = false;
            let finishedSteps = false;
            let observed = false;
            let overflow = false;
            let timedOut = false;
            let rendered = false;
            let checks: TerminalProof['assertions'] = [];
            let failedStep: number | undefined;
            let stoppedAt: number | undefined;
            const screen = new TerminalScreen(cols, rows);
            const timeline: TerminalFrame[] = [];
            const safeScreen = () => redact(plainTerminalText(screen.text()));
            const record = (stepIndex: number, action: string, before: string, after: string, focusText?: string) => {
              const lines = after.split('\n');
              const changes = diffLines(before.split('\n'), lines);
              const changedLines = changes
                .slice(0, 4)
                .flatMap(change => [
                  clipBytes(`${change.row} - ${change.before}`, 240).text,
                  clipBytes(`${change.row} + ${change.after}`, 240).text,
                ]);
              const focusRow = focusText ? lines.findIndex(line => line.includes(focusText)) : -1;
              const excerpt =
                focusRow < 0 ? after.trim() : lines.slice(Math.max(0, focusRow - 1), focusRow + 3).join('\n');
              timeline.push({
                stepIndex,
                action: probeText(redact, action, 100),
                cursorRow: screen.cursorRow(),
                cursorCol: screen.cursorCol(),
                changedLines,
                screenExcerpt: clipBytes(excerpt, 480).text,
              });
              if (timeline.length > 16) timeline.shift();
            };
            const outcome = await runTerminalProbe(
              prepared.runtime,
              request,
              {
                onData(data) {
                  if (stoppedAt !== undefined || !data.byteLength) return;
                  bytes += data.byteLength;
                  if (bytes <= 1024 * 1024) {
                    const now = performance.now();
                    responseAt ??= now;
                    screen.write(data, now);
                    rendered ||= !!screen.text().length || screen.cursorRow() > 1;
                  } else overflow = true;
                },
                async run(terminal, probeSignal) {
                  try {
                    const wait = async (ready: () => boolean | Promise<boolean>, timeoutMs?: number) => {
                      const deadline = timeoutMs === undefined ? Infinity : performance.now() + timeoutMs;
                      while (!overflow && !probeSignal.aborted && performance.now() < deadline) {
                        if (responseAt !== undefined && (await ready())) return true;
                        if (!terminal.alive()) return false;
                        await delay(Math.min(20, deadline - performance.now()), undefined, {signal: probeSignal}).catch(
                          () => undefined,
                        );
                      }
                      timedOut ||= (probeSignal.aborted && !signal?.aborted) || performance.now() >= deadline;
                      return false;
                    };
                    const waitFor = async (wanted: ScreenAssertion[]) => {
                      let snapshot = '';
                      let evaluated: TerminalProof['assertions'] = [];
                      const revision = () => {
                        const {frameCount, redrawBursts} = screen.renderHealth();
                        return `${frameCount}:${redrawBursts}`;
                      };
                      let impossible = false;
                      const passed = await wait(async () => {
                        if (!rendered) return false;
                        const current = revision();
                        if (current !== snapshot) {
                          evaluated = await checkScreen(screen, wanted, redact, probeSignal);
                          snapshot = current;
                          if (current !== revision()) return false;
                        }
                        impossible = evaluated.some(
                          ({assertion, passed}) => assertion.kind === 'no_flicker' && !passed,
                        );
                        return impossible || evaluated.every(check => check.passed);
                      });
                      return {passed: passed && !impossible, evaluated};
                    };

                    for (const [stepIndex, step] of steps.entries()) {
                      if (!terminal.alive() || probeSignal.aborted || overflow) return;
                      const before = safeScreen();
                      let passed = true;
                      if ('waitFor' in step) {
                        ({passed} = await waitFor([step.waitFor]));
                      } else if ('waitStable' in step) {
                        const {quietMs, timeoutMs} = step.waitStable;
                        passed = await wait(() => {
                          const now = performance.now();
                          const health = screen.renderHealth(now);
                          return now - responseAt! >= quietMs && (!health.frameCount || health.quietMs >= quietMs);
                        }, timeoutMs);
                      } else if ('resize' in step) {
                        ({rows, cols} = step.resize);
                        screen.resize(cols, rows, performance.now());
                        responseAt = undefined;
                        terminal.resize(cols, rows);
                      } else {
                        const input = writes[stepIndex]!;
                        for (const [index, value] of input.entries()) {
                          if (index) await delay(30, undefined, {signal: probeSignal}).catch(() => undefined);
                          if (!terminal.alive() || probeSignal.aborted || overflow) {
                            passed = false;
                            break;
                          }
                          if (!verification?.authorizeKeys?.()) {
                            rejectedInput = true;
                            passed = false;
                            break;
                          }
                          responseAt = undefined;
                          terminal.write(value);
                        }
                      }
                      const focusText = 'waitFor' in step && 'text' in step.waitFor ? step.waitFor.text : undefined;
                      record(stepIndex, terminalAction(step), before, safeScreen(), focusText);
                      if (!passed) {
                        failedStep = stepIndex;
                        return;
                      }
                    }
                    finishedSteps = true;
                    const before = safeScreen();
                    const evaluation = await waitFor(assertions);
                    checks = evaluation.evaluated;
                    if (!checks.length) checks = assertions.map(assertion => ({assertion, passed: false}));
                    observed = evaluation.passed;
                    const after = safeScreen();
                    if (before !== after) record(steps.length, 'assertions', before, after);
                  } finally {
                    stoppedAt = performance.now();
                  }
                },
              },
              signal,
            );
            if (!outcome)
              return {
                status: 'error',
                code: 'UNSUPPORTED',
                content: 'Could not allocate a native PTY under the current runtime and sandbox.',
              };
            const rawScreen = screen.text();
            const safeText = safeScreen();
            const screenText = clipBytes(safeText, 20000).text;
            const unavailable =
              rejectedInput ||
              !bytes ||
              overflow ||
              outcome.sandboxFailed ||
              outcome.sandboxDenied ||
              ['spawn-failed', 'unconfirmed', 'cancelled'].includes(outcome.kind);
            const error = rejectedInput
              ? 'Terminal input permission changed.'
              : unavailable
                ? 'The terminal screen could not be fully observed.'
                : failedStep !== undefined
                  ? `Terminal step ${failedStep + 1} (${timeline.at(-1)?.action}) did not complete.`
                  : !observed
                    ? 'The terminal screen did not meet all predicates before the probe ended.'
                    : undefined;
            if (unavailable || !finishedSteps) checks = [];
            const observation = {
              screen: screenText,
              rows,
              cols,
              cursorRow: screen.cursorRow(),
              cursorCol: screen.cursorCol(),
              highlighted: safeText === rawScreen ? screen.highlightedLines() : [],
              renderHealth: screen.renderHealth(stoppedAt ?? performance.now()),
              timeline,
              error,
            };
            const target = {
              command: probeText(redact, input.cmd, 32768),
              cwd: probeText(redact, verificationCwd(prepared.file.relative)),
              ...outcome.verificationIdentity,
              keys: keys.join(''),
              sessionId: options.sessionId?.(),
            };
            return result(
              {
                kind: 'terminal',
                target,
                observation,
                assertions: checks,
                digest: probeDigest([target, observation, checks]),
                excerpt: clipBytes(screenText, 4096).text,
              },
              error
                ? error + timelineSummary(timeline)
                : `Terminal ${cols}×${rows}. ${checks.length} screen assertions passed.`,
              timedOut || outcome.kind === 'timeout'
                ? 'TIMEOUT'
                : unavailable
                  ? 'VERIFY_TERMINAL_UNAVAILABLE'
                  : observed
                    ? undefined
                    : 'VERIFY_ASSERTION_FAILED',
            );
          },
        });
      return prepared;
    },
  };
}
