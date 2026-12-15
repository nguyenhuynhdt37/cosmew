import {afterEach, expect, test} from 'bun:test';
import {mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {CommandRequest, ConfiguredHook, HookInput} from '@cosmew/contracts';
import {COSMEW_INJECTED_NODE_ENV, NativeCommandRuntime} from '@cosmew/tools';
import {sanitizeHookEnv} from '../../packages/tools/src/hooks/env-and-payload';

const cleanup: (() => void)[] = [];
const saved = {nodeEnv: process.env.NODE_ENV, marker: process.env[COSMEW_INJECTED_NODE_ENV]};
afterEach(() => {
  for (const fn of cleanup.splice(0).reverse()) fn();
  restore('NODE_ENV', saved.nodeEnv);
  restore(COSMEW_INJECTED_NODE_ENV, saved.marker);
});
function restore(key: string, value: string | undefined): void {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

async function runUnsandboxed(command: string): Promise<string> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cosmew-nodeenv-')));
  const runtime = new NativeCommandRuntime({workspaceRoot: root});
  cleanup.push(
    () => void runtime.shutdown(),
    () => rmSync(root, {recursive: true, force: true}),
  );
  const request: CommandRequest = {
    command,
    cwd: root,
    timeoutMs: 20_000,
    maxOutputBytes: 10_000,
    sandbox: {mode: 'danger-full-access', network: true, unsandboxed: true},
  };
  const outcome = await runtime.run(request);
  expect(outcome.exitCode).toBe(0);
  return outcome.output;
}

const probe = 'printf "NE=[%s] M=[%s]" "${NODE_ENV-unset}" "${COSMEW_INJECTED_NODE_ENV-unset}"';

test('unsandboxed commands do not see the NODE_ENV Cosmew injected for itself', async () => {
  process.env.NODE_ENV = 'production';
  process.env[COSMEW_INJECTED_NODE_ENV] = 'production';
  expect(await runUnsandboxed(probe)).toContain('NE=[unset] M=[unset]');
});

test('unsandboxed commands keep a NODE_ENV the user set, even production, and one changed after injection', async () => {
  process.env.NODE_ENV = 'production';
  delete process.env[COSMEW_INJECTED_NODE_ENV];
  expect(await runUnsandboxed(probe)).toContain('NE=[production]');
  process.env.NODE_ENV = 'development';
  process.env[COSMEW_INJECTED_NODE_ENV] = 'production';
  expect(await runUnsandboxed(probe)).toContain('NE=[development]');
});

test('hook environment drops an injected NODE_ENV and keeps a user-set one', () => {
  const input = {event: 'PreToolUse'} as unknown as HookInput;
  const hook = {scope: 'user'} as unknown as ConfiguredHook;
  const sanitize = (env: NodeJS.ProcessEnv) => sanitizeHookEnv('/ws', input, hook, undefined, env);
  expect(
    sanitize({PATH: '/bin', NODE_ENV: 'production', [COSMEW_INJECTED_NODE_ENV]: 'production'}).NODE_ENV,
  ).toBeUndefined();
  expect(sanitize({PATH: '/bin', NODE_ENV: 'production'}).NODE_ENV).toBe('production');
  expect(sanitize({PATH: '/bin', NODE_ENV: 'test', [COSMEW_INJECTED_NODE_ENV]: 'production'}).NODE_ENV).toBe('test');
  expect(sanitize({PATH: '/bin', NODE_ENV: 'production', [COSMEW_INJECTED_NODE_ENV]: 'production'})).not.toHaveProperty(
    COSMEW_INJECTED_NODE_ENV,
  );
});
