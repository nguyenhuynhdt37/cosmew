/** F12: commands approved to run without the sandbox use the user's real environment; sandboxed ones keep scratch. */
import {test, expect, afterEach} from 'bun:test';
import {existsSync, mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import {join} from 'node:path';
import {NativeCommandRuntime} from '@cosmew/tools';

const nativeTest = test.skipIf(process.platform !== 'darwin' || !existsSync('/usr/bin/sandbox-exec'));
const clean: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of clean.splice(0).reverse()) await fn();
});

function runtime() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'fyn-hostenv-')));
  const rt = new NativeCommandRuntime({workspaceRoot: root});
  clean.push(
    () => rmSync(root, {recursive: true, force: true}),
    () => rt.shutdown(),
  );
  return rt;
}
const run = (rt: NativeCommandRuntime, command: string, unsandboxed: boolean, mode = 'workspace-write' as const) =>
  rt.run({
    command,
    cwd: '.',
    timeoutMs: 15_000,
    maxOutputBytes: 10_000,
    sandbox: {mode, network: false, ...(unsandboxed ? {unsandboxed: true} : {})},
  });

nativeTest('an unsandboxed command sees the real HOME and environment, a sandboxed one the scratch HOME', async () => {
  const rt = runtime();
  const excludedVars: Record<string, string> = {
    FYN_TEST_SECRET_TOKEN: 'must-not-pass-token',
    FUTRYN_TEST_STATE: 'must-not-pass-state',
    PGPASSWORD: 'must-not-pass-pg',
    MYSQL_PWD: 'must-not-pass-mysql',
    DATABASE_URL: 'postgres://u:must-not-pass-db@host/db',
    REDIS_PASSWORD: 'must-not-pass-redis-pw',
    REDIS_URL: 'redis://:must-not-pass-redis@host:6379',
    MONGO_URI: 'mongodb://u:must-not-pass-mongo@host',
    MONGODB_URI: 'mongodb+srv://u:must-not-pass-mongodb@host',
    SENTRY_DSN: 'https://must-not-pass-dsn@sentry.invalid/1',
    CUSTOM_CREDENTIAL: 'must-not-pass-cred',
    SERVICE_AUTH: 'must-not-pass-auth',
    SESSION_COOKIE: 'must-not-pass-cookie',
    GITHUB_PAT: 'must-not-pass-pat',
    NPM_CONFIG__AUTH: 'must-not-pass-npmauth',
    NPM_CONFIG__AUTHTOKEN: 'must-not-pass-npmauthtoken',
    NODE_OPTIONS: '--require=must-not-pass-nodeopts',
    BUN_OPTIONS: 'must-not-pass-bunopts',
    LD_PRELOAD: 'must-not-pass-ldpreload',
    LD_LIBRARY_PATH: 'must-not-pass-ldlib',
    DYLD_INSERT_LIBRARIES: 'must-not-pass-dyldinsert',
    DYLD_LIBRARY_PATH: 'must-not-pass-dyldlib',
    DYLD_FRAMEWORK_PATH: 'must-not-pass-dyldfw',
  };
  process.env.FYN_TEST_HOST_VISIBLE = 'visible';
  for (const [k, v] of Object.entries(excludedVars)) process.env[k] = v;
  clean.push(() => {
    delete process.env.FYN_TEST_HOST_VISIBLE;
    for (const k of Object.keys(excludedVars)) delete process.env[k];
  });
  const real = (process.env.HOME ?? homedir()).replace(/\/$/, '');

  const escalated = await run(
    rt,
    'echo "H=$HOME"; echo "X=$XDG_CACHE_HOME"; echo "V=$FYN_TEST_HOST_VISIBLE"; env',
    true,
  );
  expect(escalated.output).toContain(`H=${real}\n`);
  // The host's own value (the test preload isolates XDG_CACHE_HOME), never a sandbox scratch override.
  expect(escalated.output).toContain(`X=${process.env.XDG_CACHE_HOME ?? ''}\n`);
  expect(escalated.output).toContain('V=visible');
  expect(escalated.output).not.toContain('must-not-pass');
  for (const k of Object.keys(excludedVars)) {
    expect(escalated.output).not.toContain(`${k}=`);
  }
  expect(escalated.output).not.toContain('COSMEW_SANDBOX');
  expect(escalated.output).not.toContain('fyn-exec-');

  const fullAccess = await run(rt, 'echo "H=$HOME"', true, 'danger-full-access' as never);
  expect(fullAccess.output).toContain(`H=${real}\n`);

  const sandboxed = await run(rt, 'echo "H=$HOME"; echo "S=$COSMEW_SANDBOX"', false);
  expect(sandboxed.output).not.toContain(`H=${real}\n`);
  expect(sandboxed.output).toContain('fyn-exec-');
  expect(sandboxed.output).toContain('S=1');
});
