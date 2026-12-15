import {afterEach, expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {CommandOutcome, CommandRequest, CommandRuntime, PermissionRuleSet} from '@cosmew/contracts';
import {Redactor, SessionGrants} from '@cosmew/security';
import {
  DEFAULT_SANDBOX_CONFIG,
  ToolDispatcher,
  editDescriptor,
  execDescriptor,
  globDescriptor,
  grepDescriptor,
  multieditDescriptor,
  readDescriptor,
  writeDescriptor,
  type ToolDispatcherOptions,
} from '@cosmew/tools';
import {WorkspaceRoot} from '@cosmew/workspace';
import {buildEditMissHint} from '../../packages/tools/src/handlers/fs/file-edit';
import {repairToolInput} from '../../packages/tools/src/dispatch/tool-input-repair';

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanup.splice(0).reverse()) fn();
});

const call = (name: string, input: unknown) => ({id: crypto.randomUUID(), name, input});

function fixture(overrides: Partial<ToolDispatcherOptions> = {}) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'cosmew-repair-')));
  cleanup.push(() => rmSync(dir, {recursive: true, force: true}));
  const root = join(dir, 'workspace');
  mkdirSync(join(root, 'sub'), {recursive: true});
  writeFileSync(join(root, 'sample.txt'), 'line one\nalpha value\nalpha value\nline four\n');
  writeFileSync(join(root, 'sub', 'nested.ts'), 'export const targetSymbol = 42;\n');
  writeFileSync(join(root, '.env'), 'API_KEY=secret-env-value\n');

  const commandsSeen: CommandRequest[] = [];
  const stdinSeen: Array<{sessionId: string; chars: string}> = [];
  const ownedSessionId = '11111111-1111-4111-8111-111111111111';
  const defaultOutcome: CommandOutcome = {
    kind: 'exited',
    exitCode: 0,
    signal: null,
    output: 'ok\n',
    omittedBytes: 0,
    durationMs: 1,
  };
  const runtime: CommandRuntime = {
    id: 'repair-fixture-runtime',
    label: 'repair fixture runtime',
    availability: () => ({ok: true}),
    capabilities: () => ({
      modes: ['workspace-write', 'read-only', 'danger-full-access'],
      network: false,
      tty: false,
      unsandboxed: true,
      shells: ['bash'],
      tools: [],
    }),
    run: async request => {
      commandsSeen.push(request);
      return defaultOutcome;
    },
    session: id =>
      id === ownedSessionId
        ? {
            id,
            command: 'cat',
            cwd: root,
            startedAt: Date.now(),
            ownerSessionId: 'repair-session',
            sandbox: {mode: 'workspace-write', network: false},
          }
        : undefined,
    writeStdin: async (sessionId, chars) => {
      stdinSeen.push({sessionId, chars});
      return defaultOutcome;
    },
  };

  const redactor = new Redactor();
  const grants = new SessionGrants();
  const dispatcher = new ToolDispatcher({
    workspace: new WorkspaceRoot(root),
    grants,
    commands: runtime,
    sessionId: () => 'repair-session',
    sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, enabled: false, readOnly: false, permissionMode: 'default'}),
    approve: async () => 'once',
    redact: text => redactor.text(text),
    ripgrep: null,
    ...overrides,
  });

  return {dir, root, dispatcher, redactor, grants, commandsSeen, stdinSeen, ownedSessionId};
}

test('repairToolInput maps built-in aliases without mutating raw input or overwriting existing targets', () => {
  const execRaw = {command: 'echo hi', cwd: 'sub'};
  expect(repairToolInput('exec_command', execRaw, execDescriptor.inputSchema)).toEqual({
    cmd: 'echo hi',
    workdir: 'sub',
  });
  expect(execRaw).toEqual({command: 'echo hi', cwd: 'sub'});

  expect(repairToolInput('read', {file_path: 'a.ts'}, readDescriptor.inputSchema)).toEqual({path: 'a.ts'});
  expect(repairToolInput('read', {path: 'keep.ts', filePath: 'drop.ts'}, readDescriptor.inputSchema)).toEqual({
    path: 'keep.ts',
  });
  // Remote/third-party MCP tools are never rewritten or coerced before strict schema validation.
  const mcpRaw = {n: '1', file_path: 'a.ts', optional: null};
  expect(
    repairToolInput('mcp__fixture__run', mcpRaw, {
      type: 'object',
      properties: {n: {type: 'integer'}, path: {type: 'string'}, optional: {type: 'string'}},
      required: ['n'],
    }),
  ).toBe(mcpRaw);

  expect(
    repairToolInput(
      'edit',
      {filePath: 'a.ts', oldString: 'old', newString: 'new', replaceAll: 'true'},
      editDescriptor.inputSchema,
    ),
  ).toEqual({
    path: 'a.ts',
    old_string: 'old',
    new_string: 'new',
    replace_all: true,
  });

  expect(repairToolInput('multiedit', {file_path: 'a.ts', edits: []}, multieditDescriptor.inputSchema)).toEqual({
    path: 'a.ts',
    edits: [],
  });
  expect(repairToolInput('write', {filePath: 'new.ts', content: 'x'}, writeDescriptor.inputSchema)).toEqual({
    path: 'new.ts',
    content: 'x',
  });
  expect(repairToolInput('glob', {directory: 'sub'}, globDescriptor.inputSchema)).toEqual({path: 'sub'});
  expect(repairToolInput('grep', {pattern: 'foo', dir: 'sub'}, grepDescriptor.inputSchema)).toEqual({
    pattern: 'foo',
    path: 'sub',
  });
  expect(repairToolInput('write_stdin', {sessionId: '11111111-1111-4111-8111-111111111111', input: 'ls\n'})).toEqual({
    session_id: '11111111-1111-4111-8111-111111111111',
    chars: 'ls\n',
  });

  const invalidJson = {__cosmew_invalid_json__: true, command: 'echo bad'};
  expect(repairToolInput('exec_command', invalidJson, execDescriptor.inputSchema)).toBe(invalidJson);
  expect(repairToolInput('read', null, readDescriptor.inputSchema)).toBeNull();
  expect(repairToolInput('read', ['not-an-object'], readDescriptor.inputSchema)).toEqual(['not-an-object']);
});

test('repairToolInput coerces schema-typed numbers/booleans and drops optional nulls only', () => {
  expect(
    repairToolInput(
      'read',
      {path: 'sample.txt', limit: '20', offset: ' -2 ', column: null, cursor: undefined},
      readDescriptor.inputSchema,
    ),
  ).toEqual({
    path: 'sample.txt',
    limit: 20,
    offset: -2,
  });

  // Non-integer strings are not coerced for integer fields; required nulls stay for Zod to reject.
  expect(repairToolInput('read', {path: null, limit: '3.5', offset: 'abc'}, readDescriptor.inputSchema)).toEqual({
    path: null,
    limit: '3.5',
    offset: 'abc',
  });

  expect(
    repairToolInput(
      'edit',
      {path: 'a.ts', old_string: 'a', new_string: 'b', replace_all: ' FALSE '},
      editDescriptor.inputSchema,
    ),
  ).toEqual({
    path: 'a.ts',
    old_string: 'a',
    new_string: 'b',
    replace_all: false,
  });

  expect(
    repairToolInput(
      'edit',
      {path: 'a.ts', old_string: 'a', new_string: 'b', replace_all: 'yes'},
      editDescriptor.inputSchema,
    ),
  ).toEqual({
    path: 'a.ts',
    old_string: 'a',
    new_string: 'b',
    replace_all: 'yes',
  });
});

test('ToolDispatcher executes repaired aliases and coerced parameters end-to-end', async () => {
  const f = fixture();

  const execRes = await f.dispatcher.invoke(call('exec_command', {command: 'printf aliased', cwd: 'sub'}));
  expect(execRes.status).toBe('ok');
  expect(f.commandsSeen).toHaveLength(1);
  expect(f.commandsSeen[0]).toMatchObject({command: 'printf aliased', cwd: join(f.root, 'sub')});

  const readRes = await f.dispatcher.invoke(call('read', {file_path: 'sample.txt', limit: '20', offset: null}));
  expect(readRes.status).toBe('ok');
  expect(readRes.content).toContain('alpha value');

  const editRes = await f.dispatcher.invoke(
    call('edit', {
      filePath: 'sample.txt',
      oldString: 'alpha value',
      newString: 'beta value',
      replaceAll: 'true',
    }),
  );
  expect(editRes.status).toBe('ok');
  expect(readFileSync(join(f.root, 'sample.txt'), 'utf8')).toBe('line one\nbeta value\nbeta value\nline four\n');

  const globRes = await f.dispatcher.invoke(call('glob', {dir: 'sub'}));
  expect(globRes.status).toBe('ok');
  expect(globRes.content).toContain('sub/nested.ts');

  const grepRes = await f.dispatcher.invoke(
    call('grep', {pattern: 'targetSymbol', dir: 'sub', ignoreCase: 'true', head_limit: '10'}),
  );
  expect(grepRes.status).toBe('ok');
  expect(grepRes.content).toContain('sub/nested.ts:1:export const targetSymbol = 42;');

  const stdinRes = await f.dispatcher.invoke(
    call('write_stdin', {sessionId: f.ownedSessionId, input: 'hello\n', yield_time_ms: '500'}),
  );
  expect(stdinRes.status).toBe('ok');
  expect(f.stdinSeen).toEqual([{sessionId: f.ownedSessionId, chars: 'hello\n'}]);
});

test('security invariants: dangerouslyDisableSandbox is never coerced and repaired aliases keep all policy gates', async () => {
  const repaired = repairToolInput(
    'exec_command',
    {
      cmd: 'printf test',
      dangerouslyDisableSandbox: 'true',
      sandbox_permissions: null,
      test_auth: 'true',
    },
    execDescriptor.inputSchema,
  );
  expect(repaired).toEqual({
    cmd: 'printf test',
    dangerouslyDisableSandbox: 'true',
    sandbox_permissions: null,
    test_auth: 'true',
  });

  const f = fixture({
    sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, enabled: true, readOnly: false, allowUnsandboxed: true}),
  });
  const coercedEscape = await f.dispatcher.invoke(
    call('exec_command', {
      cmd: 'printf nope',
      dangerouslyDisableSandbox: 'true',
      justification: 'must be rejected because string boolean is never coerced',
    }),
  );
  expect(coercedEscape).toMatchObject({status: 'error', code: 'INVALID_INPUT'});
  expect(f.commandsSeen).toHaveLength(0);

  // Repaired aliases still go through approval, read-ledger, and write-boundary enforcement.
  const denying = fixture({approve: async () => 'deny'});
  expect(await denying.dispatcher.invoke(call('exec_command', {command: 'printf blocked'}))).toMatchObject({
    status: 'denied',
    code: 'DENIED',
  });
  expect(denying.commandsSeen).toHaveLength(0);

  expect(await denying.dispatcher.invoke(call('read', {file_path: '.env'}))).toMatchObject({
    status: 'denied',
    code: 'DENIED',
  });

  expect(
    await denying.dispatcher.invoke(
      call('edit', {filePath: 'sample.txt', oldString: 'alpha value', newString: 'changed'}),
    ),
  ).toMatchObject({status: 'error', code: 'READ_REQUIRED'});

  expect(
    await denying.dispatcher.invoke(call('write', {filePath: '../outside.txt', content: 'blocked'})),
  ).toMatchObject({status: 'denied', code: 'DENIED'});

  mkdirSync(join(f.root, '.git'), {recursive: true});
  expect(await f.dispatcher.invoke(call('write', {filePath: '.git/config', content: 'blocked'}))).toMatchObject({
    status: 'denied',
    code: 'DENIED',
  });
});

test('UNKNOWN_TOOL hints familiar tool names only when the target tool is available and visible', async () => {
  const withCommands = fixture();
  const bashHint = await withCommands.dispatcher.invoke(call('bash', {command: 'echo hi'}));
  expect(bashHint).toMatchObject({status: 'error', code: 'UNKNOWN_TOOL'});
  expect(bashHint.content).toContain('Use "exec_command" instead.');
  expect(withCommands.commandsSeen).toHaveLength(0);

  const viewHint = await withCommands.dispatcher.invoke(call('view_file', {path: 'sample.txt'}));
  expect(viewHint).toMatchObject({status: 'error', code: 'UNKNOWN_TOOL'});
  expect(viewHint.content).toContain('Use "read" instead.');

  const protoProbe = await withCommands.dispatcher.invoke(call('constructor', {}));
  expect(protoProbe).toMatchObject({status: 'error', code: 'UNKNOWN_TOOL'});
  expect(protoProbe.content).not.toContain('Use "');

  const denyBash: PermissionRuleSet = {allow: [], ask: [], deny: ['Bash']};
  const deniedByRule = fixture({permissionRules: () => denyBash});
  const deniedBashRes = await deniedByRule.dispatcher.invoke(call('bash', {command: 'echo hi'}));
  expect(deniedBashRes).toMatchObject({status: 'error', code: 'UNKNOWN_TOOL'});
  expect(deniedBashRes.content).not.toContain('Use "exec_command" instead.');
  expect(deniedBashRes.content).not.toContain('exec_command');

  const withoutCommands = fixture({commands: undefined});
  const noRuntimeRes = await withoutCommands.dispatcher.invoke(call('bash', {command: 'echo hi'}));
  expect(noRuntimeRes).toMatchObject({status: 'error', code: 'UNKNOWN_TOOL'});
  expect(noRuntimeRes.content).not.toContain('Use "exec_command" instead.');
  expect(noRuntimeRes.content).not.toContain('exec_command');
});

test('EDIT_NO_MATCH includes nearest matching lines with line numbers and redacts registered secrets', async () => {
  const f = fixture();
  const secretToken = 'SUPER_SECRET_MISS_HINT_TOKEN_9876';
  f.redactor.register(secretToken);
  const source = [
    'export function boot() {',
    '  return 1;',
    '}',
    '',
    `const internalSecret = '${secretToken}';`,
    'export function calculateTotal(items: number[], taxRate: number) {',
    '  const subtotal = items.reduce((acc, item) => acc + item, 0);',
    '  return subtotal * (1 + taxRate);',
    '}',
    '',
    'export const footer = true;',
  ].join('\n');
  writeFileSync(join(f.root, 'calc.ts'), source + '\n');

  const readRes = await f.dispatcher.invoke(call('read', {path: 'calc.ts'}));
  expect(readRes.status).toBe('ok');

  const editMiss = await f.dispatcher.invoke(
    call('edit', {
      path: 'calc.ts',
      old_string: '  export function calculateTotals(items: number[], taxRate: number) {\n    return subtotal;\n  }',
      new_string: '  export function calculateTotal(items: number[], taxRate: number) {\n    return 0;\n  }',
    }),
  );
  expect(editMiss).toMatchObject({status: 'error', code: 'EDIT_NO_MATCH'});
  expect(editMiss.content).toContain('Nearest matching lines in file:');
  expect(editMiss.content).toContain('L6: export function calculateTotal(items: number[], taxRate: number) {');
  expect(editMiss.content).toContain("L5: const internalSecret = '[REDACTED]';");
  expect(editMiss.content).not.toContain(secretToken);

  // Pure helper bounds: unrelated search returns undefined, long lines and byte length are capped.
  expect(buildEditMissHint(source, 'completely unrelated identifier xyzzy')).toBeUndefined();
  const longSource = Array.from({length: 12}, (_, i) => `const marker_${i} = '${'x'.repeat(260)}';`).join('\n');
  const capped = buildEditMissHint(longSource, "const marker_5 = 'typo';");
  expect(capped).toBeDefined();
  expect(capped!).toContain('…');
  expect(Buffer.byteLength(capped!, 'utf8')).toBeLessThanOrEqual(1_200);
});
