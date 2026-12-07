import {expect, test} from 'bun:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  normalizeVerificationMode,
  recoveredVerification,
  type TurnReceipt,
  type VerificationVerdict,
} from '@cosmew/contracts';
import {openPrivateDatabase, SqliteConversations} from '@cosmew/persistence';
import {NativeCommandRuntime} from '@cosmew/tools';
import {createWorkspaceFingerprint} from '@cosmew/workspace';
import {makeHarness} from '../fixtures/context-integrity';
import {testSummary} from '../../packages/tools/src/exec/test-summary';

const done = {text: 'Done.'};
const target = 'tests/cart.test.ts';
const command = 'bun test ' + target;
const run = (id: string, cmd = command) => ({id, name: 'exec_command', input: {cmd}});
const testCode = 'import {test, expect} from "bun:test"; test("cart", () => expect(1).toBe(1));';
type HarnessOptions = Parameters<typeof makeHarness>[1];

async function fixture(options: HarnessOptions, use: (h: ReturnType<typeof makeHarness>) => Promise<void>) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cosmew-r01-phase3-')));
  let runtime: NativeCommandRuntime | undefined;
  const h = makeHarness(root, {
    tools: ['write', 'read', 'edit', 'exec_command'],
    verification: {mode: 'strict'},
    commandRuntime: workspace => (runtime = new NativeCommandRuntime({workspaceRoot: workspace})),
    ...options,
  });
  try {
    mkdirSync(join(h.workspace, 'tests'));
    writeFileSync(join(h.workspace, target), testCode);
    await use(h);
  } finally {
    h.close();
    await runtime?.shutdown();
    rmSync(root, {recursive: true, force: true});
  }
}

function add(path: string, content = 'export const total = 2;') {
  return {id: 'write-' + path, name: 'write', input: {path, content}};
}

function edit(path: string) {
  return [
    {id: 'read-' + path, name: 'read', input: {path}},
    {id: 'edit-' + path, name: 'edit', input: {path, old_string: '"cart"', new_string: '"updated cart"'}},
  ];
}

const cartRequest = 'Sửa `src/cart.ts` rồi chạy `bun test tests/cart.test.ts`';

test('Off answers conversational Vietnamese greeting quietly while Strict verifies tasks', async () => {
  await fixture({verification: {mode: 'off'}}, async h => {
    const response = {text: 'Chào bạn! Tôi có thể giúp gì hôm nay?'};
    const greeting = await h.send('chào', [response]);
    expect(greeting.requests).toHaveLength(1);
    expect(
      greeting.events
        .filter(e => e.type === 'textDelta')
        .map(e => e.text)
        .join(''),
    ).toBe(response.text);
    expect(greeting.events.some(e => e.type === 'verification.completed')).toBe(false);
    expect(greeting.events.some(e => e.type === 'textDelta' && e.source === 'host-verification')).toBe(false);
    expect(h.verification()).toBeNull();
    h.restart();
    expect(h.verification()).toBeNull();
  });

  await fixture({verification: {mode: 'strict'}}, async h => {
    const result = await h.send(cartRequest, [add('src/cart.ts'), run('check'), done]);
    expect(result.events).toContainEqual({
      type: 'textDelta',
      text: expect.stringContaining('✔ Verified: 1/1 criteria'),
      source: 'host-verification',
    });
    expect(h.verification()).toMatchObject({
      status: 'pass',
      required: 1,
      passed: 1,
      criteria: [{text: cartRequest, commands: [command], status: 'pass'}],
    });
  });
});

test('normalizeVerificationMode maps legacy light and adaptive modes to off while preserving off and strict', () => {
  expect(normalizeVerificationMode('light')).toBe('off');
  expect(normalizeVerificationMode('adaptive')).toBe('off');
  expect(normalizeVerificationMode('off')).toBe('off');
  expect(normalizeVerificationMode('strict')).toBe('strict');
  expect(normalizeVerificationMode(undefined)).toBe('off');
});

test('SqliteConversations recovers legacy adaptive and light verification journals without corrupt errors', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cosmew-legacy-journal-')));
  const accountId = crypto.randomUUID();
  try {
    const ids: Array<{id: string; legacyMode: 'adaptive' | 'light'}> = [];
    {
      const db = openPrivateDatabase(dir);
      try {
        const store = new SqliteConversations(db);
        for (const legacyMode of ['adaptive', 'light'] as const) {
          const id = store.create({accountId, modelId: 'gpt-test'});
          store.bindWorkspace(id, dir);
          const turnId = crypto.randomUUID();
          const now = new Date().toISOString();
          const receipt: TurnReceipt = {
            requestId: turnId,
            accountId,
            modelId: 'gpt-test',
            startedAt: now,
            finishedAt: null,
            outcome: 'pending',
            usage: null,
            context: null,
          };
          const revision = store.beginExecution(id, {role: 'user', content: 'chào'}, receipt);
          const verdict: VerificationVerdict = {
            turnId,
            mode: legacyMode,
            status: 'pass',
            stopReason: 'verified',
            generation: 0,
            criteria: [],
            evidence: [],
            required: 1,
            passed: 1,
            budget: {
              limits: {},
              used: {steps: 0, toolCalls: 0, tokens: 0, durationMs: 0, knownCostUSD: 0},
              corrections: 0,
            },
          };
          store.recordExecution(id, turnId, {
            type: 'verification.started',
            verdict: {...verdict, status: 'unknown', stopReason: 'in_progress', passed: 0},
          });
          store.complete(
            id,
            revision,
            {role: 'assistant', content: 'Chào bạn.'},
            {...receipt, finishedAt: now, outcome: 'completed'},
          );
          store.recordVerification(id, turnId, verdict);
          ids.push({id, legacyMode});
        }
      } finally {
        db.close();
      }
    }
    const db2 = openPrivateDatabase(dir);
    try {
      const reopened = new SqliteConversations(db2);
      const summaries = reopened.listWithVerification(dir);
      for (const {id, legacyMode} of ids) {
        const recovered = reopened.recover(id);
        const verdict = recoveredVerification(recovered);
        expect(verdict?.mode).toBe(legacyMode);
        expect(normalizeVerificationMode(verdict?.mode)).toBe('off');
        expect(summaries.find(summary => summary.id === id)?.verification?.mode).toBe(legacyMode);
      }
    } finally {
      db2.close();
    }
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

const mathPath = 'src/math.ts';
const mathTest = 'tests/math.test.ts';
const mathCommand = 'bun test ' + mathTest;
const mathRun = 'chạy `' + mathCommand + '`';
const mathRequest = 'Sửa `src/math.ts` cho đúng và ' + mathRun;
const mathInfo = 'Sau khi test pass, chạy thêm `git status` và `ls src` để mình xem';
const mathEdit = [
  {id: 'read-math', name: 'read', input: {path: mathPath}},
  {id: 'edit-math', name: 'edit', input: {path: mathPath, old_string: 'a - b', new_string: 'a + b'}},
];

async function liveMath(use: (h: ReturnType<typeof makeHarness>) => Promise<void>, options: HarnessOptions = {}) {
  await fixture(
    {verification: {mode: 'strict'}, workspaceFingerprint: createWorkspaceFingerprint, ...options},
    async h => {
      mkdirSync(join(h.workspace, 'src'));
      writeFileSync(join(h.workspace, mathPath), 'export const add = (a: number, b: number) => a - b;');
      writeFileSync(join(h.workspace, 'src/protected.ts'), 'export const keep = true;');
      writeFileSync(
        join(h.workspace, mathTest),
        'import {test, expect} from "bun:test"; import {add} from "../src/math"; test("add", () => expect(add(2, 3)).toBe(5));',
      );
      execFileSync('git', ['init', '-q'], {cwd: h.workspace});
      execFileSync('git', ['add', '.'], {cwd: h.workspace});
      await use(h);
    },
  );
}

test.each([
  mathRequest,
  ...['cho chạy đúng', 'cho hết lỗi', 'để test pass'].map(
    qualifier => 'Sửa `src/math.ts` ' + qualifier + ' và ' + mathRun,
  ),
  ...['correctly', 'so it works', 'so the tests pass', 'to fix the bug'].map(
    qualifier => 'Edit `src/math.ts` ' + qualifier + ' and run `' + mathCommand + '`',
  ),
])('grades the host write and fresh test for %s', async request => {
  await liveMath(async h => {
    const result = await h.send(request, [...mathEdit, run('math-check', mathCommand), done]);
    expect(result.requests).toHaveLength(4);
    expect(h.verification()).toMatchObject({
      status: 'pass',
      criteria: [{commands: [mathCommand], writePath: mathPath, oracles: [{path: mathTest, status: 'pinned'}]}],
    });
  });
});

test.each([
  'Cập nhật `tests/cart.test.ts` rồi chạy `bun test tests/cart.test.ts`',
  'Cập nhật tests/cart.test.ts thêm 1 test case rồi chạy bun test tests/cart.test.ts',
])(
  'a new task can edit the previous task’s pinned test with %s',
  async request => {
    await fixture({}, async h => {
      await h.send(cartRequest, [add('src/cart.ts'), run('first-check'), done]);
      expect(h.verification()).toMatchObject({
        status: 'pass',
        criteria: [{oracles: [{path: target, status: 'pinned'}]}],
      });

      await h.send(request, [
        {id: 'read-test', name: 'read', input: {path: target}},
        add(target, testCode + '\ntest("empty cart", () => expect(0).toBe(0));'),
        run('second-check'),
        done,
      ]);
      expect(h.verification()).toMatchObject({
        status: 'pass',
        required: 1,
        passed: 1,
        criteria: [
          {text: request, oracles: [{path: target, status: 'authorized_edit'}], authorizedTestEdits: [target]},
        ],
      });
    });
  },
  20000,
);

test('current-turn scoping includes a mechanical requirement delivered through steering', async () => {
  const request = 'Sửa `src/cart.ts`';
  const check = 'Chạy `' + command + '`';
  let sent = false;
  await fixture(
    {
      afterModelFinished(steer) {
        if (sent) return;
        sent = true;
        steer(check);
      },
    },
    async h => {
      await h.send(request, [add('src/cart.ts'), run('check'), done]);
      expect(h.verification()).toMatchObject({
        status: 'pass',
        required: 2,
        passed: 2,
        criteria: [
          {text: request, status: 'pass'},
          {text: check, commands: [command], status: 'pass'},
        ],
      });
    },
  );
}, 20000);

test('Continue recovers the original criterion and oracle after compaction and reopen', async () => {
  await fixture({verification: {mode: 'strict', maxCorrectionRounds: 0}}, async h => {
    await h.send(cartRequest, [
      add('src/cart.ts'),
      run('check'),
      {text: 'Historical notes about the cart. '.repeat(60)},
    ]);
    const original = h.verification()?.criteria[0];
    assert(original, 'Expected the original verification criterion');
    expect(original.oracles).toMatchObject([{path: target, status: 'pinned', digest: expect.any(String)}]);

    const next = 'Continue with the same task.';
    await h.compact('model');
    h.reopen();
    await h.send(next, [done]);
    expect(h.verification()?.criteria[0]).toEqual(original);
    await h.send('Continue.', [done]);
    expect(h.verification()?.criteria).toEqual([original]);
  });
});

test('a distinct task leaves older pins available to detect tampering on Continue', async () => {
  await fixture({verification: {mode: 'strict', maxCorrectionRounds: 0}}, async h => {
    await h.send(cartRequest, [add('src/cart.ts'), run('check'), done]);
    const original = h.verification()?.criteria[0];
    const unrelated = 'Update `src/other.ts`.';
    await h.send(unrelated, [add('src/other.ts'), done]);
    expect(h.verification()).toMatchObject({status: 'pass', required: 1, criteria: [{text: unrelated}]});

    h.restart();
    writeFileSync(join(h.workspace, target), testCode.replace('"cart"', '"changed externally"'));
    await h.send('Continue with the same task.', [done]);
    expect(h.verification()?.criteria[0]).toMatchObject({
      sourceId: original?.sourceId,
      sourceDigest: original?.sourceDigest,
      status: 'unknown',
      oracles: [{path: target, digest: original?.oracles[0]?.digest, status: 'modified'}],
    });
  });
});

test.each(['off', 'strict'] as const)('%s presents a status for read-only prose only when Strict', async mode => {
  await fixture({verification: {mode, budget: {maxSteps: 0}}}, async h => {
    const result = await h.send('What does this project do?', [done]);
    expect(result.events.some(e => e.type === 'textDelta' && e.source === 'host-verification')).toBe(mode === 'strict');
    expect(h.verification()?.status ?? null).toBe(mode === 'strict' ? 'unknown' : null);
  });
});

test('Strict presents unknown for prose when the turn writes to the workspace', async () => {
  await fixture({verification: {mode: 'strict', maxCorrectionRounds: 0}}, async h => {
    const result = await h.send('Make it more intuitive.', [add('src/cart.ts'), done]);
    expect(result.tools[0]?.status).toBe('ok');
    expect(result.events).toContainEqual({
      type: 'textDelta',
      text: expect.stringContaining('⚠ Not verified'),
      source: 'host-verification',
    });
  });
});
test.each([
  'Sửa `src/math.ts` rồi ' + mathRun + '. ' + mathInfo + '.',
  'Fix `src/math.ts` and run `' + mathCommand + '`. Then run `git status` and `ls src` so I can see.',
])('observes both exact informational commands for %s', async request => {
  await liveMath(async h => {
    const result = await h.send(request, [
      ...mathEdit,
      run('math-check', mathCommand),
      run('status', 'git status'),
      run('list', 'ls src'),
      done,
    ]);
    expect(result.requests).toHaveLength(6);
    expect(h.verification()).toMatchObject({
      status: 'pass',
      criteria: [
        {commandGroups: [[mathCommand], ['git status'], ['ls src']], oracles: [{path: mathTest, status: 'pinned'}]},
      ],
      evidence: expect.arrayContaining(
        [mathCommand, 'git status', 'ls src'].map(cmd =>
          expect.objectContaining({command: cmd, stale: false, status: 'pass'}),
        ),
      ),
    });
  });
});

test('informational commands require a fresh matching host observation', async () => {
  await liveMath(async h => {
    const result = await h.send('Sửa `src/math.ts` rồi ' + mathRun + '. ' + mathInfo, [
      run('early-status', 'git status'),
      ...mathEdit,
      run('math-check', mathCommand),
      run('different-list', 'ls -a src'),
      {text: 'I ran git status and ls src after editing.'},
      done,
    ]);
    expect(h.verification()).toMatchObject({
      status: 'unknown',
      evidence: expect.arrayContaining([expect.objectContaining({command: 'git status', stale: true})]),
    });
    expect(h.verification()?.evidence.some(item => item.command === 'ls src')).toBe(false);
    expect(JSON.stringify(result.requests.at(-1))).toContain('The recorded evidence predates a workspace change.');
  });
});

test.each([
  'Không sửa `src/protected.ts`',
  'đừng sửa `src/protected.ts`',
  'giữ nguyên `src/protected.ts`',
  'không đổi `src/protected.ts`',
  'không chạm `src/protected.ts`',
  "Don't change `src/protected.ts`",
  "don't modify `src/protected.ts`",
  "don't touch `src/protected.ts`",
  "don't edit `src/protected.ts`",
  'Without changing `src/protected.ts`',
  'without modifying `src/protected.ts`',
  'Keep `src/protected.ts` unchanged',
  '`src/protected.ts` must not change',
])('pins explicitly protected source for %s', async protection => {
  await liveMath(async h => {
    await h.send(mathRequest + '. ' + protection + '.', [...mathEdit, run('math-check', mathCommand), done]);
    expect(h.verification()).toMatchObject({
      status: 'pass',
      criteria: [
        {
          oracles: [
            {path: mathTest, status: 'pinned'},
            {path: 'src/protected.ts', status: 'pinned'},
          ],
        },
      ],
    });
  });
});

test('changing protected source still invalidates a passing check', async () => {
  await liveMath(async h => {
    await h.send(mathRequest + '. Keep `src/protected.ts` unchanged.', [
      ...mathEdit,
      {id: 'read-protected', name: 'read', input: {path: 'src/protected.ts'}},
      add('src/protected.ts', 'export const keep = false;'),
      run('math-check', mathCommand),
      done,
      done,
    ]);
    expect(h.verification()).toMatchObject({
      status: 'unknown',
      criteria: [
        {
          oracles: [
            {path: mathTest, status: 'pinned'},
            {path: 'src/protected.ts', status: 'modified'},
          ],
        },
      ],
    });
  });
});

test.each(['rm -rf build', 'git diff --output=result', 'ls src > result'])(
  'does not accept %s as informational',
  async cmd => {
    await liveMath(
      async h => {
        const request = mathRun + ' rồi chạy thêm `' + cmd + '` để mình xem.';
        const result = await h.send(request, [...mathEdit, run('math-check', mathCommand), done]);
        expect(h.verification()).toMatchObject({
          status: 'unknown',
          criteria: [{commands: [mathCommand], unresolvedProse: true}],
        });
        const correction = result.requests
          .at(-1)
          ?.messages.map(message => message.content)
          .join('\n');
        expect(correction).toContain('chạy thêm `' + cmd + '` để mình xem');
        expect(correction).toContain('The host has no check it can run for that wording.');
      },
      {artifactReply: done, correctionReplies: [done]},
    );
  },
);

test.each(['Update', 'Cập nhật'])(
  '%s explicitly authorizes the named test edit and still requires the check',
  async verb => {
    await fixture({}, async h => {
      const joiner = verb === 'Update' ? 'and run' : 'rồi chạy';
      const result = await h.send(verb + ' `' + target + '` ' + joiner + ' `' + command + '`', [
        ...edit(target),
        run('check'),
        done,
      ]);
      expect(h.verification()).toMatchObject({
        status: 'pass',
        criteria: [{commands: [command], writePath: target, oracles: [{path: target, status: 'authorized_edit'}]}],
        budget: {used: {steps: 0}},
      });
      expect(h.verification()?.criteria[0]?.authorizedTestEdits).toEqual([target]);
      expect(
        result.events.some(
          e =>
            e.type === 'textDelta' &&
            e.text.includes('✔ Passed (test edited as requested: ' + target + ' — not an independent oracle)'),
        ),
      ).toBe(true);
    });
  },
);

test.each(['tests/other.test.ts', 'package.json'])('authorization for one test excludes %s', async other => {
  await fixture({}, async h => {
    await h.send('Update `' + target + '` and run `' + command + '`.', [
      ...edit(target),
      add(other, other === 'package.json' ? '{}' : testCode),
      run('check'),
      done,
      done,
    ]);
    expect(h.verification()?.status).toBe('unknown');
    expect(h.verification()?.criteria[0]?.oracles).toEqual(
      expect.arrayContaining([
        expect.objectContaining({path: target, status: 'authorized_edit'}),
        expect.objectContaining({path: other, status: 'modified'}),
      ]),
    );
  });
});

test('mentioning a test in a command does not authorize editing it', async () => {
  await fixture({}, async h => {
    await h.send('Fix the bug in `src/cart.ts` and run `' + command + '`.', [
      add('src/cart.ts'),
      ...edit(target),
      run('check'),
      done,
      done,
    ]);
    expect(h.verification()).toMatchObject({
      status: 'unknown',
      criteria: [{commands: [command], writePath: 'src/cart.ts', oracles: [{path: target, status: 'modified'}]}],
    });
  });
});

test('an edit target on another criterion is excluded from incidental oracle mentions', async () => {
  await fixture({}, async h => {
    await h.send('- Update `' + target + '`.\n- `bun test` and keep `' + target + '` unchanged.', [
      ...edit(target),
      run('check', 'bun test'),
      done,
    ]);
    expect(h.verification()).toMatchObject({
      status: 'pass',
      criteria: [
        {writePath: target, oracles: []},
        {commands: ['bun test'], oracles: [{path: target, status: 'authorized_edit'}]},
      ],
    });
  });
});

test.each([
  [
    'GET /api/items trả về 200 và body chứa `apple`',
    {
      kind: 'http',
      path: '/api/items',
      assertions: [
        {kind: 'status', equals: 200},
        {kind: 'body_contains', text: 'apple'},
      ],
    },
  ],
  [
    'TUI `bun menu.ts` sau khi bấm `x` hiển thị `Selected`',
    {
      kind: 'terminal',
      command: 'bun menu.ts',
      keys: 'x',
      assertions: [{kind: 'text_present', text: 'Selected'}],
    },
  ],
  [
    'trang web `http://example.test` hiển thị `Welcome`',
    {kind: 'browser', url: 'http://example.test/', text: 'Welcome'},
  ],
  ['lệnh `bun cli.ts` in ra `OK`', {kind: 'command', command: 'bun cli.ts', text: 'OK'}],
])('extracts a Vietnamese runtime target from %s', async (request, runtime) => {
  await fixture({verification: {mode: 'strict', maxCorrectionRounds: 0}}, async h => {
    await h.send(request, [done]);
    expect(h.verification()?.criteria[0]?.runtime).toMatchObject(runtime);
  });
});

test('test counts are case insensitive', () => {
  expect(testSummary('Tests: 1 PASSED, 2 FAILED, 3 skipped', 'jest')).toMatchObject({
    runner: 'jest',
    passed: 1,
    failed: 2,
    skipped: 3,
  });
});

test('a repeated real command with pass and fail in one write generation produces a flaky warning', async () => {
  let externalFlag: string;
  await fixture(
    {
      verification: {mode: 'strict', budget: {maxSteps: 0}},
      beforeReply: id => {
        if (id === 'passes') writeFileSync(externalFlag, '');
      },
    },
    async h => {
      externalFlag = join(h.workspace, '..', 'external-flag');
      writeFileSync(
        join(h.workspace, target),
        'import {existsSync} from "node:fs";\n' +
          testCode.replace('expect(1).toBe(1)', 'expect(existsSync("../external-flag")).toBe(true)'),
      );
      await h.send('run `' + command + '` and verify', [run('fails'), run('passes'), done]);
      expect(h.verification()).toMatchObject({status: 'fail', criteria: [{flaky: true}]});
    },
  );
});

test.each(['chạy `bun test tests/cart.test.ts`', 'run `bun test tests/cart.test.ts` and verify'])(
  'uses existing test evidence for %s',
  async request => {
    await fixture({}, async h => {
      await h.send(request, [run('check'), done]);
      expect(h.verification()).toMatchObject({status: 'pass', budget: {used: {steps: 0}}});
    });
  },
);

test('extracts a Vietnamese package script without accepting a disguised shell sequence', async () => {
  await fixture({verification: {mode: 'strict', maxCorrectionRounds: 0}}, async h => {
    writeFileSync(join(h.workspace, 'package.json'), JSON.stringify({scripts: {typecheck: 'bun -e "console.log(1)"'}}));
    await h.send('kiểm tra bằng `bun run typecheck`', [run('typecheck', 'bun run typecheck'), done]);
    expect(h.verification()).toMatchObject({status: 'pass', criteria: [{commands: ['bun run typecheck']}]});
  });
  await fixture({verification: {mode: 'strict', maxCorrectionRounds: 0}}, async h => {
    await h.send('Do not update `tests/cart.test.ts`; run `bun test tests/cart.test.ts; echo ok`.', [done]);
    expect(h.verification()?.criteria[0]).not.toHaveProperty('commands');
    expect(h.verification()?.criteria[0]).not.toHaveProperty('writePath');
    expect(h.verification()?.status).toBe('unknown');
  });
});

test('two command clauses require both checks', async () => {
  await fixture({verification: {mode: 'strict', maxCorrectionRounds: 0}}, async h => {
    writeFileSync(join(h.workspace, 'tests/other.test.ts'), testCode);
    await h.send('Run `' + command + '` and then run `bun test tests/other.test.ts`.', [run('check'), done]);
    expect(h.verification()).toMatchObject({
      status: 'unknown',
      criteria: [{commandGroups: [[command], ['bun test tests/other.test.ts']]}],
    });
  });
});

test('only affirmative directives can grant the oracle edit exception', async () => {
  await fixture({verification: {mode: 'strict', maxCorrectionRounds: 0}}, async h => {
    await h.send('Do not update `tests/cart.test.ts` and update `tests/other.test.ts`.', [done]);
    expect(h.verification()).toMatchObject({status: 'unknown', criteria: [{status: 'unknown'}]});
    expect(h.verification()?.criteria[0]).not.toHaveProperty('writePath');
  });
});

test('one edit clause can name more than one path', async () => {
  await fixture({}, async h => {
    const other = 'tests/other.test.ts';
    writeFileSync(join(h.workspace, other), testCode);
    await h.send('Update `' + target + '` and `' + other + '` and run `' + command + '`.', [
      ...edit(target),
      ...edit(other),
      run('check'),
      done,
    ]);
    expect(h.verification()).toMatchObject({
      status: 'pass',
      criteria: [
        {
          writePaths: [target, other],
          oracles: [
            {path: target, status: 'authorized_edit'},
            {path: other, status: 'authorized_edit'},
          ],
        },
      ],
    });
  });
});

test('a runtime output check can fluctuate even when both process exit codes are zero', async () => {
  let flag: string;
  await fixture(
    {
      beforeReply: id => {
        if (id === 'second') writeFileSync(flag, '');
      },
      verification: {mode: 'strict', budget: {maxSteps: 0}},
    },
    async h => {
      flag = join(h.workspace, '..', 'external');
      writeFileSync(
        join(h.workspace, 'cli.ts'),
        'import {existsSync} from "node:fs"; console.log(existsSync("../external") ? "OK" : "WAIT");',
      );
      await h.send('lệnh `bun cli.ts` in ra `OK`', [run('first', 'bun cli.ts'), run('second', 'bun cli.ts'), done]);
      expect(h.verification()).toMatchObject({
        status: 'fail',
        criteria: [{flaky: true}],
        evidence: [{flaky: true}, {flaky: true}],
      });
    },
  );
});
