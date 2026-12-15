import {afterEach, expect, test} from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {delimiter, join} from 'node:path';
import {type CheckpointFile, type CommandRuntime, type PermissionPromptRequest} from '@cosmew/contracts';
import {SessionGrants} from '@cosmew/security';
import {
  DEFAULT_SANDBOX_CONFIG,
  NativeCommandRuntime,
  ToolDispatcher,
  UnsupportedRuntime,
  type ApprovalDecision,
  type ApprovalRequest,
} from '@cosmew/tools';
import {WorkspaceRoot} from '@cosmew/workspace';
import {HostConfigStore} from '../../apps/cli/src/config/host-config-store';
import {toolPermissionRequest} from '../../apps/cli/src/permissions/approvals';
import {createClientFixture} from '../../apps/tui/src/core/testing/client-fixture';
import {permissionRuleDecision, type PermissionRuleSet} from '@cosmew/contracts';
import {detectFormatters, formatterFor} from '../../packages/tools/src/runtimes/formatters';

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

function fixture(
  script = 'process.stdout.write((await Bun.stdin.text()).toUpperCase())',
  options: {
    enabled?: boolean;
    autoFormat?: boolean;
    no?: boolean;
    analysisOnly?: boolean;
    readOnly?: boolean;
    plan?: boolean;
    rules?: PermissionRuleSet;
    commandBackendDisabled?: boolean;
    approval?: (request: ApprovalRequest) => void;
    sandbox?: boolean;
  } = {},
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cosmew-format-')));
  const scriptPath = join(root, 'formatter.ts');
  writeFileSync(scriptPath, script);
  const commands = new NativeCommandRuntime({workspaceRoot: root});
  cleanup.push(
    () => rmSync(root, {recursive: true, force: true}),
    () => commands.shutdown(),
  );
  const requests: ApprovalRequest[] = [];
  const checkpoints: CheckpointFile[][] = [];
  const tools = new ToolDispatcher({
    workspace: new WorkspaceRoot(root),
    commands: options.commandBackendDisabled ? new UnsupportedRuntime('Commands disabled') : commands,
    formatter: {
      enabled: options.enabled ?? true,
      autoFormat: () => options.autoFormat ?? true,
      overrides: [{id: 'fixture', command: [process.execPath, scriptPath, '{path}'], extensions: ['.txt']}],
      commandPolicy: (target, segments) => permissionRuleDecision(options.rules, {tool: 'Bash', target, segments}),
    },
    grants: new SessionGrants(),
    analysisOnly: () => options.analysisOnly ?? false,
    sandbox: () => ({
      ...DEFAULT_SANDBOX_CONFIG,
      enabled: options.sandbox ?? false,
      readOnly: options.readOnly ?? false,
      permissionMode: options.plan ? 'plan' : 'default',
    }),
    redact: text => text,
    approve: async request => {
      requests.push(request);
      options.approval?.(request);
      return request.capability === 'process.execute' && options.no ? 'deny' : 'session';
    },
    checkpoints: {
      capture: changes => checkpoints.push(changes),
      restore: () => ({changes: checkpoints[0]!}),
    },
  });
  const call = (name: string, input: unknown) => tools.invoke({id: crypto.randomUUID(), name, input});
  const write = (path = 'a.txt', content = 'hello\n') => call('write', {path, content});
  return {root, commands, requests, checkpoints, tools, call, write};
}

test('formatting precedes approval, a single checkpoint, and the ledger update', async () => {
  const f = fixture(undefined, {
    approval: req => {
      if (req.capability === 'fs.write' && f.checkpoints.length === 0)
        expect(readFileSync(path, 'utf8')).toBe('original\n');
    },
  });
  const path = join(f.root, 'a.txt');
  writeFileSync(path, 'original\n');
  await f.call('read', {path: 'a.txt'});
  const result = await f.write();
  expect(result.status).toBe('ok');
  expect(JSON.parse(result.content)).toMatchObject({format: 'Formatted with fixture.'});
  expect(JSON.parse(result.content).changes[0]).not.toHaveProperty('diff');
  expect(f.requests).toEqual([
    expect.objectContaining({capability: 'process.execute', target: 'Format a.txt with fixture'}),
    expect.objectContaining({capability: 'fs.write', diffPreview: expect.stringContaining('+HELLO')}),
  ]);
  expect(f.checkpoints).toEqual([[expect.objectContaining({before: 'original\n'})]]);
  expect(readFileSync(path, 'utf8')).toBe('HELLO\n');
  expect((await f.tools.invokeCheckpointRestore(crypto.randomUUID(), 'one-step')).status).toBe('ok');
  expect(readFileSync(path, 'utf8')).toBe('original\n');
  await f.call('read', {path: 'a.txt'});
  await f.write();
  expect((await f.call('edit', {path: 'a.txt', old_string: 'HELLO', new_string: 'there'})).status).toBe('ok');
  expect(readFileSync(path, 'utf8')).toBe('THERE\n');
});

test('multiedit and apply_patch use the same filter and a session grant on different paths', async () => {
  const f = fixture();
  writeFileSync(join(f.root, 'a.txt'), 'a b\n');
  await f.call('read', {path: 'a.txt'});
  const batch = await f.call('multiedit', {
    path: 'a.txt',
    edits: [
      {old_string: 'a', new_string: 'c'},
      {old_string: 'b', new_string: 'd'},
    ],
  });
  expect(batch.status).toBe('ok');
  const patch = await f.call('apply_patch', {
    patch: '*** Begin Patch\n*** Update File: a.txt\n@@\n-C D\n+e f\n*** Add File: b.txt\n+new\n*** End Patch',
  });
  expect(patch.status).toBe('ok');
  expect(readFileSync(join(f.root, 'a.txt'), 'utf8')).toBe('E F\n');
  expect(readFileSync(join(f.root, 'b.txt'), 'utf8')).toBe('NEW\n');
  expect(f.requests.filter(req => req.capability === 'process.execute')).toHaveLength(1);
});

test('session decline applies across concurrent edits of different files', async () => {
  const f = fixture(undefined, {no: true});
  const results = await Promise.all([f.write('a.txt'), f.write('b.txt')]);
  for (const result of results) {
    expect(result.status).toBe('ok');
    expect(JSON.parse(result.content).format).toBe('Not formatted: fixture was denied.');
  }
  expect(f.requests.filter(req => req.capability === 'process.execute')).toHaveLength(1);
  expect(readFileSync(join(f.root, 'a.txt'), 'utf8')).toBe('hello\n');
  expect(readFileSync(join(f.root, 'b.txt'), 'utf8')).toBe('hello\n');
});

test.each([
  ['nonzero', 'console.error("formatter-diagnostic"); process.exit(2)', 'exited with code 2'],
  ['oversized', 'process.stdout.write("x".repeat(2 * 1024 * 1024 + 1))', 'output exceeded the size limit'],
  ['checkpoint size limit', 'process.stdout.write("x".repeat(1024 * 1024 + 1))', 'output exceeded the size limit'],
  ['binary', 'process.stdout.write(new Uint8Array([0]))', 'returned binary output'],
  ['empty', 'await Bun.stdin.text()', 'returned empty output'],
  ['non-UTF-8', 'process.stdout.write(new Uint8Array([255]))', 'returned non-UTF-8 output'],
  ['timeout', 'await Bun.sleep(60_000)', 'timed out'],
])(
  'writes the original plan after %s formatter output',
  async (_kind, script, reason) => {
    const f = fixture(script);
    const result = await f.write();
    expect(result.status).toBe('ok');
    expect(JSON.parse(result.content).format).toBe(`Not formatted: fixture ${reason}.`);
    expect(result.content).not.toContain('formatter-diagnostic');
    expect(readFileSync(join(f.root, 'a.txt'), 'utf8')).toBe('hello\n');
  },
  13_000,
);

test.each([
  ['user setting', {autoFormat: false}],
  ['user TOML switch', {enabled: false}],
  ['command backend', {commandBackendDisabled: true}],
  ['Bash deny rule', {rules: {allow: [], ask: [], deny: ['Bash(*)']}}],
] as const)('skips formatting under %s', async (_label, options) => {
  const f = fixture(
    undefined,
    'rules' in options ? {rules: {allow: [], ask: [], deny: [...options.rules.deny]}} : options,
  );
  const result = await f.write();
  expect(result.status).toBe('ok');
  expect(readFileSync(join(f.root, 'a.txt'), 'utf8')).toBe('hello\n');
  expect(f.requests.every(req => req.capability === 'fs.write')).toBe(true);
});

test('a new Bash deny rule takes precedence over a formatter session grant', async () => {
  const rules: PermissionRuleSet = {allow: [], ask: [], deny: []};
  const f = fixture(undefined, {rules});
  expect((await f.write()).status).toBe('ok');
  rules.deny.push('Bash(*)');
  const result = await f.write('b.txt');
  expect(JSON.parse(result.content).format).toBe('Not formatted: fixture was denied.');
  expect(readFileSync(join(f.root, 'b.txt'), 'utf8')).toBe('hello\n');
  expect(f.requests.filter(req => req.capability === 'process.execute')).toHaveLength(1);
});

test('plan mode refuses the write without asking to execute a formatter', async () => {
  const f = fixture(undefined, {plan: true});
  expect(await f.write()).toMatchObject({status: 'denied', code: 'MODE_RESTRICTED'});
  expect(f.requests).toEqual([]);
  expect(existsSync(join(f.root, 'a.txt'))).toBe(false);
});

test.each([{analysisOnly: true}, {readOnly: true}])(
  'keeps files and formatters disabled in restricted workflows',
  async options => {
    const f = fixture(undefined, options);
    expect(await f.write()).toMatchObject({status: 'denied', code: 'MODE_RESTRICTED'});
    expect(f.requests).toEqual([]);
  },
);

test('a permission change during formatter approval prevents launch', async () => {
  const rules: PermissionRuleSet = {allow: [], ask: [], deny: []};
  const f = fixture(undefined, {
    rules,
    approval: request => {
      if (request.capability === 'process.execute') rules.deny.push('Bash(*)');
    },
  });
  const result = await f.write();
  expect(JSON.parse(result.content).format).toBe('Not formatted: fixture permissions or executable changed.');
  expect(readFileSync(join(f.root, 'a.txt'), 'utf8')).toBe('hello\n');
});

test.skipIf(process.platform === 'win32')(
  'the session keeps its original formatter detection and requires new approval for a replaced local executable',
  async () => {
    const initial = detectionFixture({'.prettierrc.json': '{}'});
    const prettier = join(initial.workspace, 'node_modules', '.bin', 'prettier');
    // The first invocation finds the Prettier marker, while the binary is still absent.
    rmSync(prettier);
    const commands = new NativeCommandRuntime({workspaceRoot: initial.workspace});
    cleanup.push(() => commands.shutdown());
    let session = 'first';
    const requests: ApprovalRequest[] = [];
    const tools = new ToolDispatcher({
      ...initial.options,
      commands,
      sessionId: () => session,
      approve: async request => {
        requests.push(request);
        return 'session';
      },
      sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, enabled: false, readOnly: false}),
      formatter: {enabled: true, autoFormat: () => true, overrides: []},
    });
    const write = (name: string) =>
      tools.invoke({name: 'write', id: crypto.randomUUID(), input: {path: name, content: 'let a;'}});
    expect(JSON.parse((await write('a.ts')).content).format).toBe('Not formatted: prettier is unavailable.');
    symlinkSync('/bin/cat', prettier);
    expect(JSON.parse((await write('b.ts')).content).format).toBe('Not formatted: prettier is unavailable.');
    expect(requests.every(request => request.capability === 'fs.write')).toBe(true);

    session = 'second';
    await write('c.ts');
    expect(requests.filter(request => request.capability === 'process.execute')).toHaveLength(1);
    rmSync(prettier);
    symlinkSync('/bin/echo', prettier);
    expect((await write('d.ts')).status).toBe('ok');
    expect(requests.filter(request => request.capability === 'process.execute')).toHaveLength(2);
  },
);

test('the process prompt has a formatter target and allows once or session only', async () => {
  const f = fixture();
  await f.write();
  expect(toolPermissionRequest(f.requests[0]!)).toMatchObject({
    capability: 'process.execute',
    commandSandbox: 'disabled',
    target: 'Format a.txt with fixture',
    ruleTool: 'Bash',
    ruleTarget: expect.stringContaining(process.execPath),
    decisions: ['once', 'session'],
  });
});

test('native formatters close stdin, keep stderr out of source, and use direct argv', async () => {
  const f = fixture(
    'if (Bun.argv.at(-1) !== "a;name.txt") process.exit(9); const input = await Bun.stdin.text(); console.error("not source"); process.stdout.write(input.toUpperCase())',
  );
  expect((await f.write('a;name.txt')).status).toBe('ok');
  expect(readFileSync(join(f.root, 'a;name.txt'), 'utf8')).toBe('HELLO\n');
});

function detectionFixture(markers: Record<string, string>) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cosmew-format-detect-')));
  cleanup.push(() => rmSync(root, {recursive: true, force: true}));
  const workspace = join(root, 'workspace');
  const path = join(root, 'bin');
  mkdirSync(join(workspace, 'node_modules', '.bin'), {recursive: true});
  mkdirSync(path);
  for (const name of ['prettier', 'biome', 'gofmt', 'rustfmt', 'ruff', 'black', 'clang-format', 'shfmt']) {
    const parent = ['prettier', 'biome'].includes(name) ? join(workspace, 'node_modules', '.bin') : path;
    if (process.platform !== 'win32') symlinkSync(process.execPath, join(parent, name));
  }
  for (const [name, content] of Object.entries(markers)) writeFileSync(join(workspace, name), content);
  const options = {
    workspace: new WorkspaceRoot(workspace),
    grants: new SessionGrants(),
    redact: (text: string) => text,
    approve: async () => 'deny' as const,
  };
  return {root, workspace, options, path};
}

function localPrettierFixture(approval?: (request: ApprovalRequest) => ApprovalDecision | Promise<ApprovalDecision>) {
  const f = detectionFixture({'.prettierrc.js': 'module.exports = {semi: false};'});
  const pkg = join(f.workspace, 'node_modules', 'prettier');
  const manifest = join(pkg, 'package.json');
  const entry = join(pkg, 'bin', 'formatter');
  const bin = join(f.workspace, 'node_modules', '.bin', 'prettier');
  mkdirSync(join(pkg, 'bin'), {recursive: true});
  writeFileSync(manifest, '{"name":"prettier","bin":"bin/formatter"}');
  writeFileSync(entry, '#!/bin/sh\nexec /usr/bin/tr a-z A-Z\n', {mode: 0o755});
  rmSync(bin);
  symlinkSync('../prettier/bin/formatter', bin);
  const commands = new NativeCommandRuntime({workspaceRoot: f.workspace});
  cleanup.push(() => commands.shutdown());
  const requests: ApprovalRequest[] = [];
  const tools = new ToolDispatcher({
    ...f.options,
    commands,
    formatter: {enabled: true, autoFormat: () => true, overrides: []},
    sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, enabled: false, readOnly: false}),
    approve: async request => {
      if (request.capability === 'process.execute') {
        requests.push(request);
        return approval?.(request) ?? 'session';
      }
      return 'once';
    },
  });
  return {
    ...f,
    manifest,
    requests,
    config: join(f.workspace, '.prettierrc.js'),
    write: (path: string, content = 'hello\n') =>
      tools.invoke({id: crypto.randomUUID(), name: 'write', input: {path, content}}),
  };
}

test.skipIf(process.platform === 'win32')(
  'reuses a formatter grant for unchanged code and asks after a config edit',
  async () => {
    const f = localPrettierFixture();
    for (const path of ['a.ts', 'b.ts']) {
      expect(JSON.parse((await f.write(path)).content).format).toBe('Formatted with prettier.');
    }
    expect(f.requests).toHaveLength(1);
    writeFileSync(f.config, 'module.exports = {semi: true};');
    expect(JSON.parse((await f.write('c.ts')).content).format).toBe('Formatted with prettier.');
    expect(f.requests).toHaveLength(2);
  },
);

test.skipIf(process.platform === 'win32')('asks again after the local formatter package manifest changes', async () => {
  const f = localPrettierFixture();
  expect(JSON.parse((await f.write('a.ts')).content).format).toBe('Formatted with prettier.');
  writeFileSync(f.manifest, '{"name":"prettier","bin":"bin/formatter","version":"2.0.0"}');
  expect(JSON.parse((await f.write('b.ts')).content).format).toBe('Formatted with prettier.');
  expect(f.requests).toHaveLength(2);
});

test.skipIf(process.platform === 'win32')('asks again when a target ancestor config changes', async () => {
  const f = localPrettierFixture();
  const nestedConfig = join(f.workspace, 'src', '.prettierrc.js');
  mkdirSync(join(f.workspace, 'src'));
  writeFileSync(nestedConfig, 'module.exports = {semi: false};');
  for (const path of ['other/a.ts', 'src/deep/a.ts', 'src/deep/b.ts']) {
    expect(JSON.parse((await f.write(path)).content).format).toBe('Formatted with prettier.');
  }
  expect(f.requests).toHaveLength(2);

  writeFileSync(nestedConfig, 'module.exports = {semi: true};');
  expect(JSON.parse((await f.write('other/b.ts')).content).format).toBe('Formatted with prettier.');
  expect(f.requests).toHaveLength(2);
  expect(JSON.parse((await f.write('src/deep/c.ts')).content).format).toBe('Formatted with prettier.');
  expect(f.requests).toHaveLength(3);
});

test.skipIf(process.platform === 'win32').each(['packages/app/node_modules/plugin/index.js', 'src/.prettierrc.cjs'])(
  'revokes the formatter grant after a tracked write to %s',
  async path => {
    const f = localPrettierFixture(request => client.requestPermission(toolPermissionRequest(request)));
    const {client} = createClientFixture({workspace: f.workspace});
    const prompts: PermissionPromptRequest[] = [];
    cleanup.push(
      client.onInteractionEvent(event => {
        if (event.type !== 'permission.requested') return;
        prompts.push(event.request);
        client.resolvePermission(event.request.approvalId, event.request.scopeHash, 'session');
      }),
    );
    expect(JSON.parse((await f.write('a.ts')).content).format).toBe('Formatted with prettier.');
    expect((await f.write(path)).status).toBe('ok');
    expect(prompts).toHaveLength(1);

    // A retry on the same path must also miss the SDK's cached session approval.
    expect(JSON.parse((await f.write('a.ts', 'another line\n')).content).format).toBe('Formatted with prettier.');
    expect(prompts).toHaveLength(2);
  },
);

test.skipIf(process.platform === 'win32')('unrelated tracked writes preserve the formatter grant', async () => {
  const f = localPrettierFixture();
  expect(JSON.parse((await f.write('a.ts')).content).format).toBe('Formatted with prettier.');
  expect((await f.write('packages/node_modules_backup/src/helper.js')).status).toBe('ok');
  expect(JSON.parse((await f.write('b.ts')).content).format).toBe('Formatted with prettier.');
  expect(f.requests).toHaveLength(1);
});

test.skipIf(process.platform === 'win32')(
  'a no-op write under node_modules preserves the formatter grant',
  async () => {
    const f = localPrettierFixture();
    const path = 'node_modules/plugin/data.txt';
    expect((await f.write(path)).status).toBe('ok');
    expect(JSON.parse((await f.write('a.ts')).content).format).toBe('Formatted with prettier.');
    expect(JSON.parse((await f.write(path)).content).changes).toEqual([]);
    expect(JSON.parse((await f.write('b.ts')).content).format).toBe('Formatted with prettier.');
    expect(f.requests).toHaveLength(1);
  },
);

test.skipIf(process.platform === 'win32')(
  'a child dispatcher write revokes grants for the shared workspace',
  async () => {
    const f = localPrettierFixture();
    const child = new ToolDispatcher({
      ...f.options,
      grants: f.options.grants.createChild(),
      approve: async () => 'once',
      sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, enabled: false, readOnly: false}),
    });
    expect(JSON.parse((await f.write('a.ts')).content).format).toBe('Formatted with prettier.');
    const result = await child.invoke({
      id: crypto.randomUUID(),
      name: 'write',
      input: {path: 'node_modules/plugin/data.txt', content: 'data\n'},
    });
    expect(result.status).toBe('ok');
    expect(JSON.parse((await f.write('b.ts')).content).format).toBe('Formatted with prettier.');
    expect(f.requests).toHaveLength(2);
  },
);

test.skipIf(process.platform === 'win32')('a tracked package write during approval prevents that launch', async () => {
  const f = localPrettierFixture(async (): Promise<'session'> => {
    if (f.requests.length === 1) expect((await f.write('node_modules/plugin/data.txt')).status).toBe('ok');
    return 'session';
  });
  expect((await f.write('a.ts')).status).toBe('ok');
  expect(readFileSync(join(f.workspace, 'a.ts'), 'utf8')).toBe('hello\n');
  expect(JSON.parse((await f.write('b.ts')).content).format).toBe('Formatted with prettier.');
  expect(f.requests).toHaveLength(2);
});

test.skipIf(process.platform === 'win32').each([
  ['a config over 1 MiB', 'src/a.ts'],
  ['more than 32 parent directories', `${'deep/'.repeat(33)}a.ts`],
])('skips formatting with %s', async (_kind, path) => {
  const f = localPrettierFixture();
  expect(JSON.parse((await f.write('a.ts')).content).format).toBe('Formatted with prettier.');
  mkdirSync(join(f.workspace, 'src'));
  writeFileSync(join(f.workspace, 'src', '.prettierrc'), ' '.repeat(1024 * 1024 + 1));

  const result = await f.write(path);
  expect(result.status).toBe('ok');
  expect(JSON.parse(result.content).format).toBe(
    'Not formatted: prettier could not verify its configuration or package.',
  );
  expect(readFileSync(join(f.workspace, path), 'utf8')).toBe('hello\n');
});

test.skipIf(process.platform === 'win32')(
  'a config change while approval is pending prevents that launch',
  async () => {
    const f = localPrettierFixture(() => {
      if (f.requests.length === 1) writeFileSync(f.config, 'module.exports = {semi: true};');
      return 'session';
    });
    const result = await f.write('a.ts');
    expect(result.status).toBe('ok');
    expect(JSON.parse(result.content).format).toBe('Not formatted: prettier configuration or package changed.');
    expect(readFileSync(join(f.workspace, 'a.ts'), 'utf8')).toBe('hello\n');
    expect(JSON.parse((await f.write('b.ts')).content).format).toBe('Formatted with prettier.');
    expect(f.requests).toHaveLength(2);
  },
);

test.skipIf(process.platform === 'win32')('a formatter decline holds after tracked and external changes', async () => {
  const f = localPrettierFixture(() => 'deny');
  expect(JSON.parse((await f.write('a.ts')).content).format).toBe('Not formatted: prettier was denied.');
  expect((await f.write('node_modules/plugin/index.js')).status).toBe('ok');
  expect((await f.write('src/.prettierrc.cjs')).status).toBe('ok');
  writeFileSync(f.config, 'module.exports = {semi: true};');
  expect(JSON.parse((await f.write('b.ts')).content).format).toBe('Not formatted: prettier was denied.');
  expect(f.requests).toHaveLength(1);
});

test.skipIf(process.platform === 'win32').each([
  ['default', true],
  ['bypassPermissions', false],
] as const)(
  'requires explicit approval for project formatters in %s mode while PATH formatters keep their policy',
  async (permissionMode, sandboxEnabled) => {
    const f = localPrettierFixture();
    const {client} = createClientFixture({workspace: f.workspace, permissionMode});
    if (permissionMode === 'bypassPermissions') client.addPermissionRule('allow', 'Bash(*)');
    const prompts: PermissionPromptRequest[] = [];
    cleanup.push(
      client.onInteractionEvent(event => {
        if (event.type !== 'permission.requested') return;
        if (event.request.capability === 'process.execute') prompts.push(event.request);
        client.resolvePermission(event.request.approvalId, event.request.scopeHash, 'once');
      }),
    );
    // Exercise the real dispatcher and SDK permission policy without depending on a host sandbox.
    const commands: CommandRuntime = {
      id: 'formatter-policy-fixture',
      label: 'Formatter policy fixture',
      availability: () => ({ok: true}),
      capabilities: () => ({
        modes: ['read-only', 'danger-full-access'],
        network: false,
        tty: false,
        unsandboxed: true,
        shells: [],
        tools: [],
      }),
      async run() {
        throw new Error('Expected a filter launch');
      },
      async runFilter({stdin}) {
        return {kind: 'ok', stdout: Buffer.from(stdin.toUpperCase())};
      },
    };
    const tools = new ToolDispatcher({
      ...f.options,
      commands,
      formatter: {enabled: true, autoFormat: () => true, overrides: []},
      sandbox: () => ({
        ...DEFAULT_SANDBOX_CONFIG,
        enabled: sandboxEnabled,
        readOnly: false,
        permissionMode,
        autoAllowBash: true,
      }),
      approve: (request, signal) => client.requestPermission(toolPermissionRequest(request), signal),
    });
    const pathBefore = process.env.PATH;
    process.env.PATH = [f.path, pathBefore ?? ''].join(delimiter);
    try {
      for (const [path, id] of [
        ['src/a.ts', 'prettier'],
        ['b.go', 'gofmt'],
      ]) {
        const result = await tools.invoke({id: crypto.randomUUID(), name: 'write', input: {path, content: 'hello\n'}});
        expect(JSON.parse(result.content).format).toBe(`Formatted with ${id}.`);
      }
      expect(prompts).toEqual([
        expect.objectContaining({
          target: "Run prettier from this project's node_modules to format src/a.ts?",
          review: {
            cwd: f.workspace,
            target: expect.stringContaining("Run prettier from this project's node_modules to format src/a.ts?\n"),
          },
          reason: expect.stringContaining('It runs code from this repository (config and plugins).'),
          decisions: ['once', 'session'],
        }),
      ]);
    } finally {
      if (pathBefore === undefined) delete process.env.PATH;
      else process.env.PATH = pathBefore;
    }
  },
);

test.skipIf(process.platform === 'win32')('detects built-in ecosystems from bounded workspace marker reads', () => {
  const f = detectionFixture({
    'package.json': '{"devDependencies":{"prettier":"3"}}',
    'biome.jsonc': '{}',
    'Cargo.toml': '[package]\nedition = "2024"',
    'pyproject.toml': '[tool.ruff]\n[tool.black]',
    '.clang-format': '',
    '.editorconfig': '',
  });
  const specs = detectFormatters(f.options, f.path);
  for (const [file, id, args] of [
    ['src/a.ts', 'prettier', ['--stdin-filepath', 'src/a.ts']],
    ['a.jsonc', 'biome', ['format', '--stdin-file-path=a.jsonc']],
    ['a.go', 'gofmt', []],
    ['a.rs', 'rustfmt', ['--emit', 'stdout', '--edition', '2024']],
    ['a.pyi', 'ruff', ['format', '--stdin-filename', 'a.pyi', '-']],
    ['a.cpp', 'clang-format', ['--assume-filename=a.cpp']],
    ['a.sh', 'shfmt', ['-filename', 'a.sh']],
  ] as const) {
    const match = formatterFor(specs, file);
    expect(match).toMatchObject({id, executable: expect.stringMatching(/^\//)});
    expect(match!.args(file)).toEqual([...args]);
  }
  expect(specs.some(spec => spec.id === 'black')).toBe(false);
});

test.skipIf(process.platform === 'win32')(
  'uses Black when it is configured without Ruff and ignores workspace PATH',
  () => {
    const f = detectionFixture({'pyproject.toml': '[tool.black]'});
    symlinkSync(process.execPath, join(f.workspace, 'gofmt'));
    const specs = detectFormatters(f.options, f.workspace);
    expect(formatterFor(specs, 'a.py')).toMatchObject({id: 'black', executable: undefined});
    expect(formatterFor(specs, 'a.go')).toMatchObject({id: 'gofmt', executable: undefined});
    expect(formatterFor(detectFormatters(f.options, f.path), 'a.py')?.args('a.py')).toEqual([
      '-q',
      '--stdin-filename',
      'a.py',
      '-',
    ]);
  },
);

test('only user TOML supplies overrides, global disable and disabled built-ins', () => {
  const f = detectionFixture({});
  const config = `
[formatter]
enabled = false
[formatter.fixture]
command = [${JSON.stringify(process.execPath)}, "{path}"]
extensions = [".TXT"]
[formatter.gofmt]
disabled = true
[formatter.invalid]
command = ["./unsafe"]
extensions = [".txt"]
`;
  writeFileSync(join(f.workspace, 'config.toml'), config);
  const store = new HostConfigStore(f.root);
  expect(store.load()).toMatchObject({formatterEnabled: true, formatterOverrides: []});
  writeFileSync(store.path, config);
  const loaded = store.load();
  expect(loaded).toMatchObject({
    formatterEnabled: false,
    formatterOverrides: [
      {id: 'fixture', extensions: ['.txt']},
      {id: 'gofmt', disabled: true},
    ],
  });
  expect(loaded.diagnostics.some(entry => entry.message.includes('formatter.invalid'))).toBe(true);
  const specs = detectFormatters(
    {
      ...f.options,
      formatter: {
        enabled: true,
        autoFormat: () => true,
        overrides: loaded.formatterOverrides,
      },
    },
    f.path,
  );
  expect(formatterFor(specs, 'a.go')).toBeUndefined();
  expect(formatterFor(specs, 'a.txt')?.args('a.txt')).toEqual(['a.txt']);
});

const repoPrettier = new URL('../../node_modules/.bin/prettier', import.meta.url).pathname;
test.skipIf(process.platform === 'win32' || !existsSync(repoPrettier))(
  'runs the installed Prettier through stdin',
  async () => {
    const f = detectionFixture({'.prettierrc.json': '{"semi": false}'});
    const prettier = join(f.workspace, 'node_modules', '.bin', 'prettier');
    rmSync(prettier);
    symlinkSync(realpathSync(repoPrettier), prettier);
    const commands = new NativeCommandRuntime({workspaceRoot: f.workspace});
    cleanup.push(() => commands.shutdown());
    const tools = new ToolDispatcher({
      ...f.options,
      commands,
      approve: async () => 'once',
      sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, enabled: false, readOnly: false}),
      formatter: {enabled: true, autoFormat: () => true, overrides: []},
    });
    const result = await tools.invoke({
      name: 'write',
      id: crypto.randomUUID(),
      input: {path: 'src/a.ts', content: 'const data={a:1};'},
    });
    expect(result.status).toBe('ok');
    expect(JSON.parse(result.content).format).toBe('Formatted with prettier.');
    expect(readFileSync(join(f.workspace, 'src/a.ts'), 'utf8')).toBe('const data = { a: 1 }\n');
  },
);

// Nested or restricted hosts can refuse Seatbelt or even the loopback listener needed for this probe.
const canProbeSeatbelt =
  process.platform === 'darwin' &&
  existsSync('/usr/bin/sandbox-exec') &&
  Bun.spawnSync(['/usr/bin/sandbox-exec', '-p', '(version 1)(allow default)', '/usr/bin/true']).exitCode === 0;
test.skipIf(!canProbeSeatbelt)(
  'Seatbelt formatter cannot write to the workspace or scratch, or bind on loopback',
  async () => {
    const script = `
    const {writeFileSync} = await import('node:fs');
    for (const target of ['workspace-sentinel', process.env.TMPDIR + '/scratch-sentinel']) {
      let wrote = false;
      try { writeFileSync(target, 'should be denied'); wrote = true } catch {}
      if (wrote) process.exit(41);
    }
    let server;
    try { server = Bun.listen({hostname: '127.0.0.1', port: 0, socket: {data() {}}}); } catch {}
    if (server) { server.stop(true); process.exit(42) }
    process.stdout.write((await Bun.stdin.text()).toUpperCase());
  `;
    const f = fixture(script, {sandbox: true});
    expect(f.commands.availability()).toEqual({ok: true});
    const result = await f.write();
    expect(JSON.parse(result.content).format).toBe('Formatted with fixture.');
    expect(existsSync(join(f.root, 'workspace-sentinel'))).toBe(false);
    expect(readFileSync(join(f.root, 'a.txt'), 'utf8')).toBe('HELLO\n');
  },
);
