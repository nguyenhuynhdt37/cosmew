import {expect, test} from 'bun:test';
import {Database} from 'bun:sqlite';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {CommandRuntime} from '@cosmew/contracts';
import {SqliteToolOutputArchive} from '@cosmew/persistence';
import {Redactor, SessionGrants} from '@cosmew/security';
import {DEFAULT_SANDBOX_CONFIG, NativeCommandRuntime, ToolDispatcher} from '@cosmew/tools';
import {WorkspaceRoot} from '@cosmew/workspace';

function fixture(commands?: CommandRuntime, failArchive = false) {
  const dir = mkdtempSync(join(tmpdir(), 'cosmew-p03-'));
  const db = new Database(':memory:');
  const store = new SqliteToolOutputArchive(db);
  const scope = {workspace: dir, session: 'p03'};
  const grants = new SessionGrants();
  const secrets = new Redactor();
  const harness = {
    db,
    dir,
    store,
    scope,
    grants,
    secrets,
    dispatcher(enabled: boolean, commandRuntime = commands) {
      const saved = process.env.COSMEW_OPT_OUTPUT_FOLD;
      process.env.COSMEW_OPT_OUTPUT_FOLD = enabled ? 'on' : 'off';
      try {
        return new ToolDispatcher({
          workspace: new WorkspaceRoot(dir),
          commands: commandRuntime,
          sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, enabled: false}),
          grants,
          sessionId: () => scope.session,
          approve: async () => 'once',
          redact: (value, incomplete) => (incomplete ? secrets.stream().push(value) : secrets.text(value)),
          outputArchive: {
            store: failArchive
              ? {
                  get: (scope, id) => store.get(scope, id),
                  put: () => {
                    throw new Error('disk full');
                  },
                }
              : store,
            scope: () => scope,
            permissionContext: () => 'policy',
          },
        });
      } finally {
        if (saved === undefined) delete process.env.COSMEW_OPT_OUTPUT_FOLD;
        else process.env.COSMEW_OPT_OUTPUT_FOLD = saved;
      }
    },
    dispose() {
      db.close();
      rmSync(dir, {recursive: true, force: true});
    },
  };
  return harness;
}

const call = (name: string, input: unknown) => ({id: crypto.randomUUID(), name, input});

test('P03 preserves R01 counts and digests while folding passing logs and redacting before archiving', async () => {
  const pass = Array.from({length: 300}, (_, i) => `(pass) behavior ${i} [0.02ms]`).join('\n') + '\n';
  const diagnostics = 'warning: stale fixture\nerror: expected stable fixture\n    at test.ts:17:25\n';
  const summary = ' 300 pass\n 1 fail\n 301 expect() calls\nRan 301 tests across 1 file. [99ms]\n';
  const passingEnd = pass.slice(pass.indexOf('(pass) behavior 150'));
  const passingStart = pass.slice(0, pass.length - passingEnd.length);
  const raw =
    'bun test v1.4.4\nProgress 10% SECRET_FIXTURE_TEXT\rProgress 50%\rProgress 100%\n' +
    passingStart +
    diagnostics +
    passingEnd +
    summary;
  const runtime: CommandRuntime = {
    id: 'p03-capture',
    label: 'P03 capture fixture',
    availability: () => ({ok: true}),
    capabilities: () => ({
      modes: ['danger-full-access'],
      network: false,
      tty: false,
      unsandboxed: true,
      shells: ['bash'],
      tools: [],
    }),
    run: async request => ({
      kind: 'exited',
      exitCode: 1,
      signal: null,
      output: 'bun test v1.4.4\n[… omitted …]\n' + summary,
      omittedBytes: Buffer.byteLength(raw) - 110,
      capturedOutput: request.captureOutput ? {stdout: raw, stderr: '', omittedBytes: 0} : undefined,
      // A deterministic host fixture lets us compare the two verification digests.
      verificationIdentity: {processSessionId: '6d962f74-767a-4ad1-8383-2d7cbcccea78', startedAt: 10},
      durationMs: 99,
    }),
  };
  const f = fixture(runtime);
  f.secrets.register('SECRET_FIXTURE_TEXT');
  try {
    const optimized = f.dispatcher(true);
    const legacy = f.dispatcher(false);
    const input = {cmd: 'bun test', max_output_tokens: 200};
    const verification = {propose: async () => false};
    const run = (d: ToolDispatcher) =>
      d.invoke(call('exec_command', input), undefined, undefined, undefined, verification);
    const result = await run(optimized);
    const before = await run(legacy);
    expect(result.exitCode).toBe(1);
    expect(result.verification).toEqual(before.verification);
    expect(result.evidenceDigest).toBe(before.evidenceDigest);
    expect(result.verification?.probe).toMatchObject({
      kind: 'command',
      observation: {tests: {runner: 'bun', passed: 300, failed: 1, skipped: 0}, assertions: 301},
    });
    expect(result.content).toContain(diagnostics);
    expect(result.content).toContain(summary);
    expect(result.content).toContain('Progress 100%');
    expect(result.content).toContain('2 carriage-return rewrites');
    expect(result.content).toContain('routine lines');
    expect(result.content).not.toContain('Progress 10%');
    expect(result.content).not.toContain('(pass) behavior 100');
    expect(Buffer.byteLength(result.content)).toBeLessThan(Buffer.byteLength(raw) / 4);
    expect(before.content).not.toContain('Folding:');
    const archive = f.store.get(f.scope, result.evidenceOutputId!);
    expect(archive?.content).toBe(raw.replace('SECRET_FIXTURE_TEXT', '[REDACTED]'));
    const page = await optimized.invoke(
      call('tool_output', {output_id: result.evidenceOutputId, query: 'behavior 100'}),
    );
    expect(page.content).toContain('behavior 100');
    expect(page.content).not.toContain('SECRET_FIXTURE_TEXT');
    const rewrites = await optimized.invoke(
      call('tool_output', {output_id: result.evidenceOutputId, query: 'Progress 50%\rProgress 100%'}),
    );
    expect(rewrites.content).toContain('Progress 50%␍Progress 100%');
    expect(JSON.stringify(f.db.query('SELECT data FROM tool_output_archive').all())).not.toContain(
      'SECRET_FIXTURE_TEXT',
    );
  } finally {
    f.dispose();
  }
});

test.skipIf(process.platform === 'win32')(
  'P03 launch and stdin preserve safe prompts, fold rewrites and report failure',
  async () => {
    const f = fixture();
    const runtime = new NativeCommandRuntime({workspaceRoot: f.dir});
    const d = f.dispatcher(true, runtime);
    try {
      f.secrets.register('fixture-private-value');
      const launch = await d.invoke(
        call('exec_command', {
          cmd: String.raw`printf 'Continue? '; IFS= read -r line; printf '\nStart\rMiddle\rDone\n'; for n in {1..100}; do printf 'repeat A\nrepeat B\n'; done; printf 'warning: fixture-private-value\nFinal summary\n'; exit 7`,
          yield_time_ms: 250,
        }),
      );
      expect(launch.content).toContain('Continue?');
      expect(launch.sessionId).toBeDefined();
      const end = await d.invoke(
        call('write_stdin', {session_id: launch.sessionId, chars: 'yes\n', yield_time_ms: 2000}),
      );
      expect(end.exitCode).toBe(7);
      expect(end.content).toContain('Exit code: 7');
      expect(end.content).toContain('2 carriage-return rewrites');
      expect(end.content).toContain('repeated lines');
      expect(end.content).toContain('warning: [REDACTED]\nFinal summary');
      expect(end.content).not.toContain('fixture-private-value');
      const artifact = f.store.get(f.scope, end.evidenceOutputId!);
      expect(artifact?.content).toContain('Start\rMiddle\rDone\n');
      expect(artifact?.content).toContain('repeat A\nrepeat B\n'.repeat(100));
    } finally {
      await runtime.shutdown();
      f.dispose();
    }
  },
);

test('P03 avoids false pointers and writes for complete read pages while flag-off retains them', async () => {
  const f = fixture();
  try {
    writeFileSync(join(f.dir, 'long.txt'), 'ordinary content '.repeat(3).trimEnd().concat('\n').repeat(600));
    const optimized = f.dispatcher(true);
    const legacy = f.dispatcher(false);
    const read = (d: ToolDispatcher) => d.invoke(call('read', {path: 'long.txt'}));
    const clean = await read(optimized);
    const before = await read(legacy);
    expect(Buffer.byteLength(clean.content)).toBeGreaterThan(24000);
    expect(clean.truncated).toBeUndefined();
    expect(clean.evidenceOutputId).toBeUndefined();
    expect(clean.content).not.toContain('tool_output');
    expect(before.content.startsWith(clean.content)).toBe(true);
    expect(before.evidenceOutputId).toBeDefined();
    expect(f.db.query('SELECT count(*) as count FROM tool_output_archive').get()).toEqual({count: 1});
  } finally {
    f.dispose();
  }
});

test('P03 larger Unicode pages, literal and regex search, timeout and cancellation use scoped evidence', async () => {
  const f = fixture();
  try {
    const d = f.dispatcher(true);
    // Use an actual archived file for normal search, rather than constructing permission hashes.
    writeFileSync(join(f.dir, 'fixture.txt'), '🙂alpha\n'.repeat(2500));
    const result = await d.invoke(call('read', {path: 'fixture.txt'}));
    const id = result.evidenceOutputId!;
    expect(id).toBeDefined();
    const row = f.store.get(f.scope, id)!;
    const text = '🙂'.repeat(8000) + '\nalpha-42\nbeta\nalpha-87\n' + 'a'.repeat(200000) + '!';
    const larger = f.store.put(f.scope, {...row, content: text});
    const retrieve = (input: object, signal?: AbortSignal) =>
      d.invoke(call('tool_output', {output_id: larger, ...input}), signal);
    const page = async (input: object) => {
      const result = await retrieve(input);
      expect(result.status).toBe('ok');
      const separator = result.content.indexOf('\n');
      return {meta: JSON.parse(result.content.slice(0, separator)), body: result.content.slice(separator + 1)};
    };
    const first = await page({limit: 28001});
    expect(first.meta.next_offset).toBe(7000);
    expect(first.body).toBe('🙂'.repeat(7000));
    const second = await page({offset: first.meta.next_offset, limit: 4007});
    expect(second.body).toBe('🙂'.repeat(1000) + '\n');
    expect((await page({offset: second.meta.next_offset, limit: 8})).body).toBe('alpha-42');
    expect((await page({line: 4, limit: 8})).body).toBe('alpha-87');
    expect((await retrieve({line: 4, offset: 10})).code).toBe('INVALID_INPUT');
    expect((await page({query: 'alpha-87', limit: 16})).body.startsWith('alpha-87')).toBe(true);
    const regex = await page({query: '^alpha-[0-9]+$', regex: true, limit: 8});
    expect(regex.body).toBe('alpha-42');
    expect(
      (await page({query: '^alpha-[0-9]+$', regex: true, offset: regex.meta.next_search_offset, limit: 8})).body,
    ).toBe('alpha-87');
    expect((await retrieve({query: '[', regex: true})).code).toBe('INVALID_INPUT');
    expect((await retrieve({query: '(a+)+$', regex: true, offset: 8030})).code).toBe('OUTPUT_QUERY_TIMEOUT');
    const controller = new AbortController();
    const pending = retrieve({query: '(a+)+$', regex: true, offset: 8030}, controller.signal);
    setTimeout(() => controller.abort(), 20);
    await expect(pending).rejects.toMatchObject({code: 'CANCELLED'});
    f.grants.clear();
    expect((await retrieve({query: 'alpha'})).status).toBe('denied');
    const legacy = f.dispatcher(false);
    expect((await legacy.invoke(call('tool_output', {output_id: larger, limit: 10001}))).code).toBe('INVALID_INPUT');
    expect((await legacy.invoke(call('tool_output', {output_id: larger, query: 'alpha', regex: true}))).code).toBe(
      'INVALID_INPUT',
    );
  } finally {
    f.dispose();
  }
});

test('P03 recognizes command noise and retains unknown middle evidence through the archive', async () => {
  const summary = 'Done in 10.42s\n';
  const warning = 'tsconfig.json:50:15: warning: unsupported target\n';
  const commands = new Map([
    ['npm install', (n: number) => 'npm verbose fetch package-' + n],
    ['tsc --extendedDiagnostics', (n: number) => 'Lines of TypeScript: ' + n],
    ['npx eslint .', (n: number) => 'Check time: ' + n + '.00s'],
    ['git fetch', (n: number) => 'remote: Counting objects: ' + n + '%'],
    ['opaque-tool', (n: number) => 'output from custom command with details ' + n],
  ]);
  const run: CommandRuntime['run'] = async request => {
    const line = commands.get(request.command)!;
    const lines = Array.from({length: 450}, (_, n) => line(n));
    lines.splice(200, 0, warning.trimEnd(), 'context after diagnostic');
    const output = lines.join('\n') + '\n' + summary;
    return {kind: 'exited', exitCode: 0, signal: null, output, omittedBytes: 0, durationMs: 10};
  };
  const runtime: CommandRuntime = {
    id: 'p03-command-families',
    label: 'fixture',
    availability: () => ({ok: true}),
    capabilities: () => ({
      modes: ['danger-full-access'],
      network: false,
      tty: false,
      unsandboxed: true,
      shells: ['bash'],
      tools: [],
    }),
    run,
  };
  const f = fixture(runtime);
  try {
    const d = f.dispatcher(true);
    for (const [command, line] of commands) {
      const result = await d.invoke(call('exec_command', {cmd: command, max_output_tokens: 200}));
      expect(result.content).toContain(line(0));
      expect(result.content).toContain(line(449));
      expect(result.content).toContain(warning + 'context after diagnostic');
      expect(result.content).toContain(summary);
      expect(result.content).toContain(command === 'opaque-tool' ? 'middle lines' : 'routine lines');
      expect(result.content).not.toContain(line(100));
      expect(f.store.get(f.scope, result.evidenceOutputId!)?.content).toContain(line(100));
    }
  } finally {
    f.dispose();
  }

  const unavailable = fixture(runtime, true);
  try {
    const result = await unavailable.dispatcher(true).invoke(call('exec_command', {cmd: 'opaque-tool'}));
    expect(result.exitCode).toBe(0);
    expect(result.content).not.toContain('Folding:');
    expect(result.content).toContain('output from custom command with details 100');
    expect(result.evidenceOutputId).toBeUndefined();
  } finally {
    unavailable.dispose();
  }

  const largeRuntime: CommandRuntime = {
    ...runtime,
    run: async request => {
      const line = commands.get(request.command)!;
      const lines = Array.from({length: 950}, (_, n) => line(n));
      lines.splice(450, 0, warning.trimEnd(), 'context after diagnostic');
      const output = lines.join('\n') + '\n' + summary;
      return {kind: 'exited', exitCode: 0, signal: null, output, omittedBytes: 0, durationMs: 10};
    },
  };
  const defaultBudget = fixture(largeRuntime);
  try {
    const result = await defaultBudget.dispatcher(true).invoke(call('exec_command', {cmd: 'opaque-tool'}));
    expect(result.exitCode).toBe(0);
    expect(Buffer.byteLength(result.content)).toBeGreaterThan(24_000);
    expect(result.content).toContain('output from custom command with details 25');
    expect(result.content).toContain('output from custom command with details 920');
    expect(result.content).toContain('middle lines');
    expect(result.evidenceOutputId).toBeDefined();
  } finally {
    defaultBudget.dispose();
  }
});

test.skipIf(process.platform === 'win32')('P03 reports capture overflow and keeps the observed exit tail', async () => {
  const f = fixture();
  const runtime = new NativeCommandRuntime({workspaceRoot: f.dir});
  const d = f.dispatcher(true, runtime);
  try {
    f.secrets.register('PRIVATE_OVERFLOW_VALUE');
    const result = await d.invoke(
      call('exec_command', {
        cmd: String.raw`/usr/bin/awk 'BEGIN { print "retained head"; for(i=0;i<1048600;i++) printf "x"; print "\nFinal diagnostic: PRIVATE_OVERFLOW_VALUE" }'; exit 9`,
        max_output_tokens: 100,
        yield_time_ms: 3000,
      }),
    );
    expect(result.exitCode).toBe(9);
    expect(result.content).toContain('Final diagnostic: [REDACTED]');
    expect(result.content).toContain('producer bytes exceeded the capture budget');
    expect(result.truncated).toBe(true);
    const archived = f.store.get(f.scope, result.evidenceOutputId!);
    expect(archived?.sourceTruncated).toBe(true);
    expect(archived?.content).toBe('retained head\n');
    const page = await d.invoke(call('tool_output', {output_id: result.evidenceOutputId}));
    expect(page.content).toContain('"source_truncated":true');
    expect(page.content).not.toContain('PRIVATE_OVERFLOW_VALUE');
  } finally {
    await runtime.shutdown();
    f.dispose();
  }
});

test('P03 tool_output query includes the matched line prefix while preserving next_search_offset', async () => {
  const f = fixture();
  try {
    const d = f.dispatcher(true);
    writeFileSync(join(f.dir, 'audit.log'), '🙂alpha\n'.repeat(2500));
    const readRes = await d.invoke(call('read', {path: 'audit.log'}));
    const baseId = readRes.evidenceOutputId!;
    expect(baseId).toBeDefined();
    const row = f.store.get(f.scope, baseId)!;
    const lines = [
      ...Array.from({length: 200}, (_, i) => `row ${String(i + 1).padStart(3, '0')} status=balanced`),
      'reconcile row 247 account=acct-amber-9 expected=1470 actual=1415 delta=-55 status=drift',
      ...Array.from({length: 400}, (_, i) => `row ${String(i + 248).padStart(3, '0')} status=balanced`),
      'reconcile row 648 account=acct-coral-20 expected=1200 actual=1190 delta=-10 status=drift',
      'longprefix-' + 'a'.repeat(600) + 'TARGET_MARKER\n',
    ];
    const id = f.store.put(f.scope, {...row, content: lines.join('\n') + '\n'});

    const first = await d.invoke(call('tool_output', {output_id: id, query: 'status=drift', limit: 2000}));
    expect(first.status).toBe('ok');
    const sep1 = first.content.indexOf('\n');
    const meta1 = JSON.parse(first.content.slice(0, sep1));
    const body1 = first.content.slice(sep1 + 1);
    expect(body1).toStartWith(
      'reconcile row 247 account=acct-amber-9 expected=1470 actual=1415 delta=-55 status=drift',
    );
    expect(typeof meta1.next_search_offset).toBe('number');

    const second = await d.invoke(
      call('tool_output', {output_id: id, query: 'status=drift', offset: meta1.next_search_offset, limit: 2000}),
    );
    expect(second.status).toBe('ok');
    const sep2 = second.content.indexOf('\n');
    const body2 = second.content.slice(sep2 + 1);
    expect(body2).toStartWith('reconcile row 648 account=acct-coral-20');

    const longLine = await d.invoke(call('tool_output', {output_id: id, query: 'TARGET_MARKER', limit: 2000}));
    expect(longLine.status).toBe('ok');
    const sep3 = longLine.content.indexOf('\n');
    const body3 = longLine.content.slice(sep3 + 1);
    expect(body3).toContain('TARGET_MARKER');
    expect(body3.indexOf('TARGET_MARKER')).toBeLessThanOrEqual(256);
    expect(body3.startsWith('longprefix-')).toBe(false);
  } finally {
    f.dispose();
  }
});

test('P03 preserves five context lines before and after a diagnostic line when folding', async () => {
  const lines = Array.from({length: 400}, (_, index) => `trace line ${String(index).padStart(3, '0')}`);
  lines[200] = 'error: unexpected token in module';
  const raw = lines.join('\n') + '\n';
  const runtime: CommandRuntime = {
    id: 'p03-diagnostic-window',
    label: 'P03 diagnostic window fixture',
    availability: () => ({ok: true}),
    capabilities: () => ({
      modes: ['danger-full-access'],
      network: false,
      tty: false,
      unsandboxed: true,
      shells: ['bash'],
      tools: [],
    }),
    run: async () => ({
      kind: 'exited',
      exitCode: 1,
      signal: null,
      output: raw,
      omittedBytes: 0,
      durationMs: 10,
    }),
  };
  const f = fixture(runtime);
  try {
    const result = await f.dispatcher(true).invoke(call('exec_command', {cmd: 'opaque-tool', max_output_tokens: 200}));
    expect(result.exitCode).toBe(1);
    expect(result.content).toContain('middle lines');
    for (let i = 195; i <= 199; i++) {
      expect(result.content).toContain(`trace line ${String(i).padStart(3, '0')}`);
    }
    expect(result.content).toContain('error: unexpected token in module');
    for (let i = 201; i <= 205; i++) {
      expect(result.content).toContain(`trace line ${String(i).padStart(3, '0')}`);
    }
    expect(result.content).not.toContain('trace line 100');
    expect(result.content).not.toContain('trace line 300');
    expect(result.content).toContain('trace line 384');
    expect(result.content).toContain('trace line 399');
  } finally {
    f.dispose();
  }
});
