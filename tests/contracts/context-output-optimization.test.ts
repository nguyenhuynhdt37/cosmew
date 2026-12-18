import {expect, test} from 'bun:test';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {ArchivedToolOutput, Message, ToolOutputArchive} from '@cosmew/contracts';
import {SessionGrants} from '@cosmew/security';
import {ToolDispatcher} from '@cosmew/tools';
import {WorkspaceRoot} from '@cosmew/workspace';
import {buildProjectedHistoryState} from '../../packages/core/src/agent/projector/projection-policy';
import {TokenBudgetAccountant} from '../../packages/core/src/agent/projector/token-accounting';
import {ToolOutputProjections} from '../../packages/core/src/agent/projector/tool-output-projections';
import {planCachePrune, type CachePrunePolicy} from '../../packages/core/src/context/cache-pruning';
import {formatGrep} from '../../packages/tools/src/builtin/search';
import {LIMITS} from '../../packages/tools/src/limits';
import {foldCommandOutput} from '../../packages/tools/src/output/output-folding';

const archiveId = 'dde421be-d614-452c-9c56-5fdca60dce42';
const archiveId2 = '2f227848-e5e7-4475-bfcf-c7fb4a17e76c';
const archiveRef = (id: string) => `[tool_output output_id=${id}; use tool_output to retrieve archived evidence]`;

function memoryArchive(): ToolOutputArchive {
  const entries = new Map<string, ArchivedToolOutput>();
  return {
    put(scope, input) {
      const outputId = crypto.randomUUID();
      entries.set(`${scope.workspace}\0${scope.session}\0${outputId}`, {
        ...input,
        outputId,
      });
      return outputId;
    },
    get(scope, id: string) {
      return entries.get(`${scope.workspace}\0${scope.session}\0${id}`);
    },
  };
}

test('warm KV-cache never triggers cache_savings; absent cache uses legacy and expired/pressure still prune', () => {
  const oldMsg: Message = {
    role: 'tool',
    toolCallId: 'old-read',
    toolName: 'read',
    content: 'a'.repeat(45_000) + '\n\n' + archiveRef(archiveId),
  };
  const midMsg: Message = {
    role: 'tool',
    toolCallId: 'mid-read',
    toolName: 'read',
    content: 'b'.repeat(100_000) + '\n\n' + archiveRef(archiveId2),
  };
  const recentUser: Message = {role: 'user', content: 'Continue'};
  const lookup = (message: Message) => {
    for (const id of [archiveId, archiveId2]) {
      if (message.content.endsWith(archiveRef(id))) return id;
    }
    return undefined;
  };
  const policy: CachePrunePolicy = {
    economics: {readRate: 0.1, writeRate: 1, ttlMs: 300_000},
    usableWindow: 200_000,
    inputTokens: 129_352, // 64.7% — tái hiện đúng trạng thái vòng 39–40 bài Vite 200k.
    previousInputTokens: 129_352,
    elapsedMs: 12_000,
    remainingRounds: 60,
    unchangedPrefixTokens: () => 20_000,
    archiveId: lookup,
  };

  // Cache đang sống và dưới 78%: giữ nguyên 100% tiền tố kể cả khi remainingRounds cao hoặc readRate = 0.5.
  expect(planCachePrune([oldMsg, midMsg, recentUser], policy)).toBeUndefined();
  expect(
    planCachePrune([oldMsg, midMsg, recentUser], {...policy, economics: {readRate: 0.5, writeRate: 1}}),
  ).toBeUndefined();
  expect(planCachePrune([oldMsg, midMsg, recentUser], {...policy, inputTokens: 155_999})).toBeUndefined();

  // Chạm van an toàn window_pressure >= 78% (156k / 200k): tỉa bắt buộc.
  expect(planCachePrune([oldMsg, midMsg, recentUser], {...policy, inputTokens: 156_000})?.trigger).toBe(
    'window_pressure',
  );

  // Cache hết TTL (>= 5 phút) ở >= 50% cửa sổ: tỉa miễn phí theo cache_expired.
  expect(planCachePrune([oldMsg, midMsg, recentUser], {...policy, elapsedMs: 300_000})?.trigger).toBe('cache_expired');

  // Khi cacheState === 'absent' (model không có KV-cache), applyCachePrune vẫn dùng nhánh legacy kể cả nếu có economics.
  const accountant = new TokenBudgetAccountant();
  accountant.initializeLimits(200_000, undefined);
  const source: Message[] = [
    {role: 'user', content: 'Inspect repo'},
    {role: 'assistant', content: '', toolCalls: [{id: 'c1', name: 'read', input: {path: 'a.ts'}}]},
    {role: 'tool', toolCallId: 'c1', toolName: 'read', content: 'ế'.repeat(22_000) + '\n\n' + archiveRef(archiveId)},
    {role: 'assistant', content: '', toolCalls: [{id: 'c2', name: 'read', input: {path: 'b.ts'}}]},
    {role: 'tool', toolCallId: 'c2', toolName: 'read', content: 'ớ'.repeat(42_000) + '\n\n' + archiveRef(archiveId2)},
    {role: 'assistant', content: '', toolCalls: [{id: 'c3', name: 'read', input: {path: 'c.ts'}}]},
    {role: 'tool', toolCallId: 'c3', toolName: 'read', content: 'tiny'},
  ];
  const projected = buildProjectedHistoryState(undefined, undefined, source, 0);
  const projections = new ToolOutputProjections({
    flags: {cacheAwarePrune: true},
    budget: {},
    tools: {executed: 3},
  } as unknown as ConstructorParameters<typeof ToolOutputProjections>[0]);
  const absentRes = projections.applyCachePrune({
    source,
    projected,
    exactPrefixLength: 0,
    round: 4,
    withdrawTools: false,
    cacheState: 'absent',
    previousSample: {
      replay: {accountId: 'acc', modelId: 'local', replayReasoning: false},
      cacheKey: 'k',
      sampledAt: Date.now() - 1_000,
      inputTokens: 70_000,
      estimate: projected.tokens,
    },
    economics: {readRate: 0.1, writeRate: 1},
    offeredTokens: 0,
    initialGuidanceTokens: 0,
    safeArchiveId: lookup,
    pinned: undefined,
    accountant,
    updateProjection: (raw, prefixLen) => buildProjectedHistoryState(undefined, undefined, raw, prefixLen),
  });
  expect(absentRes.pruning?.trigger).toBe('legacy');
});

test('foldCommandOutput folds passing Vitest lines containing diagnostic words while preserving real failures', () => {
  const passLines = Array.from({length: 40}, (_, i) => {
    if (i % 5 === 0) return `     ✓ throws SyntaxError on invalid error case #${i} 2ms`;
    if (i % 5 === 1) return `     ✓ warns on deprecated option #${i} 1ms`;
    if (i % 5 === 2) return `     ✓ fails gracefully when exception occurs #${i} 3ms`;
    return `     ✓ resolves module path #${i} 1ms`;
  });
  const transcript = [
    ' RUN  v5.1.2 /workspace',
    '',
    ' ✓ packages/vite/src/node/__tests__/plugins/css.spec.ts (40 tests) 420ms',
    ...passLines,
    ' ❯ packages/vite/src/node/__tests__/utils.spec.ts (2 tests | 1 failed) 18ms',
    '   × injectQuery preserves hash-only postfix 4ms',
    'AssertionError: expected "/a?t=1" to be "/a?t=1#hash"',
    '    at packages/vite/src/node/__tests__/utils.spec.ts:346:10',
    'Test Files  1 failed | 1 passed (2)',
    '     Tests  1 failed | 41 passed (42)',
  ].join('\n');

  for (const cmd of [
    'pnpm run test-unit',
    'pnpm vitest run packages/vite/src/node/__tests__/utils.spec.ts',
    'pnpm --filter vite test-unit',
    'vitest run packages/vite',
    'pnpm --filter vite run build && pnpm --filter vite run typecheck && pnpm --filter vite run test-unit',
  ]) {
    const folded = foldCommandOutput(transcript, cmd, 32_000, true);
    // Phải gấp sạch các dòng ✓ PASS (kể cả những dòng có "error"/"warn"/"deprecated"/"exception").
    expect(folded.summary.some(item => typeof item === 'string' && item.includes('routine lines'))).toBe(true);
    expect(folded.body).not.toContain('throws SyntaxError on invalid error case #0');
    expect(folded.body).not.toContain('warns on deprecated option #1');
    // Bảo toàn 100% lỗi thật, stack trace và dòng tổng kết.
    expect(folded.body).toContain('× injectQuery preserves hash-only postfix');
    expect(folded.body).toContain('AssertionError: expected "/a?t=1" to be "/a?t=1#hash"');
    expect(folded.body).toContain('at packages/vite/src/node/__tests__/utils.spec.ts:346:10');
    expect(folded.body).toContain('Test Files  1 failed | 1 passed (2)');
  }

  // Biên an toàn: lệnh chứa pipe, redirect, `;`, `||` hoặc subshell không kích hoạt noiseMatcher.
  for (const unsafeCmd of [
    'pnpm run test-unit | cat',
    'pnpm run test-unit; echo done',
    'pnpm run test-unit > /tmp/out.txt',
    'pnpm run build || pnpm run test-unit',
    'pnpm run build && echo $(pwd) && pnpm run test-unit',
  ]) {
    const res = foldCommandOutput(transcript, unsafeCmd, 32_000, true);
    expect(res.summary.some(item => typeof item === 'string' && item.includes('routine lines'))).toBe(false);
  }

  // Biên an toàn: lệnh test fail nhưng không có bất kỳ dòng diagnostic nào -> KHÔNG gấp dòng routine.
  const mysteryFailure = [' RUN v5.1.2', '', '', ...passLines.slice(0, 20), 'Done.'].join('\n');
  const unFolded = foldCommandOutput(mysteryFailure, 'pnpm run test-unit', 32_000, true);
  expect(unFolded.summary.some(item => typeof item === 'string' && item.includes('routine lines'))).toBe(false);
});

test('OutputPresentation preserves original exec_command through write_stdin polling so routine test lines fold', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cosmew-stdin-fold-'));
  const sessionId = crypto.randomUUID();
  const prevFold = process.env.COSMEW_OPT_OUTPUT_FOLD;
  process.env.COSMEW_OPT_OUTPUT_FOLD = 'on';
  try {
    const passBurst = Array.from({length: 50}, (_, i) => `   ✓ handles error case #${i} cleanly 1ms`).join('\n');
    const finalChunk = [
      ' RUN  v5.1.2 /workspace',
      '',
      ' ✓ suite-a.spec.ts (50 tests) 100ms',
      passBurst,
      ' × broken test case 2ms',
      'AssertionError: boom',
      'Test Files  1 failed | 1 passed (2)',
      '',
    ].join('\n');

    const dispatcher = new ToolDispatcher({
      workspace: new WorkspaceRoot(root),
      grants: new SessionGrants(),
      approve: async () => 'once',
      redact: t => t,
      outputArchive: {
        store: memoryArchive(),
        scope: () => ({workspace: root, session: 'stdin-fold'}),
        permissionContext: () => 'ctx',
      },
      commands: {
        id: 'stub',
        label: 'Stub',
        availability: () => ({ok: true}),
        capabilities: () => ({
          modes: ['workspace-write', 'read-only'],
          network: false,
          tty: false,
          unsandboxed: true,
          shells: ['bash'],
          tools: [],
        }),
        run: async () => ({
          kind: 'running',
          sessionId,
          exitCode: null,
          signal: null,
          output: 'Starting vitest...\n',
          omittedBytes: 0,
          durationMs: 100,
          capturedOutput: {stdout: 'Starting vitest...\n', stderr: '', omittedBytes: 0},
        }),
        writeStdin: async () => ({
          kind: 'exited',
          exitCode: 1,
          signal: null,
          output: finalChunk,
          omittedBytes: 0,
          durationMs: 400,
          capturedOutput: {stdout: finalChunk, stderr: '', omittedBytes: 0},
        }),
        session: id =>
          id === sessionId
            ? {
                id: sessionId,
                command: 'pnpm vitest run packages/vite/src/node/__tests__/utils.spec.ts',
                cwd: root,
                shell: 'bash',
                startedAt: Date.now(),
                deadlineAt: Date.now() + 60_000,
                sandbox: {mode: 'read-only', network: false},
              }
            : undefined,
      },
    });

    const first = await dispatcher.invoke({
      id: 'exec-1',
      name: 'exec_command',
      input: {cmd: 'pnpm vitest run packages/vite/src/node/__tests__/utils.spec.ts'},
    });
    expect(first.status).toBe('ok');
    expect(first.content).toContain(`Running session: ${sessionId}`);

    const polled = await dispatcher.invoke({
      id: 'poll-1',
      name: 'write_stdin',
      input: {session_id: sessionId, chars: ''},
    });
    expect(polled.status).toBe('ok');
    expect(polled.content).toContain('routine lines');
    expect(polled.content).toContain('AssertionError: boom');
    expect(polled.content).not.toContain('handles error case #10 cleanly');
  } finally {
    if (prevFold === undefined) delete process.env.COSMEW_OPT_OUTPUT_FOLD;
    else process.env.COSMEW_OPT_OUTPUT_FOLD = prevFold;
    rmSync(root, {recursive: true, force: true});
  }
});

test('formatGrep groups repeated file paths losslessly when >=3 lines appear, keeps <=2 flat, and preserves pagination', () => {
  const longPath = 'ci-diagnostics/nightly-incident-4821.log';
  const hitA = {
    path: longPath,
    count: 6,
    lines: [
      {line: 10, text: 'ctx before', match: false},
      {line: 11, text: 'INC-01 failed', match: true},
      {line: 12, text: 'ctx after', match: false},
      {line: 40, text: 'ctx before 2', match: false},
      {line: 41, text: 'INC-02 failed', match: true},
      {line: 42, text: 'ctx after 2', match: false},
    ],
  };
  const hitB = {
    path: 'src/short.ts',
    count: 2,
    lines: [
      {line: 5, text: 'const x = 1;', match: true},
      {line: 6, text: 'const y = 2;', match: false},
    ],
  };

  // Trộn tệp >=3 dòng (nhóm theo tiêu đề) và tệp <=2 dòng (giữ phẳng).
  const mixed = formatGrep([hitA, hitB], {pattern: 'INC|const'}, '.', []);
  expect(mixed.content).toBe(
    [
      `${longPath}:`,
      '10-ctx before',
      '11:INC-01 failed',
      '12-ctx after',
      '--',
      '40-ctx before 2',
      '41:INC-02 failed',
      '42-ctx after 2',
      '--',
      'src/short.ts:5:const x = 1;',
      'src/short.ts-6-const y = 2;',
    ].join('\n'),
  );

  // Phân trang offset/head_limit đếm đúng theo số entries (không cộng dòng tiêu đề tệp).
  const page1 = formatGrep([hitA], {pattern: 'INC', head_limit: 4, offset: 0}, '.', []);
  expect(page1.content).toContain(`${longPath}:\n10-ctx before\n11:INC-01 failed\n12-ctx after\n--`);
  expect(page1.content).toContain('showing entries 1-4 of 7; continue with offset 4');
  const page2 = formatGrep([hitA], {pattern: 'INC', head_limit: 4, offset: 4}, '.', []);
  expect(page2.content).toBe(`${longPath}:\n40-ctx before 2\n41:INC-02 failed\n42-ctx after 2`);

  // Tràn ngân sách LIMITS.readOutputBytes ở ranh giới chuyển sang tệp nhóm mới -> không bao giờ in tiêu đề mồ côi.
  const filler = 'k'.repeat(1_800);
  const bigFileA = {
    path: 'packages/a/big.ts',
    count: 28,
    lines: Array.from({length: 28}, (_, i) => ({line: i + 1, text: `${i}:${filler}`, match: true})),
  };
  const bigFileB = {
    path: 'packages/b/next.ts',
    count: 5,
    lines: Array.from({length: 5}, (_, i) => ({line: i + 1, text: `${i}:${filler}`, match: true})),
  };
  const bounded = formatGrep([bigFileA, bigFileB], {pattern: 'k', head_limit: 100}, '.', []);
  const body = bounded.content.split('\n\n')[0]!;
  expect(Buffer.byteLength(body, 'utf8')).toBeLessThanOrEqual(LIMITS.readOutputBytes);
  expect(body.trimEnd().endsWith('packages/b/next.ts:')).toBe(false);
  expect(bounded.truncated).toBe(true);
  expect(bounded.content).toContain('continue with offset');
});
