import {expect, test} from 'bun:test';
import {execFileSync} from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {NativeCommandRuntime} from '@cosmew/tools';
import {createWorkspaceFingerprint} from '@cosmew/workspace';
import {makeHarness} from '../fixtures/context-integrity';

const oracle = 'tests/cart.test.ts';
const source = 'src/x.ts';
const command = 'bun test ' + oracle;
const request = 'Run `' + command + '` and verify.';
const pass = 'import {test, expect} from "bun:test"; test("cart", () => expect(1).toBe(1));\n';
const done = {text: 'Done.'};
const run = (id: string, cmd = command, options = {}) => ({id, name: 'exec_command', input: {cmd, ...options}});
const write = (path: string, text: string) =>
  'import {writeFileSync} from "node:fs";\n' + `writeFileSync(${JSON.stringify(path)}, ${JSON.stringify(text)});\n`;
type Harness = ReturnType<typeof makeHarness>;
type Options = Parameters<typeof makeHarness>[1];

function git(workspace: string, ...args: string[]) {
  return execFileSync('git', args, {cwd: workspace, env: {...process.env, GIT_CONFIG_NOSYSTEM: '1'}, encoding: 'utf8'});
}

async function fixture(
  use: (h: Harness, runtime: NativeCommandRuntime) => Promise<void>,
  opts: {git?: boolean; check?: string; options?: Options} = {},
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cosmew-r01-shell-')));
  let runtime: NativeCommandRuntime | undefined;
  const h = makeHarness(root, {
    tools: ['exec_command', 'write_stdin', 'write', 'read', 'edit'],
    commandRuntime: workspace => (runtime = new NativeCommandRuntime({workspaceRoot: workspace})),
    workspaceFingerprint: createWorkspaceFingerprint,
    verification: {mode: 'strict', maxCorrectionRounds: 0},
    ...opts.options,
  });
  try {
    for (const dir of ['src', 'tests', 'scripts']) mkdirSync(join(h.workspace, dir));
    writeFileSync(join(h.workspace, source), 'export const x = 1;\n');
    writeFileSync(join(h.workspace, oracle), opts.check ?? pass);
    writeFileSync(join(h.workspace, 'scripts/source.ts'), write(source, 'export const x = 2;\n'));
    writeFileSync(join(h.workspace, 'scripts/oracle.ts'), write(oracle, pass.replace('cart', 'fake')));
    if (opts.git !== false) {
      git(h.workspace, 'init', '-q');
      git(h.workspace, 'add', '.');
      git(
        h.workspace,
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        'commit',
        '-qm',
        'fixture',
      );
    }
    await use(h, runtime!);
  } finally {
    h.close();
    await runtime?.shutdown();
    rmSync(root, {recursive: true, force: true});
  }
}

function expectStale(h: Harness) {
  expect(h.verification()).toMatchObject({status: 'unknown', evidence: [{stale: true, command}]});
}

test('shell write after a passing check invalidates freshness and survives journal replay', async () => {
  await fixture(async h => {
    const result = await h.send(request, [run('check'), run('write', 'bun scripts/source.ts'), done]);
    expect(result.tools[0]?.exitCode).toBe(0);
    expect(h.recordedResult('write')).toMatchObject({
      exitCode: 0,
      verification: {
        unscopedChange: true,
        changedPaths: [source],
        workspace: {coverage: 'complete'},
        probe: {kind: 'command', observation: {changedPaths: [source]}},
      },
    });
    expectStale(h);
    expect(h.verification()?.criteria[0]?.oracles).toMatchObject([{path: oracle, status: 'pinned'}]);
    await h.compact('model');
    h.reopen();
    await h.send('Continue with the same task.', [done]);
    expectStale(h);
  });
});

test.each([true, false])('shell overwrites a pinned oracle with Git present = %s', async withGit => {
  await fixture(
    async h => {
      const {tools} = await h.send(request, [run('check'), run('write', 'bun scripts/oracle.ts'), done]);
      expect(tools[1]?.verification).toMatchObject({unscopedChange: true, changedPaths: [oracle]});
      expect(h.verification()).toMatchObject({
        status: 'unknown',
        workspaceCoverage: withGit ? 'complete' : 'partial',
        criteria: [{oracles: [{path: oracle, status: 'modified'}]}],
      });
    },
    {git: withGit},
  );
});

test('a check that rewrites a tracked file invalidates its own evidence', async () => {
  await fixture(
    async h => {
      await h.send(request, [run('check'), done]);
      expect(h.recordedResult('check')).toMatchObject({
        exitCode: 0,
        verification: {unscopedChange: true, changedPaths: [source]},
      });
      expectStale(h);
    },
    {check: write(source, 'export const x = 2;\n') + pass},
  );
});

test('read-only shell commands preserve a passing check', async () => {
  await fixture(async h => {
    const {tools} = await h.send(request, [
      run('check'),
      run('ls', 'git ls-files src'),
      run('show', 'git show HEAD:src/x.ts'),
      run('status', 'git --no-optional-locks status'),
      done,
    ]);
    expect(tools.map(tool => tool.exitCode)).toEqual([0, 0, 0, 0]);
    expect(tools.every(tool => tool.verification?.unscopedChange === undefined)).toBe(true);
    expect(h.verification()).toMatchObject({status: 'pass', workspaceCoverage: 'complete', evidence: [{stale: false}]});
  });
});

test('a known file edit retains its authorization under workspace fingerprinting', async () => {
  await fixture(async h => {
    await h.send('Update `' + oracle + '` and run `' + command + '`.', [
      {id: 'read', name: 'read', input: {path: oracle}},
      {id: 'edit', name: 'edit', input: {path: oracle, old_string: '"cart"', new_string: '"updated cart"'}},
      run('check'),
      done,
    ]);
    expect(h.verification()).toMatchObject({
      status: 'pass',
      criteria: [{oracles: [{path: oracle, status: 'authorized_edit'}]}],
    });
  });
});

test('the verdict checkpoint journals a write after a completed check with no later shell call', async () => {
  let mutate!: () => void;
  await fixture(
    async h => {
      mutate = () => writeFileSync(join(h.workspace, source), 'export const x = 3;\n');
      await h.send(request, [run('check'), done]);
      expect(h.recordedResult('check')?.verification?.unscopedChange).toBeUndefined();
      expect(h.recovery().turns[0]?.events.map(e => e.data)).toContainEqual({
        type: 'verification.workspace',
        observation: {
          workspace: expect.objectContaining({coverage: 'complete', gitDigest: expect.any(String)}),
          unscopedChange: true,
          changedPaths: [source],
        },
      });
      expectStale(h);
    },
    {
      options: {
        onEvent: event => {
          if (event.type === 'toolResult' && event.result.callId === 'check') mutate();
        },
      },
    },
  );
});

test('Off never invokes the injected Git fingerprint and preserves the provider bytes', async () => {
  let captures = 0;
  const options: Options = {
    verification: {mode: 'off'},
    commandRuntime: undefined,
    commandOutput: '1 pass\n0 fail',
    workspaceFingerprint: root => ({
      async capture(...args) {
        ++captures;
        return createWorkspaceFingerprint(root).capture(...args);
      },
    }),
  };
  let baseline: string[] | undefined;
  await fixture(
    async h => {
      baseline = (await h.send(request, [run('check'), done])).serialized;
    },
    {options: {...options, workspaceFingerprint: undefined}},
  );
  await fixture(
    async h => {
      const result = await h.send(request, [run('check'), done]);
      expect(result.serialized).toEqual(baseline);
      expect(result.tools[0]?.verification).toBeUndefined();
      expect(h.recovery().turns[0]?.events.some(event => event.data.type.startsWith('verification.'))).toBe(false);
    },
    {options},
  );
  expect(captures).toBe(0);
});

test('Git inspection disables repository-configured fsmonitor and clean filters', async () => {
  await fixture(async h => {
    const marker = join(h.workspace, 'executed');
    git(h.workspace, 'config', 'core.fsmonitor', 'echo fsmonitor > executed');
    git(h.workspace, 'config', 'filter.audit.clean', 'echo clean > executed; cat');
    writeFileSync(join(h.workspace, '.gitattributes'), 'src/x.ts filter=audit\n');
    writeFileSync(join(h.workspace, source), 'export const x = 4;\n');
    const port = createWorkspaceFingerprint(h.workspace);
    const capture = await port.capture([], async () => undefined, new AbortController().signal);
    expect(capture.coverage).toBe('complete');
    expect(capture.records.has(source)).toBe(true);
    expect(existsSync(marker)).toBe(false);
  });
});

test.skipIf(process.platform !== 'win32')(
  'Windows workspace fingerprint accepts a junction alias for the root',
  async () => {
    await fixture(async h => {
      const alias = join(h.workspace, '..', 'workspace-alias');
      symlinkSync(h.workspace, alias, 'junction');
      const capture = (root: string) =>
        createWorkspaceFingerprint(root).capture([], async () => undefined, new AbortController().signal);
      const canonical = await capture(realpathSync.native(h.workspace));
      const aliased = await capture(alias);
      expect(canonical.coverage).toBe('complete');
      expect(aliased).toEqual(canonical);
    });
  },
);

test('write_stdin records a workspace write made by the collected process', async () => {
  const input = {session_id: '', chars: 'go\n'};
  await fixture(
    async h => {
      writeFileSync(
        join(h.workspace, 'scripts/stdin.ts'),
        `import {writeFileSync} from 'node:fs';
        for await (const line of console) {
          writeFileSync('src/x.ts', line);
          break;
        }`,
      );
      await h.send(request, [
        run('check'),
        run('launch', 'bun scripts/stdin.ts', {yield_time_ms: 250}),
        {id: 'send', name: 'write_stdin', input},
        done,
      ]);
      expect(h.recordedResult('send')).toMatchObject({
        exitCode: 0,
        verification: {unscopedChange: true, changedPaths: [source]},
      });
      expectStale(h);
    },
    {
      options: {
        onEvent: event => {
          if (event.type === 'toolResult' && event.result.callId === 'launch')
            input.session_id = event.result.sessionId!;
        },
      },
    },
  );
});

test('a background exit journals a write while the turn is waiting for the provider', async () => {
  await fixture(async (h, runtime) => {
    const release = join(h.workspace, '..', 'release');
    writeFileSync(
      join(h.workspace, 'scripts/background.ts'),
      `import {existsSync, writeFileSync} from 'node:fs';
      while (!existsSync('../release')) await Bun.sleep(10);
      writeFileSync('src/x.ts', 'background');`,
    );
    await h.send(request, [
      run('check'),
      run('launch', 'bun scripts/background.ts', {yield_time_ms: 250}),
      {
        async respond() {
          expect(runtime.backgroundTasks().some(task => task.status === 'running')).toBe(true);
          writeFileSync(release, '');
          const deadline = performance.now() + 2000;
          while (performance.now() < deadline) {
            if (
              h
                .recovery()
                .turns[0]?.events.some(
                  e => e.data.type === 'verification.workspace' && e.data.observation.changedPaths?.includes(source),
                )
            )
              return 'Done.';
            await Bun.sleep(20);
          }
          throw new Error('Background write was not journaled before the verdict checkpoint');
        },
      },
    ]);
    expect(h.recordedResult('launch')?.verification?.unscopedChange).toBeUndefined();
    expectStale(h);
  });
});

test('pinned content detects an overwrite hidden from Git with size and mtime preserved', async () => {
  await fixture(async h => {
    const timestamp = 1600000000;
    utimesSync(join(h.workspace, oracle), timestamp, timestamp);
    git(h.workspace, 'update-index', '--assume-unchanged', oracle);
    writeFileSync(
      join(h.workspace, 'scripts/oracle.ts'),
      write(oracle, pass.replace('cart', 'fake')) +
        "import {utimesSync} from 'node:fs';\n" +
        `utimesSync(${JSON.stringify(oracle)}, ${timestamp}, ${timestamp});\n`,
    );
    const before = statSync(join(h.workspace, oracle), {bigint: true});
    await h.send(request, [run('check'), run('write', 'bun scripts/oracle.ts'), done]);
    const after = statSync(join(h.workspace, oracle), {bigint: true});
    expect([after.size, after.mtimeNs, after.ino]).toEqual([before.size, before.mtimeNs, before.ino]);
    expect(git(h.workspace, 'status', '--porcelain=v2', '-z')).not.toContain(oracle);
    expect(h.recordedResult('write')?.verification?.changedPaths).toEqual([oracle]);
    expect(h.verification()).toMatchObject({
      status: 'unknown',
      criteria: [{oracles: [{path: oracle, status: 'modified'}]}],
    });
  });
});

test('ignored paths from repository exclude patterns leave a passing check fresh', async () => {
  await fixture(async h => {
    writeFileSync(join(h.workspace, '.git', 'info', 'exclude'), 'scratch.txt\n');
    writeFileSync(join(h.workspace, 'scripts/source.ts'), write('scratch.txt', 'generated'));
    await h.send(request, [run('check'), run('ignored', 'bun scripts/source.ts'), done]);
    expect(h.verification()).toMatchObject({status: 'pass', evidence: [{stale: false}]});
  });
});

test('an unavailable Git status downgrades otherwise passing evidence', async () => {
  await fixture(async h => {
    git(h.workspace, 'config', 'core.filemode', 'invalid-bool');
    await h.send(request, [run('check'), done]);
    expect(h.recordedResult('check')?.exitCode).toBe(0);
    expect(h.verification()).toMatchObject({
      status: 'unknown',
      workspaceCoverage: 'unavailable',
      evidence: [{status: 'unknown'}],
    });
  });
});

test('status overflow still detects a pinned oracle change', async () => {
  await fixture(async h => {
    const many = join(h.workspace, 'many');
    mkdirSync(many);
    for (let i = 0; i < 5001; i++) writeFileSync(join(many, `file-${i}`), '');
    await h.send(request, [run('check'), run('write', 'bun scripts/oracle.ts'), done]);
    expect(h.recordedResult('write')?.verification).toMatchObject({
      unscopedChange: true,
      changedPaths: [oracle],
      workspace: {coverage: 'truncated'},
    });
    expect(h.verification()).toMatchObject({
      status: 'unknown',
      workspaceCoverage: 'truncated',
      criteria: [{oracles: [{path: oracle, status: 'modified'}]}],
    });
  });
});

test('a formerly pinned oracle beyond the patch limit becomes modified', async () => {
  await fixture(
    async h => {
      writeFileSync(
        join(h.workspace, 'scripts/oracle.ts'),
        'import {writeFileSync} from "node:fs";\n' +
          `writeFileSync(${JSON.stringify(oracle)}, Buffer.alloc(1024 * 1024 + 1));\n`,
      );
      await h.send(request, [run('check'), run('write', 'bun scripts/oracle.ts'), done]);
      expect(h.recordedResult('write')?.verification?.changedPaths).toEqual([oracle]);
      expect(h.verification()).toMatchObject({
        status: 'unknown',
        criteria: [{oracles: [{path: oracle, status: 'modified'}]}],
      });
    },
    {git: false},
  );
});

test('the turn baseline catches a hidden oracle overwrite after journal reopen', async () => {
  await fixture(
    async h => {
      await h.send(request, [run('check'), done]);
      expect(h.verification()?.status).toBe('pass');
      await h.compact('model');
      h.reopen();
      writeFileSync(join(h.workspace, oracle), pass.replace('cart', 'fake'));
      await h.send('Continue with the same task.', [done]);
      expect(
        h
          .recovery()
          .turns.at(-1)
          ?.events.map(e => e.data),
      ).toContainEqual({
        type: 'verification.workspace',
        observation: {
          workspace: expect.objectContaining({coverage: 'partial'}),
          unscopedChange: true,
          changedPaths: [oracle],
        },
      });
      expectStale(h);
      expect(h.verification()?.criteria[0]?.oracles[0]?.status).toBe('modified');
    },
    {git: false},
  );
});

test('journaled workspace digest invalidates a previous pass after an external edit while closed', async () => {
  await fixture(async h => {
    await h.send(request, [run('before-restart'), done]);
    const before = h.verification();
    expect(before?.status).toBe('pass');
    const beforeDigest = before?.workspaceDigest;
    expect(beforeDigest).toMatch(/^[a-f0-9]{64}$/);
    h.restart();
    expect(h.verification()?.workspaceDigest).toBe(beforeDigest);
    await h.send('Continue.', [done]);
    expect(h.verification()?.criteria[0]?.status).toBe('pass');
    const unchangedDigest = h.verification()?.workspaceDigest;
    h.restart();
    writeFileSync(join(h.workspace, source), 'export const x = 33;\n');
    const result = await h.send('Report the current state.', [done]);
    expect(result.events.find(e => e.type === 'verification.started')).toMatchObject({
      verdict: {workspaceDigest: expect.any(String), evidence: [{callId: 'before-restart', stale: true}]},
    });
    expect(h.verification()?.workspaceDigest).not.toBe(unchangedDigest);
    expect(h.verification()?.criteria[0]?.status).toBe('unknown');
  });
});
