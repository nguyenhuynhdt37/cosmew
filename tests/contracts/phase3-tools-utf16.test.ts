import {afterEach, describe, expect, test} from 'bun:test';
import {existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {
  FutrynError,
  type CommandOutcome,
  type CommandRuntime,
  type CommandSandbox,
  type ToolResult,
} from '@cosmew/contracts';
import {Redactor, SessionGrants} from '@cosmew/security';
import {
  DEFAULT_SANDBOX_CONFIG,
  NativeCommandRuntime,
  ToolDispatcher,
  type ApprovalDecision,
  type ApprovalRequest,
} from '@cosmew/tools';
import {MAX_PATCH_FILE_BYTES, SecureFiles, WorkspaceRoot} from '@cosmew/workspace';
import {runRead} from '../../packages/tools/src/builtin/read';
import type {GrepWorkerRequest} from '../../packages/tools/src/builtin/grep-worker';
import type {FileHits} from '../../packages/tools/src/builtin/ripgrep';
import {createSession, finishSession, recordOutput} from '../../packages/tools/src/exec/runtime/native-session';
import {replaceText} from '../../packages/tools/src/handlers/fs/file-edit';
import {LIMITS} from '../../packages/tools/src/limits';
import {PatchError, parsePatch, updateFile} from '../../packages/tools/src/patch/parser';
import {readTextPage} from '../../packages/tools/src/reading/read-text-page';

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

function tempWorkspace(prefix = 'cosmew-p3c-') {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  cleanup.push(() => rmSync(root, {recursive: true, force: true}));
  return {root, workspace: new WorkspaceRoot(root)};
}

function makeDispatcher(
  options: {
    approve?: (request: ApprovalRequest) => Promise<ApprovalDecision> | ApprovalDecision;
    commands?: CommandRuntime;
    ripgrep?: string | null;
    withStreamRedactor?: boolean;
  } = {},
) {
  const {root, workspace} = tempWorkspace();
  const requests: ApprovalRequest[] = [];
  const redactor = new Redactor();
  const dispatcher = new ToolDispatcher({
    workspace,
    grants: new SessionGrants(),
    sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, readOnly: false, enabled: false}),
    commands: options.commands,
    ripgrep: options.ripgrep,
    sessionId: () => 'phase3c-session',
    redact: text => redactor.text(text),
    ...(options.withStreamRedactor ? {redactStream: () => redactor.scopedStream()} : {}),
    approve: async request => {
      requests.push(request);
      return options.approve ? await options.approve(request) : 'once';
    },
  });
  const call = (name: string, input: Record<string, unknown>, signal?: AbortSignal) =>
    dispatcher.invoke({id: crypto.randomUUID(), name, input}, signal);
  return {root, workspace, requests, redactor, dispatcher, call};
}

function encodeUtf16(text: string, encoding: 'utf-16le' | 'utf-16be'): Buffer {
  const payload = Buffer.from(text, 'utf16le');
  if (encoding === 'utf-16be') {
    payload.swap16();
    return Buffer.concat([Buffer.from([0xfe, 0xff]), payload]);
  }
  return Buffer.concat([Buffer.from([0xff, 0xfe]), payload]);
}

function patch(...lines: string[]): string {
  return '*** Begin Patch\n' + lines.join('\n') + '\n*** End Patch';
}

describe('1. edit OOM guard & edit-match hardening', () => {
  test('EditHandler enforces MAX_CONTENT_BYTES on replace_all and multi-byte UTF-8 expansion', async () => {
    const f = makeDispatcher();
    const target = join(f.root, 'expand.txt');
    writeFileSync(target, 'x'.repeat(2048));
    expect((await f.call('read', {path: 'expand.txt'})).status).toBe('ok');

    // Huge replace_all expansion must fail with FILE_TOO_LARGE before prompting or allocating huge strings.
    const oom = await f.call('edit', {
      path: 'expand.txt',
      old_string: 'x',
      new_string: 'y'.repeat(1024 * 1024),
      replace_all: true,
    });
    expect(oom).toMatchObject({status: 'error', code: 'FILE_TOO_LARGE'});
    expect(f.requests).toHaveLength(0);
    expect(readFileSync(target, 'utf8')).toBe('x'.repeat(2048));

    // UTF-8 byte length > 1 MiB even when UTF-16 code-unit length < 1 MiB (2 bytes per 'é').
    const multiTarget = join(f.root, 'utf8-expand.txt');
    writeFileSync(multiTarget, 'aa');
    expect((await f.call('read', {path: 'utf8-expand.txt'})).status).toBe('ok');
    const utf8Over = await f.call('edit', {
      path: 'utf8-expand.txt',
      old_string: 'a',
      new_string: 'é'.repeat(300_000),
      replace_all: true,
    });
    expect(utf8Over).toMatchObject({status: 'error', code: 'FILE_TOO_LARGE'});
    expect(f.requests).toHaveLength(0);
    expect(readFileSync(multiTarget, 'utf8')).toBe('aa');

    // WriteHandler also refuses multi-byte UTF-8 content exceeding 1 MiB.
    const writeOver = await f.call('write', {
      path: 'too-big-utf8.txt',
      content: 'é'.repeat(600_000),
    });
    expect(writeOver).toMatchObject({status: 'error', code: 'FILE_TOO_LARGE'});
    expect(existsSync(join(f.root, 'too-big-utf8.txt'))).toBe(false);
  });

  test('blockAnchor threshold (>= 0.6) rejects dissimilar blocks sharing only first/last lines', () => {
    const source = ['if (ready) {', '  computeAlphaValue(inputA, inputB);', '  publishResult(total);', '}'].join('\n');
    // Middle lines share some characters (similarity ~0.42) but represent completely different logic.
    const search = ['if (ready) {', '  deleteBetaCache(itemX, itemY);', '  resetCounter(limit);', '}'].join('\n');
    expect(() => replaceText(source, {old_string: search, new_string: 'if (ready) {\n  noop();\n}'})).toThrow(
      expect.objectContaining({code: 'EDIT_NO_MATCH'}),
    );
  });

  test('trim substring fallback refuses matching inside identifiers/words while preserving word boundaries', () => {
    for (const [source, oldString] of [
      ['const foobar = 1;\n', '  foo'],
      ['const barfoo = 1;\n', 'foo  '],
      ['const foo_bar = 1;\n', '  foo'],
      ['const foo123 = 1;\n', '  foo'],
      ['const cafés = 1;\n', '  café'],
    ] as const) {
      expect(() => replaceText(source, {old_string: oldString, new_string: '  rep'})).toThrow(
        expect.objectContaining({code: 'EDIT_NO_MATCH'}),
      );
    }

    // When both "foobar" and a whole-word "foo" exist, only the whole-word token matches.
    expect(replaceText('const foobar = 1;\nconst x = foo;\n', {old_string: '  foo', new_string: '  baz'})).toBe(
      'const foobar = 1;\nconst x = baz;\n',
    );
  });
});

describe('2. apply_patch input/output bounds & fuzzy ambiguity detection', () => {
  test('ApplyPatchHandler caps patch input size and rejects Add/Update outputs exceeding 1 MiB UTF-8', async () => {
    const f = makeDispatcher();

    // Oversized patch input (> 4 MiB) is rejected at schema validation without prompting.
    const hugeInput = patch('*** Add File: huge.txt', '+' + 'a'.repeat(4 * 1024 * 1024 + 64));
    expect(await f.call('apply_patch', {patch: hugeInput})).toMatchObject({status: 'error', code: 'INVALID_INPUT'});

    // Add File exceeding 1 MiB UTF-8 (multi-byte characters under 1M code units) fails with FILE_TOO_LARGE.
    const bigAdd = patch('*** Add File: big-add.txt', '+' + 'é'.repeat(600_000));
    expect(await f.call('apply_patch', {patch: bigAdd})).toMatchObject({status: 'error', code: 'FILE_TOO_LARGE'});
    expect(existsSync(join(f.root, 'big-add.txt'))).toBe(false);

    // Update File expanding a small file beyond 1 MiB UTF-8 fails with FILE_TOO_LARGE before writing.
    const target = join(f.root, 'grow.txt');
    writeFileSync(target, 'seed\n');
    const bigUpdate = patch('*** Update File: grow.txt', '@@', '-seed', '+' + 'é'.repeat(600_000));
    expect(await f.call('apply_patch', {patch: bigUpdate})).toMatchObject({status: 'error', code: 'FILE_TOO_LARGE'});
    expect(readFileSync(target, 'utf8')).toBe('seed\n');
    expect(f.requests).toHaveLength(0);
  });

  test('seek() rejects ambiguous fuzzy matches (trimEnd, trim, unicode) while preserving sequential exact hunks', () => {
    // Multiple fuzzy trim matches -> must throw ambiguous PATCH_MISMATCH rather than patching the first.
    const dupTrim = '  alpha()\nmiddle\n    alpha()\n';
    const trimPatch = parsePatch(patch('*** Update File: a.ts', '@@', '-alpha()', '+beta()'))[0]!;
    if (trimPatch.kind !== 'update') throw new Error('expected update');
    expect(() => updateFile(dupTrim, trimPatch.chunks, 'a.ts')).toThrow(PatchError);
    expect(() => updateFile(dupTrim, trimPatch.chunks, 'a.ts')).toThrow(
      expect.objectContaining({code: 'PATCH_MISMATCH', message: expect.stringContaining('ambiguous')}),
    );

    // Multiple fuzzy trimEnd matches -> ambiguous PATCH_MISMATCH.
    const dupTrailing = 'item  \nother\nitem \t\n';
    const trailingPatch = parsePatch(patch('*** Update File: b.ts', '@@', '-item', '+changed'))[0]!;
    if (trailingPatch.kind !== 'update') throw new Error('expected update');
    expect(() => updateFile(dupTrailing, trailingPatch.chunks, 'b.ts')).toThrow(
      expect.objectContaining({code: 'PATCH_MISMATCH', message: expect.stringContaining('ambiguous')}),
    );

    // Multiple fuzzy unicode-normalized matches -> ambiguous PATCH_MISMATCH.
    const dupUnicode = 'say \u201chi\u201d\nkeep\nsay \u201chi\u201d\n';
    const unicodePatch = parsePatch(patch('*** Update File: c.ts', '@@', '-say "hi"', '+say "bye"'))[0]!;
    if (unicodePatch.kind !== 'update') throw new Error('expected update');
    expect(() => updateFile(dupUnicode, unicodePatch.chunks, 'c.ts')).toThrow(
      expect.objectContaining({code: 'PATCH_MISMATCH', message: expect.stringContaining('ambiguous')}),
    );

    // Unique fuzzy match still succeeds.
    expect(updateFile('  alpha()\nmiddle\n', trimPatch.chunks, 'a.ts')).toBe('beta()\nmiddle\n');

    // Exact sequential hunks on duplicate lines still patch sequentially from cursor.
    const seqPatch = parsePatch(patch('*** Update File: d.ts', '@@', '-dup', '+first', '@@', '-dup', '+second'))[0]!;
    if (seqPatch.kind !== 'update') throw new Error('expected update');
    expect(updateFile('dup\nmid\ndup\n', seqPatch.chunks, 'd.ts')).toBe('first\nmid\nsecond\n');
  });
});

describe('3. write_stdin ended-session check', () => {
  test.skipIf(process.platform === 'win32')(
    'ended NativeCommandRuntime session refuses non-empty input/signal without prompting while allowing final poll',
    async () => {
      const {root, workspace} = tempWorkspace('cosmew-stdin-ended-');
      const runtime = new NativeCommandRuntime({workspaceRoot: root});
      cleanup.push(() => runtime.shutdown());

      const prompts: ApprovalRequest[] = [];
      const dispatcher = new ToolDispatcher({
        workspace,
        grants: new SessionGrants(),
        commands: runtime,
        sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, enabled: false}),
        sessionId: () => 'owner-session',
        redact: s => s,
        approve: async request => {
          prompts.push(request);
          return 'once';
        },
      });
      const invoke = (name: string, input: Record<string, unknown>) =>
        dispatcher.invoke({id: crypto.randomUUID(), name, input});

      // Start a command that yields immediately and exits shortly afterward while still unpolled.
      const launched = await invoke('exec_command', {
        cmd: 'sleep 0.35; echo FINISHED_OUTPUT',
        yield_time_ms: 250,
      });
      const sessionId = launched.sessionId!;
      expect(sessionId).toBeDefined();
      expect(prompts).toHaveLength(1);

      // Wait until the background process ends, before anyone polls write_stdin.
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        if (runtime.session(sessionId)?.ended) break;
        await Bun.sleep(25);
      }
      expect(runtime.session(sessionId)?.ended).toBe(true);

      // Sending chars or a signal to the ended session must NOT prompt and must return typed SESSION_ENDED.
      const writeResult = await invoke('write_stdin', {session_id: sessionId, chars: 'too late\n'});
      expect(writeResult).toMatchObject({status: 'error', code: 'SESSION_ENDED'});
      const sigResult = await invoke('write_stdin', {session_id: sessionId, signal: 'SIGINT'});
      expect(sigResult).toMatchObject({status: 'error', code: 'SESSION_ENDED'});
      expect(prompts).toHaveLength(1);

      // Polling with empty chars still collects the buffered output and exit code without prompting.
      const polled = await invoke('write_stdin', {session_id: sessionId, chars: ''});
      expect(polled.status).toBe('ok');
      expect(polled.exitCode).toBe(0);
      expect(polled.content).toContain('FINISHED_OUTPUT');
      expect(prompts).toHaveLength(1);
    },
  );

  test('TOCTOU: session ending while awaiting stdin approval returns SESSION_ENDED instead of EXECUTION_FAILED', async () => {
    const id = crypto.randomUUID();
    let ended = false;
    const {root, workspace} = tempWorkspace('cosmew-stdin-race-');
    const sandbox: CommandSandbox = {mode: 'danger-full-access', network: true, unsandboxed: true};
    const runtime: CommandRuntime = {
      id: 'race-runtime',
      label: 'race test runtime',
      availability: () => ({ok: true}),
      capabilities: () => ({
        modes: ['read-only', 'workspace-write', 'danger-full-access'],
        network: true,
        tty: false,
        unsandboxed: true,
        shells: ['bash'],
        tools: [],
      }),
      run: async (): Promise<CommandOutcome> => ({
        kind: 'running',
        sessionId: id,
        exitCode: null,
        signal: null,
        output: '',
        omittedBytes: 0,
        durationMs: 1,
      }),
      session: key =>
        key === id
          ? ({cwd: root, command: 'cat', tty: false, sandbox, ended} as ReturnType<
              NonNullable<CommandRuntime['session']>
            >)
          : undefined,
      writeStdin: async () => {
        throw new FutrynError('POLICY');
      },
    };
    const dispatcher = new ToolDispatcher({
      workspace,
      grants: new SessionGrants(),
      commands: runtime,
      sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, enabled: false}),
      redact: s => s,
      approve: async () => {
        ended = true;
        return 'once';
      },
    });
    const res = await dispatcher.invoke({
      id: crypto.randomUUID(),
      name: 'write_stdin',
      input: {session_id: id, chars: 'hello\n'},
    });
    expect(res).toMatchObject({status: 'error', code: 'SESSION_ENDED'});
  });
});

describe('4. exec_command non-TTY budget, UTF-8 tail & timer hygiene', () => {
  test('non-TTY recordOutput and finishSession enforce stdout budget independently of stderr budget', () => {
    const seen: {stream: string; text: string}[] = [];
    const session = createSession(
      {
        command: 'echo test',
        cwd: tmpdir(),
        timeoutMs: 5000,
        maxOutputBytes: 11, // non-TTY: stdoutBudget = ceil(11/2) = 6, stderrBudget = floor(11/2) = 5
        tty: false,
        onOutput: chunk => seen.push(chunk),
      },
      {mode: 'read-only', network: false},
    );
    expect(session.budgets).toEqual({stdout: 6, stderr: 5});

    recordOutput(session, 'stdout', Buffer.from('1234567890', 'utf8'));
    recordOutput(session, 'stderr', Buffer.from('abcdefghij', 'utf8'));
    finishSession(session);

    const stdoutText = seen
      .filter(c => c.stream === 'stdout')
      .map(c => c.text)
      .join('');
    const stderrText = seen
      .filter(c => c.stream === 'stderr')
      .map(c => c.text)
      .join('');
    expect(stdoutText).toBe('123456');
    expect(stderrText).toBe('abcde');
  });

  test('recordOutput advances past leading UTF-8 continuation bytes when slicing >8 KiB chunks for taskTail', () => {
    const session = createSession(
      {command: 'echo utf8', cwd: tmpdir(), timeoutMs: 5000, maxOutputBytes: 65_536, tty: false},
      {mode: 'read-only', network: false},
    );

    // 3-byte Vietnamese char 'ệ' (E1 BB 87): 3000 * 3 = 9000 bytes; 9000 - 8192 = 808 (808 % 3 === 1, mid-char!).
    const viChunk = Buffer.from('ệ'.repeat(3000), 'utf8');
    expect((viChunk.length - 8192) % 3).toBe(1);
    recordOutput(session, 'stdout', viChunk);
    expect(session.taskTail).not.toContain('\uFFFD');
    expect(session.taskTail.startsWith('ệ')).toBe(true);
    expect(session.taskTail.endsWith('ệ')).toBe(true);

    // 4-byte emoji '🚀' (F0 9F 9A 80) followed by 1 ASCII byte so length - 8192 lands on continuation byte 0x9F.
    const emojiChunk = Buffer.concat([Buffer.from('🚀'.repeat(2500), 'utf8'), Buffer.from('A')]);
    expect(emojiChunk[emojiChunk.length - 8192]! & 0xc0).toBe(0x80);
    recordOutput(session, 'stdout', emojiChunk);
    expect(session.taskTail).not.toContain('\uFFFD');
    expect(session.taskTail).not.toMatch(/^[\uDC00-\uDFFF]/);
    expect(session.taskTail.endsWith('🚀A')).toBe(true);

    // Small chunks (<= 8192 bytes) split across a multibyte UTF-8 sequence must still reassemble cleanly.
    const splitSession = createSession(
      {command: 'echo split', cwd: tmpdir(), timeoutMs: 5000, maxOutputBytes: 65_536, tty: false},
      {mode: 'read-only', network: false},
    );
    const rocket = Buffer.from('🚀', 'utf8');
    recordOutput(splitSession, 'stdout', rocket.subarray(0, 2));
    recordOutput(splitSession, 'stdout', rocket.subarray(2));
    finishSession(splitSession);
    expect(splitSession.taskTail).toBe('🚀');
  });

  test.skipIf(process.platform === 'win32')(
    'NativeCommandRuntime unrefs lease timers and clears STOP_TIMEOUT_MS so process exits promptly',
    () => {
      const {root} = tempWorkspace('cosmew-timer-hygiene-');
      const nativeModuleUrl = pathToFileURL(
        join(import.meta.dir, '../../packages/tools/src/exec/runtime/native.ts'),
      ).href;
      const script = `
        import {NativeCommandRuntime} from ${JSON.stringify(nativeModuleUrl)};
        const runtime = new NativeCommandRuntime({workspaceRoot: ${JSON.stringify(root)}});
        const started = await runtime.run({
          command: 'exec /bin/sleep 30',
          cwd: ${JSON.stringify(root)},
          timeoutMs: 60_000,
          maxOutputBytes: 16_384,
          yieldTimeMs: 250,
          sandbox: {mode: 'danger-full-access', network: true, unsandboxed: true},
        });
        if (!started.sessionId) process.exit(2);
        await runtime.writeStdin(started.sessionId, '', 250, undefined, 'SIGTERM');
        // Deliberately do not call process.exit(): leaked lease (60s) or STOP_TIMEOUT_MS (4s) would stall exit.
      `;
      const t0 = Date.now();
      const child = Bun.spawnSync([process.execPath, '-e', script], {timeout: 10_000});
      const elapsed = Date.now() - t0;
      expect({exitCode: child.exitCode, stderr: child.stderr.toString()}).toEqual({exitCode: 0, stderr: ''});
      // Must finish well before STOP_TIMEOUT_MS (4000ms) and nowhere near the 60s lease.
      expect(elapsed).toBeLessThan(2800);
    },
    15_000,
  );
});

describe('5. read-cursor CRLF chunk boundary, read-text-page column chunks & grep-worker multiline bound', () => {
  const cursorFooter = /\n\n\[continue line \d+ with read cursor ([\da-f-]+)\]$/;
  const cursorOf = (result: ToolResult) => cursorFooter.exec(result.content)?.[1];

  test('ReadCursor handles CRLF split across the 8 KiB chunk boundary without stray CR or phantom blank lines', async () => {
    const f = makeDispatcher({withStreamRedactor: true});
    const target = join(f.root, 'crlf-boundary.txt');

    // Arrange line 2 to be exactly LIMITS.lineChars (2000) chars with '\r' at byte 8191 and '\n' at byte 8192.
    const line1 = 'p'.repeat(8192 - 1 - LIMITS.lineChars - 1) + '\n'; // length = 6191
    const line2 = 'a'.repeat(LIMITS.lineChars); // bytes 6191..8190, followed by '\r' at 8191 and '\n' at 8192
    // Also place a standalone '\r' before CRLF split across the next 8 KiB boundary.
    const line3 = 'line-3-after-crlf';
    const padding = '\n' + 'z'.repeat(8 * 1024 * 1024);
    const content = line1 + line2 + '\r\n' + line3 + padding;
    expect(Buffer.byteLength(line1 + line2 + '\r')).toBe(8192);
    writeFileSync(target, content);

    let result = await f.call('read', {path: 'crlf-boundary.txt', offset: 2, limit: 2});
    const rows: string[] = [];
    for (let step = 0; step < 5; step++) {
      expect(result.status).toBe('ok');
      const body = result.content.replace(cursorFooter, '');
      if (body) rows.push(...body.split('\n'));
      const next = cursorOf(result);
      if (!next || rows.some(r => r.startsWith('3\t'))) break;
      result = await f.call('read', {path: 'crlf-boundary.txt', cursor: next});
    }

    // Must contain exactly line 2 (no trailing '\r', no extra empty "2\t" row) and line 3.
    expect(rows).toEqual([`2\t${line2}`, `3\t${line3}`]);
    expect(rows.join('\n')).not.toContain('\r');

    // Also test a 4000-char line with '\r' at byte 8191 and '\n' at byte 8192 via column:1 paging.
    const line1b = 'p'.repeat(8192 - 1 - 4000 - 1) + '\n';
    const line2b = 'b'.repeat(4000);
    expect(Buffer.byteLength(line1b + line2b + '\r')).toBe(8192);
    writeFileSync(target, line1b + line2b + '\r\nnext-line\n' + 'z'.repeat(8 * 1024 * 1024));

    const pieces: string[] = [];
    let colRes = await f.call('read', {path: 'crlf-boundary.txt', offset: 2, column: 1});
    for (let step = 0; step < 6; step++) {
      expect(colRes.status).toBe('ok');
      const body = colRes.content.replace(cursorFooter, '');
      expect(body).toStartWith('2\t');
      const piece = body.slice(2);
      expect(piece.length).toBeGreaterThan(0);
      pieces.push(piece);
      const next = cursorOf(colRes);
      if (!next) break;
      colRes = await f.call('read', {path: 'crlf-boundary.txt', cursor: next});
    }
    expect(pieces.join('')).toBe(line2b);
  });

  test('readTextPage column mode reads chunk-by-chunk across >64 KiB lines, redacts secrets, and enforces 8 MiB cap', () => {
    const {root, workspace} = tempWorkspace('cosmew-column-chunk-');
    const target = join(root, 'wide.txt');
    const longLine = 'A'.repeat(70_000) + 'SECRET_TOKEN_XYZ' + 'B'.repeat(70_000);
    writeFileSync(target, `short\r\n${longLine}\r\nthird\r\n`);
    const file = workspace.resolve('wide.txt');
    const redact = (text: string) => text.replaceAll('SECRET_TOKEN_XYZ', '[REDACTED]');

    // Reading a short line works cleanly.
    const shortRes = readTextPage(workspace, file, {path: 'wide.txt', offset: 1, column: 1}, redact);
    expect(shortRes).toEqual({ok: true, content: '1\tshort', truncated: false});

    // Reading the >64 KiB line across chunks redacts properly and strips CRLF.
    const midRes = readTextPage(workspace, file, {path: 'wide.txt', offset: 2, column: 69_995}, redact);
    expect(midRes).toMatchObject({ok: true, truncated: true});
    if (!midRes || 'outcome' in midRes || !midRes.ok) throw new Error('expected column outcome');
    expect(midRes.content).toContain('AAAAAA[REDACTED]BBBB');
    expect(midRes.content).not.toContain('SECRET_TOKEN_XYZ');

    const tailRes = readTextPage(workspace, file, {path: 'wide.txt', offset: 2, column: 140_005}, redact);
    expect(tailRes).toEqual({ok: true, content: '2\tBBBBBB', truncated: false});

    // A line exceeding 8 MiB fails cleanly with FILE_TOO_LARGE.
    const tooWide = join(root, 'too-wide.txt');
    writeFileSync(tooWide, 'x'.repeat(LIMITS.readFileBytes + 10) + '\n');
    const tooWideRes = readTextPage(
      workspace,
      workspace.resolve('too-wide.txt'),
      {path: 'too-wide.txt', offset: 1, column: 1},
      redact,
    );
    expect(tooWideRes).toMatchObject({ok: false, code: 'FILE_TOO_LARGE'});
  });

  test('grep-worker multiline loop enforces maxLines strictly inside a single wide match', async () => {
    const {root} = tempWorkspace('cosmew-grep-multi-');
    const lines = ['BEGIN', ...Array.from({length: 40}, (_, i) => `row-${i + 1}`), 'END'];
    writeFileSync(join(root, 'multi.txt'), lines.join('\n') + '\n');

    const workerUrl = new URL('../../packages/tools/src/builtin/grep-worker.ts', import.meta.url).href;
    const response = await new Promise<{hits: FileHits[]; skippedSecret: number}>((resolve, reject) => {
      const worker = new Worker(workerUrl);
      worker.onmessage = event => {
        worker.terminate();
        resolve(event.data);
      };
      worker.onerror = err => {
        worker.terminate();
        reject(err);
      };
      const req: GrepWorkerRequest = {
        root,
        files: ['multi.txt'],
        pattern: 'BEGIN[\\s\\S]*END',
        multiline: true,
        mode: 'content',
        maxLines: 3,
      };
      worker.postMessage(req);
    });

    expect(response.hits).toHaveLength(1);
    expect(response.hits[0]!.count).toBe(1);
    expect(response.hits[0]!.lines).toHaveLength(3);
    expect(response.hits[0]!.lines.map(l => l.line)).toEqual([1, 2, 3]);
  });
});

describe('6. UTF-16LE and UTF-16BE BOM support across read, edit, multiedit, apply_patch & SecureFiles', () => {
  for (const encoding of ['utf-16le', 'utf-16be'] as const) {
    const expectedBom = encoding === 'utf-16le' ? [0xff, 0xfe] : [0xfe, 0xff];

    test(`${encoding}: read -> edit -> consecutive edit -> multiedit -> apply_patch preserve BOM & encoding`, async () => {
      const f = makeDispatcher({withStreamRedactor: true});
      const name = `sample-${encoding}.txt`;
      const target = join(f.root, name);
      const initial = 'Xin chào thế giới 🌍\r\nalpha = 1\r\nbeta = 2\r\n';
      writeFileSync(target, encodeUtf16(initial, encoding));

      // 1. Direct runRead and full dispatcher read (readTextPage path) both decode cleanly.
      const direct = runRead(f.workspace, f.workspace.resolve(name), {path: name});
      expect(direct.ok).toBe(true);
      if (!direct.ok) throw new Error(direct.code);
      expect(direct.content).toBe('1\tXin chào thế giới 🌍\n2\talpha = 1\n3\tbeta = 2');

      const readRes = await f.call('read', {path: name});
      expect(readRes.status).toBe('ok');
      expect(readRes.content).toBe('1\tXin chào thế giới 🌍\n2\talpha = 1\n3\tbeta = 2');

      // Column read on UTF-16 works too.
      const colRes = await f.call('read', {path: name, offset: 1, column: 5});
      expect(colRes.status).toBe('ok');
      expect(colRes.content).toBe('1\tchào thế giới 🌍');

      // 2. edit succeeds using freshness recorded by read and preserves BOM + encoding + CRLF.
      const edit1 = await f.call('edit', {path: name, old_string: 'alpha = 1', new_string: 'alpha = 10'});
      expect(edit1.status).toBe('ok');
      const diskAfterEdit1 = readFileSync(target);
      expect([diskAfterEdit1[0], diskAfterEdit1[1]]).toEqual(expectedBom);
      expect(diskAfterEdit1.toString('hex')).toBe(
        encodeUtf16('Xin chào thế giới 🌍\r\nalpha = 10\r\nbeta = 2\r\n', encoding).toString('hex'),
      );

      // 3. Consecutive edit works without rereading (ReadLedger matches decoded snapshot hash).
      const edit2 = await f.call('edit', {path: name, old_string: 'beta = 2', new_string: 'beta = 20'});
      expect(edit2.status).toBe('ok');
      expect(readFileSync(target).toString('hex')).toBe(
        encodeUtf16('Xin chào thế giới 🌍\r\nalpha = 10\r\nbeta = 20\r\n', encoding).toString('hex'),
      );

      // 4. multiedit preserves UTF-16 BOM & encoding.
      const multi = await f.call('multiedit', {
        path: name,
        edits: [
          {old_string: 'alpha = 10', new_string: 'alpha = 100'},
          {old_string: 'beta = 20', new_string: 'beta = 200'},
        ],
      });
      expect(multi.status).toBe('ok');
      expect(readFileSync(target).toString('hex')).toBe(
        encodeUtf16('Xin chào thế giới 🌍\r\nalpha = 100\r\nbeta = 200\r\n', encoding).toString('hex'),
      );

      // 5. apply_patch preserves UTF-16 BOM & encoding.
      const patched = await f.call('apply_patch', {
        patch: patch(`*** Update File: ${name}`, '@@', '-alpha = 100', '+alpha = 999'),
      });
      expect(patched.status).toBe('ok');
      const diskAfterPatch = readFileSync(target);
      expect([diskAfterPatch[0], diskAfterPatch[1]]).toEqual(expectedBom);
      expect(diskAfterPatch.toString('hex')).toBe(
        encodeUtf16('Xin chào thế giới 🌍\r\nalpha = 999\r\nbeta = 200\r\n', encoding).toString('hex'),
      );
    });

    test(`${encoding}: SecureFiles snapshot records encoding, detects encoding swap on revalidate, handles empty BOM`, () => {
      const {root, workspace} = tempWorkspace(`cosmew-sf-${encoding}-`);
      const files = new SecureFiles(workspace);
      const target = join(root, 'doc.txt');

      // Empty file containing only the 2-byte BOM.
      writeFileSync(target, Buffer.from(expectedBom));
      const emptySnap = files.snapshot('doc.txt');
      expect(emptySnap.content).toBe('');
      expect(emptySnap.encoding).toBe(encoding);
      files.apply(emptySnap, 'hello\n');
      expect(readFileSync(target).toString('hex')).toBe(encodeUtf16('hello\n', encoding).toString('hex'));

      // Revalidate detects external encoding change from UTF-16 to UTF-8 even for identical text.
      const snap = files.snapshot('doc.txt');
      expect(snap.encoding).toBe(encoding);
      writeFileSync(target, 'hello\n', 'utf8');
      expect(() => files.revalidate(snap)).toThrow(expect.objectContaining({code: 'STALE_CONTENT'}));
    });
  }

  test('ReadCursor pages >8 MiB UTF-16LE and UTF-16BE BOM files cleanly', async () => {
    const f = makeDispatcher({withStreamRedactor: true});
    const filler = 'một dòng tiếng Việt 🌍\r\n'.repeat(180_000);
    for (const encoding of ['utf-16le', 'utf-16be'] as const) {
      const name = `cursor-${encoding}.txt`;
      const encoded = encodeUtf16(`head-1\r\nhead-2\r\n${filler}tail\r\n`, encoding);
      expect(encoded.byteLength).toBeGreaterThan(8 * 1024 * 1024);
      writeFileSync(join(f.root, name), encoded);
      const first = await f.call('read', {path: name, offset: 1, limit: 2});
      expect(first.status).toBe('ok');
      expect(first.content).toStartWith('1\thead-1\n2\thead-2\n\n[continue line 3 with read cursor ');
    }
  });

  test('invalid UTF-16 / UTF-32LE / binary files remain rejected by both read and SecureFiles', async () => {
    const f = makeDispatcher();
    const files = new SecureFiles(f.workspace);
    const cases: [string, Buffer][] = [
      ['utf32le.bin', Buffer.from([0xff, 0xfe, 0x00, 0x00, 0x41, 0x00, 0x00, 0x00])],
      ['odd-utf16le.bin', Buffer.from([0xff, 0xfe, 0x41, 0x00, 0x42])],
      ['odd-utf16be.bin', Buffer.from([0xfe, 0xff, 0x00, 0x41, 0x00])],
      ['lone-surrogate-le.bin', Buffer.from([0xff, 0xfe, 0x00, 0xd8, 0x41, 0x00])],
      ['lone-surrogate-be.bin', Buffer.from([0xfe, 0xff, 0xd8, 0x00, 0x00, 0x41])],
      ['nul-inside-utf16le.bin', Buffer.from([0xff, 0xfe, 0x41, 0x00, 0x00, 0x00, 0x42, 0x00])],
      ['plain-binary.bin', Buffer.from([0x01, 0x00, 0x02, 0x03])],
    ];
    for (const [name, bytes] of cases) {
      writeFileSync(join(f.root, name), bytes);
      expect(await f.call('read', {path: name})).toMatchObject({status: 'error', code: 'BINARY_FILE'});
      expect(runRead(f.workspace, f.workspace.resolve(name), {path: name})).toEqual({ok: false, code: 'BINARY_FILE'});
      expect(() => files.snapshot(name)).toThrow(expect.objectContaining({code: 'UNSUPPORTED_FILE'}));
    }

    // Standard UTF-8 files retain unchanged snapshot encoding behavior (encoding omitted).
    writeFileSync(join(f.root, 'plain.txt'), 'plain utf8\n', 'utf8');
    const utf8Snap = files.snapshot('plain.txt');
    expect(utf8Snap.encoding).toBeUndefined();
    expect(utf8Snap.content).toBe('plain utf8\n');
    expect(MAX_PATCH_FILE_BYTES).toBe(1024 * 1024);
  });
});
