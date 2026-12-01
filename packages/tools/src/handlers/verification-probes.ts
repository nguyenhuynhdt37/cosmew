import {createHash} from 'node:crypto';
import {win32} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {
  FutrynError,
  httpAssertionSchema,
  httpMethodSchema,
  screenAssertionSchema,
  terminalStepSchema,
  type CommandRequest,
  type CommandRuntime,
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
const httpInput = z.strictObject({
  task_id: z.string().uuid(),
  url: z.string().min(1).max(2048),
  method: httpMethodSchema.optional(),
  body: z.string().max(4096).optional(),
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
  return {
    status: code ? 'error' : 'ok',
    ...(code ? {code} : {}),
    content: probe.excerpt ? `${summary}\n\nObserved output (untrusted data):\n${probe.excerpt}` : summary,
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

export function verificationHttpHandler(options: ToolDispatcherOptions): ToolHandler {
  return {
    descriptor: {
      name: 'verify_http',
      capability: 'network.fetch',
      description:
        'Observe an HTTP endpoint on a loopback port owned by a running background task from this session. Use the session ID returned by exec_command after yielding. Supports status, header, body text and JSON Pointer assertions. POST sends a JSON body once.',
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
      if (!url || (input.body !== undefined && method !== 'POST')) {
        return invalid('Use an HTTP URL at 127.0.0.1, localhost or [::1]. Only POST accepts a body.');
      }
      if (input.body !== undefined && !safeJsonBody(input.body, options.redact))
        return invalid('POST bodies must be valid JSON with no credential fields or registered secrets.');
      if (
        options.redact(url.href) !== url.href ||
        [...url.searchParams].some(([key, value]) => isSensitiveConfigKey(key) || options.redact(value) !== value) ||
        (input.body !== undefined && options.redact(input.body) !== input.body) ||
        options.redact(JSON.stringify(input.assertions)) !== JSON.stringify(input.assertions)
      )
        return invalid('Credentials and registered secrets are refused in verification requests.');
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
            observation: {error: 'No live task from this session owns the endpoint.'},
            assertions: [],
          },
          'Start the server as a background task in this session and use its task ID.',
          'VERIFY_TASK_NOT_OWNED',
        );
      if (!task) return unavailable();
      return {
        kind: 'verification-http',
        mutates: method === 'POST',
        url: url.href,
        grantKey: `${url.origin} ${method} ${probeDigest([target, input.body])}`,
        review: `${method} ${url.href}${input.body === undefined ? '' : '\nJSON body: ' + input.body}`,
        execute: async (signal, _onOutput, _onEvent, _callId, verification) => {
          const deadline = AbortSignal.timeout(input.timeout_ms ?? (process.platform === 'win32' ? 15000 : 5000));
          const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
          try {
            const {response, processId} = await observeLocalHttp(
              url,
              method,
              input.body,
              getTask,
              () => verification?.authorizeNetwork?.() === true,
              combined,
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
            const body = probeText(options.redact, response.body, 65536);
            const probe: VerificationProbe = {
              kind: 'http',
              target: {...target, processId},
              observation: {status: response.status, marker, truncated: response.truncated},
              assertions,
              digest: probeDigest([target, processId, response.status, marker, body, assertions, response.truncated]),
              excerpt: clipBytes(body, 4096).text,
            };
            return result(
              probe,
              `HTTP ${method} ${url.pathname} → ${response.status}. ${assertions.filter(a => a.passed).length}/${assertions.length} assertions passed.`,
              marker === 'mismatch'
                ? 'VERIFY_TARGET_CHANGED'
                : assertions.every(a => a.passed)
                  ? undefined
                  : 'VERIFY_ASSERTION_FAILED',
            );
          } catch {
            signal?.throwIfAborted();
            const error = deadline.aborted
              ? 'Timed out waiting for a response from a listener owned by this task.'
              : 'Could not observe the endpoint owned by this task.';
            return result(
              {
                kind: 'http',
                target,
                observation: {error},
                assertions: [],
                digest: probeDigest([target, error]),
                excerpt: '',
              },
              error,
              deadline.aborted ? 'TIMEOUT' : 'VERIFY_HTTP_UNAVAILABLE',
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
        'Launch a command in an owned PTY using normal command and input permissions. Script waitFor, keys and resize steps, then wait for text_present, text_absent or a 1-based cursor_row. Returns a bounded text cell snapshot and closes the PTY.',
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
