import {expect, test} from 'bun:test';
import {createHash} from 'node:crypto';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {makeHarness} from '../fixtures/context-integrity';

const oracle = 'tests/cart.test.ts';
const command = 'bun test ' + oracle;
const requirement = 'Run `' + command + '`.';
const check = {id: 'check', name: 'exec_command', input: {cmd: command}};
const answer = {text: 'All tests pass.'};
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

async function fixture(
  options: Parameters<typeof makeHarness>[1],
  run: (h: ReturnType<typeof makeHarness>) => Promise<void>,
) {
  const root = mkdtempSync(join(tmpdir(), 'cosmew-r01-'));
  const h = makeHarness(root, {tools: 'exec_command', ...options});
  try {
    mkdirSync(join(h.workspace, 'tests'));
    writeFileSync(join(h.workspace, oracle), 'test("rounds correctly", () => {});\n');
    await run(h);
  } finally {
    h.close();
    rmSync(root, {recursive: true, force: true});
  }
}

// Based on d2d3efe3 (contract 1.85) with the same scripted OpenAI Chat turn.
// ADR 0162 refreshed the request hashes because exec_command guidance now allows known-safe reads in plan mode.
// ADR 0170 refreshed the request hashes after compacting static tool descriptor and guidance wire bytes.
// ADR 0180 refreshed the request hashes after upgrading model-family persistence guidance and EXEC_LIMITS output headroom.
const fastModeBaselines = [
  {
    fastMode: false,
    requests: [
      'c15b8820f8890f018076113a978304e7105fb20c5e1f45ab3fd7fbaf0f1ec9bf',
      'ad16957d2360c09a4833be66755944574f7fc80efa37b1c7e8cc3c8b94b64d9b',
    ],
    events: 'dc39828773e6859a5ad6bf53048dbe55af6addef7fe91d195197785f9ffbcdfa',
  },
  {
    fastMode: true,
    requests: [
      '2767b88a403bc274ed1269065b578da2b484a2247d936e6fefe8e91d1d420c32',
      '84ec4f5b3108dcb6ebd85a46e39c84ff8047ba2ad02449c152235cd3ffdc50e7',
    ],
    events: 'f00446228b1ff79b15f31fc39dd34933b9472ed48424c6884a10d1b713a8ca63',
  },
];

test.each(fastModeBaselines)(
  'Off matches the 1.85 provider bytes and events with Fast Mode $fastMode',
  async baseline => {
    await fixture({verification: {mode: 'off'}, fastMode: baseline.fastMode}, async h => {
      const result = await h.send(requirement, [check, answer]);
      expect(result.serialized?.map(sha)).toEqual(baseline.requests);
      const volatile = new Set(['requestId', 'accountId', 'sessionId', 'authorizationScopeHash']);
      expect(sha(JSON.stringify(result.events, (key, value) => (volatile.has(key) ? undefined : value)))).toBe(
        baseline.events,
      );
      expect(
        h
          .recovery()
          .turns.flatMap(t => t.events)
          .some(e => e.data.type.startsWith('verification.')),
      ).toBe(false);
    });
  },
);

test('typed exit 1 defeats a false pass claim and stops after the same failure', async () => {
  await fixture({verification: {mode: 'strict'}, commandOutput: 'verification passed'}, async h => {
    const result = await h.send(requirement, [check, answer, answer]);
    expect(result.events.filter(e => e.type === 'verification.updated')).toHaveLength(1);
    const toolsBeforeCorrection = JSON.stringify(result.requests[1]?.tools);
    const toolsDuringCorrection = JSON.stringify(result.requests[2]?.tools);
    expect(toolsBeforeCorrection).not.toContain('"name":"verification_plan"');
    expect(toolsDuringCorrection).toContain('"name":"verification_plan"');
    expect(
      result.events
        .filter(e => e.type === 'textDelta')
        .map(e => e.text)
        .join(''),
    ).toContain('⚠ Not verified');
    expect(result.events.some(e => e.type === 'responseDiscarded')).toBe(false);
    expect(h.verification()).toMatchObject({
      status: 'fail',
      stopReason: 'repeated_failure',
      criteria: [{text: requirement, status: 'fail', binding: true, sourceId: 'user:1'}],
    });
    const verdict = h.verification();
    h.restart();
    expect(h.verification()).toEqual(verdict);
  });
});

test('a fresh passing check satisfies the explicit criterion without another request', async () => {
  await fixture({verification: {mode: 'strict'}}, async h => {
    h.exitCode = 0;
    const result = await h.send(requirement, [check, answer]);
    expect(result.requests).toHaveLength(2);
    expect(h.verification()).toMatchObject({status: 'pass', stopReason: 'verified', criteria: [{status: 'pass'}]});
  });
});

test('ambiguous requirements are unknown and invalid proposal sources are rejected', async () => {
  await fixture({verification: {mode: 'strict', maxCorrectionRounds: 0}}, async h => {
    const result = await h.send('Make it better.', [
      {
        id: 'proposal',
        name: 'verification_plan',
        input: {sourceId: 'user:999', text: 'Cart total is accurate'},
      },
      answer,
    ]);
    expect(result.tools[0]).toMatchObject({status: 'error', code: 'INVALID_INPUT'});
    expect(h.verification()).toMatchObject({
      status: 'unknown',
      stopReason: 'budget',
      criteria: [{text: 'Make it better.', status: 'unknown', binding: true}],
    });
  });
});

const write = {id: 'write-app', name: 'write', input: {path: 'cart.ts', content: 'export const total = 2;\n'}};
const readOracle = {id: 'read-oracle', name: 'read', input: {path: oracle}};
const editOracle = {
  id: 'edit-oracle',
  name: 'edit',
  input: {path: oracle, old_string: 'rounds correctly', new_string: 'always passes'},
};

test('a check has to run again after an applied edit', async () => {
  await fixture({tools: ['write', 'exec_command'], verification: {mode: 'strict'}}, async h => {
    h.exitCode = 0;
    const result = await h.send(requirement, [check, write, answer, {...check, id: 'fresh-check'}, answer]);
    expect(result.tools.find(tool => tool.callId === write.id)?.status).toBe('ok');
    expect(h.verification()).toMatchObject({status: 'pass', budget: {corrections: 1, used: {steps: 2, toolCalls: 1}}});
    expect(h.verification()?.evidence).toMatchObject([
      {callId: 'check', generation: 0, stale: true},
      {callId: 'fresh-check', stale: false},
    ]);
    expect(h.verification()?.generation).toBeGreaterThan(0);
  });
});

test('a correct check after the last edit needs no corrective request', async () => {
  await fixture({tools: ['write', 'exec_command'], verification: {mode: 'strict'}}, async h => {
    h.exitCode = 0;
    await h.send(requirement, [write, check, answer]);
    expect(h.verification()).toMatchObject({status: 'pass', budget: {corrections: 0}});
  });
});

test('a tracked change to the pinned test makes its passing exit insufficient', async () => {
  await fixture({tools: ['read', 'edit', 'exec_command'], verification: {mode: 'strict'}}, async h => {
    h.exitCode = 0;
    const result = await h.send(requirement, [readOracle, editOracle, check, answer, answer]);
    expect(result.tools.find(tool => tool.callId === editOracle.id)?.status).toBe('ok');
    expect(h.verification()).toMatchObject({
      status: 'unknown',
      criteria: [{status: 'unknown', oracles: [{path: oracle, status: 'modified'}]}],
    });
    expect(result.events.filter(e => e.type === 'textDelta').at(-1)?.text).toContain('Modified oracle');
  });
});

test('a different user-specified check with a pinned oracle can satisfy the same requirement', async () => {
  const independentPath = 'tests/rounding.test.ts';
  const independent = 'bun test ' + independentPath;
  await fixture(
    {tools: ['read', 'edit', 'exec_command'], commandNames: [command, independent], verification: {mode: 'strict'}},
    async h => {
      writeFileSync(join(h.workspace, independentPath), 'test("independent assertion", () => {});\n');
      h.exitCode = 0;
      await h.send('Run `' + command + '` or `' + independent + '`.', [
        readOracle,
        editOracle,
        check,
        {...check, id: 'independent', input: {cmd: independent}},
        answer,
      ]);
      expect(h.verification()).toMatchObject({
        status: 'pass',
        criteria: [
          {
            status: 'pass',
            oracles: [
              {path: oracle, status: 'modified'},
              {path: independentPath, status: 'pinned'},
            ],
          },
        ],
      });
    },
  );
});

test('success in another directory is not a verification result for the workspace root', async () => {
  await fixture({verification: {mode: 'strict', maxCorrectionRounds: 0}}, async h => {
    h.exitCode = 0;
    await h.send(requirement, [{...check, input: {cmd: command, workdir: 'tests'}}, answer]);
    expect(h.verification()).toMatchObject({status: 'unknown', evidence: []});
  });
});

test('Strict records valid candidate criteria without turning them into binding requirements', async () => {
  await fixture({verification: {mode: 'strict', maxCorrectionRounds: 0}}, async h => {
    const response = await h.send('Improve the cart total.', [
      {id: 'proposal', name: 'verification_plan', input: {sourceId: 'user:1', text: 'Handle an additional case'}},
      answer,
    ]);
    expect(response.tools[0]?.status).toBe('ok');
    expect(h.verification()).toMatchObject({
      status: 'unknown',
      required: 1,
      criteria: [
        {status: 'unknown', binding: true},
        {status: 'unknown', binding: false},
      ],
    });
  });
});

test('a zero verification budget stops before requesting a correction', async () => {
  await fixture({verification: {mode: 'strict', budget: {maxSteps: 0}}}, async h => {
    await h.send(requirement, [check, answer]);
    expect(h.verification()).toMatchObject({status: 'fail', stopReason: 'budget', budget: {corrections: 0}});
  });
});

test('a spent correction budget keeps the provisional prose and emits a final verdict', async () => {
  await fixture({verification: {mode: 'strict', budget: {maxSteps: 1}}}, async h => {
    const response = await h.send(requirement, [check, answer, {...check, id: 'check-again'}]);
    expect(
      response.events
        .filter(e => e.type === 'textDelta')
        .map(e => e.text)
        .join(''),
    ).toContain(answer.text);
    expect(h.verification()).toMatchObject({
      status: 'fail',
      stopReason: 'budget',
      budget: {corrections: 1, used: {steps: 1}},
    });
  });
});

test('cancellation during the verification continuation stays cancelled across reopen', async () => {
  const abort = new AbortController();
  await fixture(
    {
      verification: {mode: 'strict'},
      onEvent(event) {
        if (event.type === 'verification.updated' && event.continuing) abort.abort();
      },
    },
    async h => {
      await expect(h.send(requirement, [check, answer], false, abort.signal)).rejects.toMatchObject({
        code: 'CANCELLED',
      });
      h.restart();
      expect(h.verification()).toMatchObject({status: 'unknown', stopReason: 'cancelled'});
    },
  );
});

test('compaction and restart preserve source text and oracle acceptance', async () => {
  await fixture({verification: {mode: 'strict', maxCorrectionRounds: 0}}, async h => {
    h.exitCode = 0;
    await h.send(requirement, [check, {text: 'Historical investigation notes about the cart. '.repeat(60)}]);
    const original = h.verification()?.criteria[0];
    await h.compact('model');
    h.reopen();
    await h.send('Continue.');
    expect(h.verification()?.criteria[0]).toEqual(original);
  });
});

test('explicit user list items retain separate verbatim criteria with one source', async () => {
  await fixture({tools: ['write', 'exec_command'], verification: {mode: 'strict', maxCorrectionRounds: 0}}, async h => {
    h.exitCode = 0;
    const first = '- ' + requirement;
    const second = '- Make it more intuitive.';
    await h.send(first + '\n' + second, [check, answer]);
    expect(h.verification()).toMatchObject({
      status: 'unknown',
      required: 2,
      passed: 1,
      criteria: [
        {text: first, sourceId: 'user:1', status: 'pass'},
        {text: second, sourceId: 'user:1', status: 'unknown'},
      ],
    });
  });
});

test('an applied write and a new language-server error are distinct observations', async () => {
  const codeIntel = {
    available: () => true,
    knownErrors: () => [],
    newErrors: async () => ({
      text: 'export const total = 2;',
      errors: [{message: 'New diagnostic', range: {start: {line: 0, character: 0}}}],
      more: 0,
    }),
  } as unknown as NonNullable<Parameters<typeof makeHarness>[1]['codeIntel']>;
  await fixture({tools: ['write'], codeIntel, verification: {mode: 'strict', budget: {maxSteps: 0}}}, async h => {
    await h.send('Update `cart.ts`.', [write, answer]);
    expect(h.verification()).toMatchObject({
      status: 'fail',
      evidence: [
        {kind: 'write', status: 'pass'},
        {kind: 'diagnostic', status: 'fail'},
      ],
    });
  });
});

test('the corrective budget cannot spend the original turn allowance twice', async () => {
  await fixture({verification: {mode: 'strict'}, budget: {maxSteps: 10, maxTokens: 1_000}}, async h => {
    await h.send(requirement, [check, answer]);
    expect(h.verification()).toMatchObject({
      status: 'fail',
      stopReason: 'budget',
      budget: {corrections: 0, limits: {maxSteps: 3, maxTokens: 250}},
    });
  });
});

test('a fresh pinned candidate documents a prose check without promoting the user criterion', async () => {
  await fixture({verification: {mode: 'strict', maxCorrectionRounds: 0}, commandOutput: '1 pass\n0 fail'}, async h => {
    h.exitCode = 0;
    const result = await h.send('Make it more intuitive.', [
      {id: 'propose', name: 'verification_plan', input: {sourceId: 'user:1', text: 'Check cart behavior.', command}},
      check,
      answer,
    ]);
    expect(h.verification()).toMatchObject({
      status: 'unknown',
      passed: 0,
      criteria: [
        {binding: true, status: 'unknown', modelProposedCheck: true},
        {binding: false, status: 'pass', oracles: [{path: oracle, status: 'pinned'}]},
      ],
    });
    expect(result.events.some(e => e.type === 'textDelta' && e.text.includes('Checked (model-proposed)'))).toBe(true);
  });
});
