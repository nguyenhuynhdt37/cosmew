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
  terminalStepSchema,
  type CommandRequest,
  type CommandRuntime,
  type RunningVerificationTask,
  type ScreenAssertion,
  type TerminalProbeControl,
  type VerificationProbe,
} from '@cosmew/contracts';
import {isSensitiveConfigKey} from '@cosmew/security';
import {z} from 'zod';
import type {ToolDispatcherOptions, ToolOutput} from '../context';
import {execInput} from '../exec/command';
import {plainTerminalText} from '../exec/output';
import {TerminalScreen} from '../exec/terminal-screen';
import {clipBytes} from '../limits';
import {assertHttp, canInspectLocalListeners, localProbeURL, observeLocalHttp} from '../runtimes/verification-http';
import {commandHandler} from './command';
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
  steps: z.array(terminalStepSchema).max(16).optional(),
  assertions: z.array(screenAssertionSchema).min(1).max(8),
});

const invalid = (content: string): ToolOutput => ({status: 'error', code: 'INVALID_INPUT', content});
type SafeText = (value: string) => string;
export const probeDigest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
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
  // A later request can fall back to a tail containing an earlier credential echo.
  // Keep masks in memory for the lifetime of the owned task, with a bounded fail-closed log policy.
  const taskMasks = new WeakMap<RunningVerificationTask, Map<string, SafeText> | null>();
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
          const redact = (text: string) => {
            const masks = taskMasks.get(task);
            if (masks === null) return text ? '[REDACTED]' : '';
            for (const mask of masks?.values() ?? []) text = mask(text);
            return options.redact(text);
          };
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

function assertScreen(screen: TerminalScreen, assertion: ScreenAssertion): boolean {
  if (assertion.kind === 'cursor_row') return screen.cursorRow() === assertion.equals;
  const present = screen.text().includes(assertion.text);
  return assertion.kind === 'text_present' ? present : !present;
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
        'Check a command in an owned PTY with command and input approvals. Run steps, assert screen text or 1-based cursor rows, then close the PTY.',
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
      const keys = steps.flatMap(step => ('keys' in step ? [step.keys] : []));
      if (
        JSON.stringify(keys).length > 900 ||
        options.redact(keys.join('')) !== keys.join('') ||
        steps.some(step => 'keys' in step && (step.keys.includes('\0') || options.redact(step.keys) !== step.keys)) ||
        options.redact(JSON.stringify(assertions)) !== JSON.stringify(assertions)
      )
        return invalid(
          'Terminal input must fit in the approval preview and contain no NUL bytes or registered secrets.',
        );
      const prepared = command.prepare({...input, tty: true, timeout_ms});
      if (!('kind' in prepared) || prepared.kind !== 'command') return prepared;
      const launch = prepared.execute;
      prepared.toolName = 'verify_terminal';
      prepared.probeKeys = keys;
      prepared.executionKey = JSON.stringify([prepared.executionKey, 'verify_terminal', steps]);
      prepared.execute = (signal, _onOutput, _onEvent, _callId, verification) =>
        launch(signal, undefined, undefined, undefined, {
          enabled: true,
          run: async request => {
            let rows = 40,
              cols = 120,
              bytes = 0,
              afterInput = 0;
            let rejectedInput = false;
            let assertionsArmed = false;
            let observed = false;
            let overflow = false;
            let timedOut = false;
            let rendered = false;
            const screen = new TerminalScreen(cols, rows);
            const outcome = await runTerminalProbe(
              prepared.runtime,
              request,
              {
                onData(data) {
                  bytes += data.byteLength;
                  if (bytes <= 1024 * 1024) {
                    screen.write(data);
                    rendered ||= !!screen.text().length || screen.cursorRow() > 1;
                  } else overflow = true;
                },
                async run(terminal, probeSignal) {
                  const wait = async (predicates: ScreenAssertion[]) => {
                    while (!overflow && !probeSignal.aborted) {
                      if (
                        bytes > afterInput &&
                        rendered &&
                        predicates.every(assertion => assertScreen(screen, assertion))
                      )
                        return true;
                      if (!terminal.alive()) return false;
                      await delay(20, undefined, {signal: probeSignal}).catch(() => undefined);
                    }
                    timedOut ||= probeSignal.aborted && !signal?.aborted;
                    return false;
                  };
                  for (const step of steps) {
                    if (!terminal.alive() || probeSignal.aborted || overflow) return;
                    if ('waitFor' in step) {
                      if (!(await wait([step.waitFor]))) return;
                    } else if ('resize' in step) {
                      ({rows, cols} = step.resize);
                      screen.resize(cols, rows);
                      afterInput = bytes;
                      terminal.resize(cols, rows);
                    } else {
                      if (!verification?.authorizeKeys?.()) {
                        rejectedInput = true;
                        return;
                      }
                      afterInput = bytes;
                      terminal.write(step.keys);
                    }
                  }
                  assertionsArmed = true;
                  observed = await wait(assertions);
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
            const screenText = probeText(options.redact, screen.text(), 20000);
            const unavailable =
              rejectedInput ||
              !assertionsArmed ||
              !bytes ||
              overflow ||
              outcome.sandboxFailed ||
              outcome.sandboxDenied ||
              ['spawn-failed', 'unconfirmed', 'cancelled'].includes(outcome.kind);
            const checks = unavailable
              ? []
              : assertions.map(assertion => ({
                  assertion,
                  passed: rendered && bytes > afterInput && assertScreen(screen, assertion),
                }));
            const error = unavailable
              ? rejectedInput
                ? 'Terminal input permission changed.'
                : 'The terminal screen could not be fully observed.'
              : observed
                ? undefined
                : 'The terminal screen did not meet all predicates before the probe ended.';
            const observation = {screen: screenText, rows, cols, cursorRow: screen.cursorRow(), error};
            const target = {
              command: probeText(options.redact, input.cmd, 32768),
              cwd: probeText(options.redact, verificationCwd(prepared.file.relative)),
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
              error ?? `Terminal ${cols}×${rows}. ${checks.length} screen assertions passed.`,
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
