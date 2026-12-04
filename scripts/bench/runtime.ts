import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {eventCollector} from './events';
import type {Agent, Prices, buildLaunch} from './launch';

export const sampleIntervalMs = 200;
const maxEventChars = 4 * 1024 * 1024;
const shutdownGraceMs = 750;

function cpuMilliseconds(time: string) {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/.exec(time);
  if (!match) return null;
  const [, days, hours, minutes, seconds] = match;
  return Math.round(
    ((Number(days ?? 0) * 24 + Number(hours ?? 0)) * 3600 + Number(minutes) * 60 + Number(seconds)) * 1000,
  );
}

export function processTreeSnapshot(table: string, rootPid: number) {
  const members = new Set([rootPid]);
  const processes = table.split('\n').flatMap(line => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s*$/.exec(line);
    if (!match) return [];
    const [, pid, parent, group, rss, time] = match;
    return [
      {
        pid: Number(pid),
        parent: Number(parent),
        group: Number(group),
        rssKiB: Number(rss),
        cpuMs: cpuMilliseconds(time!),
      },
    ];
  });
  for (const process of processes) if (process.group === rootPid) members.add(process.pid);
  let expanded: boolean;
  do {
    expanded = false;
    for (const process of processes) {
      if (members.has(process.parent) && !members.has(process.pid)) {
        members.add(process.pid);
        expanded = true;
      }
    }
  } while (expanded);
  return processes.filter(process => members.has(process.pid));
}

function processMonitor(pid: number | undefined) {
  let peakRssKiB: number | null = null;
  const cpu = new Map<number, number>();
  let samples = 0;
  let fullyTimedSamples = 0;
  let psAvailable = Boolean(pid);
  const controller = new AbortController();
  const pending = (async () => {
    while (pid && psAvailable && !controller.signal.aborted) {
      const started = performance.now();
      try {
        const ps = Bun.spawn(['ps', '-ax', '-o', 'pid=,ppid=,pgid=,rss=,time='], {
          env: {...process.env, LC_ALL: 'C'},
          stdout: 'pipe',
          stderr: 'ignore',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(1000)]),
        });
        const [table, exit] = await Promise.all([new Response(ps.stdout).text(), ps.exited]);
        if (controller.signal.aborted) break;
        if (exit !== 0) {
          psAvailable = false;
          break;
        }
        const snapshot = processTreeSnapshot(table, pid);
        if (snapshot.length) {
          samples++;
          peakRssKiB = Math.max(
            peakRssKiB ?? 0,
            snapshot.reduce((sum, entry) => sum + entry.rssKiB, 0),
          );
          if (snapshot.every(entry => entry.cpuMs !== null)) fullyTimedSamples++;
          for (const {pid, cpuMs} of snapshot) {
            if (cpuMs !== null) cpu.set(pid, Math.max(cpu.get(pid) ?? 0, cpuMs));
          }
        }
      } catch {
        if (!controller.signal.aborted) psAvailable = false;
      }
      await delay(Math.max(0, sampleIntervalMs - (performance.now() - started)), undefined, {
        signal: controller.signal,
      }).catch(() => undefined);
    }
  })();
  return async () => {
    controller.abort();
    await pending;
    return {
      peakRssKiB,
      cpuMs:
        samples > 0 && samples === fullyTimedSamples ? [...cpu.values()].reduce((sum, time) => sum + time, 0) : null,
      processSamples: samples,
      psAvailable,
    };
  };
}

/** Collect JSONL incrementally. Never persist provider text, tool arguments or stderr. */
export async function runAgent(
  agent: Agent,
  launch: Pick<ReturnType<typeof buildLaunch>, 'argv' | 'cwd' | 'env' | 'unsetEnv'>,
  timeoutMs: number,
  prices: Prices,
  signal?: AbortSignal,
) {
  const collector = eventCollector(agent);
  const env = {...process.env, ...launch.env};
  for (const key of launch.unsetEnv) delete env[key];
  const started = performance.now();
  const child = spawn(launch.argv[0]!, launch.argv.slice(1), {
    cwd: launch.cwd,
    env,
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const errors: string[] = [];
  let timedOut = false;
  let cancelled = false;
  let parseErrors = 0;
  let stderrBytes = 0;
  let pending = '';
  let dropping = false;
  let escalate: ReturnType<typeof setTimeout> | undefined;
  let forceClose: ReturnType<typeof setTimeout> | undefined;
  const stopMonitor = processMonitor(child.pid);

  function killGroup(signal: NodeJS.Signals) {
    try {
      if (child.pid && process.platform !== 'win32') process.kill(-child.pid, signal);
      else if (!child.killed) child.kill(signal);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH' && !errors.includes('process-group-signal-failed'))
        errors.push('process-group-signal-failed');
    }
  }

  function decode(line: string) {
    if (!line.trim()) return;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      parseErrors++;
      return;
    }
    collector.accept(value, Math.round(performance.now() - started));
  }

  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    for (let start = 0; start < chunk.length;) {
      const end = chunk.indexOf('\n', start);
      const part = chunk.slice(start, end < 0 ? undefined : end);
      if (!dropping && pending.length + part.length > maxEventChars) {
        parseErrors++;
        dropping = true;
        pending = '';
      }
      if (!dropping) pending += part;
      if (end < 0) break;
      if (!dropping) decode(pending);
      dropping = false;
      pending = '';
      start = end + 1;
    }
  });
  child.stderr.on('data', (chunk: Buffer) => {
    stderrBytes += chunk.length;
  });
  child.stdout.on('error', () => errors.push('stdout-error'));
  child.stderr.on('error', () => errors.push('stderr-error'));

  function stop() {
    if (escalate) return;
    // Give the CLI a chance to cancel tools that it runs in their own process groups.
    killGroup('SIGTERM');
    escalate = setTimeout(() => {
      killGroup('SIGKILL');
      // A detached descendant can hold a pipe open after the agent has stopped.
      forceClose = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        errors.push('descendant-pipe-still-open');
      }, 250);
    }, shutdownGraceMs);
  }
  function cancel() {
    cancelled = true;
    stop();
  }
  signal?.addEventListener('abort', cancel, {once: true});
  if (signal?.aborted) cancel();
  const timeout = setTimeout(() => {
    timedOut = true;
    stop();
  }, timeoutMs);
  const exit = await new Promise<{exitCode: number | null; signal: string | null}>(resolve => {
    child.on('error', error => {
      const code = (error as NodeJS.ErrnoException).code;
      errors.push(code === 'ENOENT' ? 'executable-not-found' : code === 'EACCES' ? 'executable-denied' : 'spawn-error');
    });
    child.on('exit', () => {
      if (process.platform !== 'win32') killGroup('SIGKILL');
    });
    child.on('close', (exitCode, signal) => resolve({exitCode, signal}));
  });
  clearTimeout(timeout);
  clearTimeout(escalate);
  clearTimeout(forceClose);
  signal?.removeEventListener('abort', cancel);
  const wallMs = Math.round(performance.now() - started);
  if (!dropping && !timedOut) decode(pending);
  const {providerError, ...metrics} = collector.finish(
    prices,
    timedOut || cancelled || parseErrors ? null : exit.exitCode,
  );
  if (exit.exitCode !== null && exit.exitCode !== 0 && !errors.length) errors.push('agent-nonzero-exit');
  if (metrics.errorEvents) errors.push('agent-error-event');
  if (providerError) errors.push(providerError);
  if (parseErrors) errors.push('invalid-or-oversize-jsonl');
  if (exit.signal && !timedOut && !cancelled) errors.push('agent-signalled');
  if (timedOut) errors.push('wall-timeout');
  if (cancelled) errors.push('cancelled');
  return {...metrics, ...exit, wallMs, timedOut, cancelled, errors, parseErrors, stderrBytes, ...(await stopMonitor())};
}
