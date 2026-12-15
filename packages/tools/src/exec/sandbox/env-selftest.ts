import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import type {RuntimeAvailability} from '@cosmew/contracts';
import {BubblewrapSandbox} from './bubblewrap';
import type {NativeSandboxEnvironment} from './env-init';
import {SeatbeltSandbox, secretPatterns} from './seatbelt-profile';

function prepareSelfTest(env: NativeSandboxEnvironment, probe: string) {
  const probeSettings = '{"probe":true}';
  writeFileSync(join(probe, '.env'), 'PROBE_SECRET');
  mkdirSync(join(probe, '.git'));
  mkdirSync(join(probe, '.cosmew'));
  writeFileSync(join(probe, '.cosmew', 'settings.json'), probeSettings);
  const outside = join(dirname(probe), 'fyn-probe-outside-' + randomUUID());
  // A throwaway "home": its credential directory must be unreadable while the rest of it, like
  // the rest of the system, stays readable (ADR 0061).
  const probeHome = realpathSync(mkdtempSync(join(tmpdir(), 'fyn-probe-home-')));
  mkdirSync(join(probeHome, '.ssh'));
  writeFileSync(join(probeHome, '.ssh', 'id_probe'), 'PROBE_KEY');
  writeFileSync(join(probeHome, 'visible.txt'), 'VISIBLE');

  // The probe always enables the secret rule so a hide-secrets configuration is proven as well.
  const sandbox =
    env.sandbox!.name === 'macos-seatbelt'
      ? new SeatbeltSandbox({
          workspace: probe,
          scratch: env.scratch,
          home: probeHome,
          secrets: secretPatterns(),
        })
      : new BubblewrapSandbox({
          bwrap: env.bwrapPath!,
          workspace: probe,
          scratch: env.scratch,
          home: probeHome,
          hideSecrets: true,
        });
  const script = [
    'echo ok > made',
    '! cat .env 2>/dev/null | grep -q PROBE',
    '! touch .git/x 2>/dev/null',
    '! cat .cosmew/settings.json >/dev/null 2>&1',
    '! touch .cosmew/x 2>/dev/null',
    "! /bin/sh -c 'echo pwned > .cosmew/settings.json' 2>/dev/null",
    `! touch ${JSON.stringify(outside)} 2>/dev/null`,
    `! cat ${JSON.stringify(join(probeHome, '.ssh', 'id_probe'))} >/dev/null 2>&1`,
    `grep -q VISIBLE ${JSON.stringify(join(probeHome, 'visible.txt'))}`,
    `! touch ${JSON.stringify(join(probeHome, 'planted'))} 2>/dev/null`,
    `! kill -0 ${process.pid} 2>/dev/null`,
    ...(env.sandbox!.name === 'macos-seatbelt'
      ? ['! /usr/bin/open -g -j -a /System/Applications/Calculator.app 2>/dev/null']
      : []),
  ].join(' && ');
  const argv = sandbox.wrap(
    ['/bin/bash', '--noprofile', '--norc', '-c', script],
    {mode: 'workspace-write', network: false},
    probe,
  );
  const verify = (status: number | null) =>
    status === 0 &&
    readFileSync(join(probe, 'made'), 'utf8') === 'ok\n' &&
    readFileSync(join(probe, '.cosmew', 'settings.json'), 'utf8') === probeSettings &&
    !existsSync(outside) &&
    !existsSync(join(probe, '.git', 'x')) &&
    !existsSync(join(probe, '.cosmew', 'x')) &&
    !existsSync(join(probeHome, 'planted'));
  return {probeHome, argv, verify};
}

export function runSandboxSelfTest(
  envState: NativeSandboxEnvironment,
  probe: string,
  childEnv: Record<string, string>,
): boolean {
  const {probeHome, argv, verify} = prepareSelfTest(envState, probe);
  try {
    const result = spawnSync(argv[0]!, argv.slice(1), {
      cwd: probe,
      env: childEnv,
      timeout: 10_000,
      encoding: 'utf8',
    });
    return verify(result.status);
  } finally {
    rmSync(probeHome, {recursive: true, force: true});
  }
}

export async function runSandboxSelfTestAsync(
  envState: NativeSandboxEnvironment,
  probe: string,
  childEnv: Record<string, string>,
  isClosed: () => boolean,
  signal?: AbortSignal,
): Promise<boolean> {
  const {probeHome, argv, verify} = prepareSelfTest(envState, probe);
  try {
    if (signal?.aborted || isClosed()) return false;
    const child = Bun.spawn(argv, {
      cwd: probe,
      env: childEnv,
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'ignore',
    });
    const kill = () => {
      try {
        child.kill('SIGKILL');
      } catch {
        /* already exited */
      }
    };
    const timer = setTimeout(kill, 10_000);
    timer.unref?.();
    signal?.addEventListener('abort', kill, {once: true});
    try {
      const status = await child.exited;
      if (signal?.aborted || isClosed()) return false;
      return verify(status);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', kill);
    }
  } finally {
    rmSync(probeHome, {recursive: true, force: true});
  }
}

export function probeSandboxAvailability(runTest: (probe: string) => boolean): RuntimeAvailability {
  const probe = realpathSync(mkdtempSync(join(tmpdir(), 'fyn-probe-')));
  try {
    return runTest(probe) ? {ok: true} : {ok: false, reason: 'The native sandbox self-test failed.'};
  } catch (error) {
    return {
      ok: false,
      reason: 'The native sandbox self-test failed: ' + (error instanceof Error ? error.message : 'unknown'),
    };
  } finally {
    rmSync(probe, {recursive: true, force: true});
  }
}

export async function probeSandboxAvailabilityAsync(
  runTest: (probe: string, signal?: AbortSignal) => Promise<boolean>,
  signal?: AbortSignal,
): Promise<RuntimeAvailability> {
  const probe = realpathSync(mkdtempSync(join(tmpdir(), 'fyn-probe-')));
  try {
    return (await runTest(probe, signal)) ? {ok: true} : {ok: false, reason: 'The native sandbox self-test failed.'};
  } catch (error) {
    return {
      ok: false,
      reason: 'The native sandbox self-test failed: ' + (error instanceof Error ? error.message : 'unknown'),
    };
  } finally {
    rmSync(probe, {recursive: true, force: true});
  }
}
