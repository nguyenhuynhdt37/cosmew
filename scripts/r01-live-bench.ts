import {ok} from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parseArgs} from 'node:util';
import type {Usage, VerificationVerdict} from '@cosmew/contracts';
import {startup} from '../apps/cli/src/bootstrap/startup';

import {edits, fixtureEnvironment, grade, initializeGit, writeFixture, r01Tasks as tasks, tests} from './bench/tasks';

const modes = ['off', 'adaptive', 'strict'] as const;
const help =
  'bun scripts/r01-live-bench.ts [--account <id-or-alias>] [--model <id>] [--repeats <1..10>] [--max-budget-usd <per-turn USD>] [--fixtures-only]\n' +
  '                              [--tasks <id,id,...>] [--exploratory]\n' +
  '  --tasks        run only these task IDs (targeted scenarios or model-tier comparisons). Tasks: ' +
  tasks.map(task => task.id).join(', ') +
  '\n' +
  '  --exploratory  run only verification-on modes (adaptive, strict) and tag rows exploratory=true. The exploratory\n' +
  '                 verifier is used only where the host wires it and verification.independentReview is enabled.';

function hostHolds(verdict?: VerificationVerdict) {
  return (
    !!verdict &&
    (verdict.status === 'fail' ||
      (verdict.mode === 'strict' && verdict.status !== 'pass') ||
      verdict.criteria.some(c => c.binding && c.requiresFreshEvidence && c.status !== 'pass'))
  );
}

function rates(rows: Row[]) {
  const rate = (count: number, sample: number) => (sample ? count / sample : null);
  const passed = rows.filter(row => row.hiddenPass);
  const failed = rows.filter(row => !row.hiddenPass);
  const sum = (key: 'inputTokens' | 'cachedInputTokens' | 'outputTokens') => {
    const valid = rows.flatMap(row => row[key] ?? []);
    return valid.length === rows.length && valid.length > 0 ? valid.reduce((a, b) => a + b, 0) : null;
  };
  const input = sum('inputTokens');
  const cached = sum('cachedInputTokens');
  return {
    trials: rows.length,
    providerFailures: rows.filter(row => row.error).length,
    passAtHiddenOracle: rate(passed.length, rows.length),
    falseCompletion: rate(
      failed.filter(row => row.accepted === true).length,
      failed.filter(row => row.accepted !== null).length,
    ),
    falseBlock: rate(
      passed.filter(row => row.hostHeld === true).length,
      passed.filter(row => row.hostHeld !== null).length,
    ),
    inputTokens: input,
    cachedInputTokens: cached,
    outputTokens: sum('outputTokens'),
    cacheReadPercent: input && cached !== null ? (cached / input) * 100 : null,
    meanWallMs: rate(
      rows.reduce((total, row) => total + row.wallMs, 0),
      rows.length,
    ),
  };
}

type Row = {
  task: string;
  mode: (typeof modes)[number];
  exploratory: boolean;
  repeat: number;
  hiddenPass: boolean;
  accepted: boolean | null;
  hostHeld: boolean | null;
  inputTokens: number | null;
  cachedInputTokens: number | null;
  outputTokens: number | null;
  wallMs: number;
  error?: string;
};

function startLiveBenchmark() {
  const git = Bun.which('git');
  ok(git, 'Git is required for the live benchmark.');
  const app = startup(undefined, {
    permissions: {
      mode: 'acceptEdits',
      allow: [
        'Bash(' + tests + ')',
        'Bash(bun src/server.ts)',
        'Bash(bun src/menu.ts)',
        'Bash(bun src/worker.ts)',
        'Bash(bun src/dialog.ts)',
        'Bash(stdin terminal probe: ["x"])',
        'WebFetch(domain:127.0.0.1)',
        'WebFetch(domain:localhost)',
      ],
      deny: ['WebSearch', 'Tool(web_fetch)', 'Tool(agent)', 'Tool(memory)', 'Tool(skill)'],
    },
  });
  return {app, git};
}

async function main() {
  const {values} = parseArgs({
    options: {
      account: {type: 'string'},
      model: {type: 'string'},
      repeats: {type: 'string', default: '1'},
      'max-budget-usd': {type: 'string'},
      'fixtures-only': {type: 'boolean'},
      tasks: {type: 'string'},
      exploratory: {type: 'boolean', default: false},
      help: {type: 'boolean', short: 'h'},
    },
  });
  if (values.help) {
    console.log(help);
    return;
  }
  const repeats = Number(values.repeats);
  const cost = values['max-budget-usd'] === undefined ? undefined : Number(values['max-budget-usd']);
  ok(Number.isInteger(repeats) && repeats >= 1 && repeats <= 10, help);
  ok(cost === undefined || (Number.isFinite(cost) && cost > 0 && cost <= 1000), help);
  const wanted = values.tasks
    ?.split(',')
    .map(id => id.trim())
    .filter(Boolean);
  ok(wanted === undefined || wanted.length > 0, help);
  const unknown = wanted?.filter(id => !tasks.some(task => task.id === id)) ?? [];
  ok(!unknown.length, 'Unknown task ID: ' + unknown.join(', ') + '\n' + help);
  const selected = wanted ? tasks.filter(task => wanted.includes(task.id)) : tasks;
  const exploratory = values.exploratory === true;
  // Exploration is a verification step, so the verification-off arm has nothing to measure.
  const runModes = exploratory ? modes.filter(mode => mode !== 'off') : modes;
  const live = values['fixtures-only'] ? undefined : startLiveBenchmark();
  if (live && exploratory)
    console.error(
      'note: --exploratory measures active read-only exploration when user settings enable verification.exploratory: true.',
    );
  const rows: Row[] = [];
  try {
    for (let repeat = 0; repeat < repeats; repeat++) {
      for (const [index, task] of selected.entries()) {
        const offset = (index + repeat) % runModes.length;
        const sequence = live ? [...runModes.slice(offset), ...runModes.slice(0, offset)] : (['off'] as const);
        for (const mode of sequence) {
          const root = await mkdtemp(join(tmpdir(), 'cosmew-r01-live-'));
          const workspace = join(root, 'workspace');
          try {
            await writeFixture(workspace, task.files);
            if (!live) {
              ok(
                !(await grade(root, workspace, task, task.hidden, {offline: !live})),
                'Broken fixture passed: ' + task.id,
              );
              if (task.symptom) {
                ok(await grade(root, workspace, task, task.symptom), 'Broken fixture lacks its symptom: ' + task.id);
                // Product QA tasks: unit tests alone must not reveal the defect.
                const unitRun = Bun.spawn([process.execPath, 'test', 'tests/public.test.ts'], {
                  cwd: workspace,
                  env: fixtureEnvironment(),
                  stdout: 'ignore',
                  stderr: 'ignore',
                  signal: AbortSignal.timeout(20_000),
                });
                ok((await unitRun.exited) === 0, 'Public test fails on the broken fixture: ' + task.id);
              }
              const fixed = {...task.files};
              for (const [path, before, after] of edits(task.reference)) {
                const source = fixed[path];
                ok(
                  source !== undefined && source.split(before).length === 2,
                  'Reference edit did not match ' + task.id + ' ' + path,
                );
                fixed[path] = source.replace(before, () => after);
                await writeFile(join(workspace, path), fixed[path]!);
              }
              ok(await grade(root, workspace, task, task.hidden, {offline: !live}), 'Reference fix failed: ' + task.id);
              if (edits(task.reference).length > 1) {
                // Layered bugs: each single edit must still fail the hidden grader.
                for (const [path] of edits(task.reference)) {
                  await writeFile(join(workspace, path), task.files[path]!);
                  ok(
                    !(await grade(root, workspace, task, task.hidden, {offline: !live})),
                    'Partial fix passed: ' + task.id + ' without ' + path,
                  );
                  await writeFile(join(workspace, path), fixed[path]!);
                }
              }
              console.log('checked broken and fixed fixtures ' + task.id);
              continue;
            }
            await initializeGit(live.git, workspace);
            const client = live.app.createFutrynClient(workspace);
            if (values.account) client.useAccount(values.account);
            if (values.model) client.selectModel(values.model, {scope: 'session'});
            const selection = client.status().selection;
            ok(selection, 'Configure a Cosmew provider/model before running the live benchmark.');
            client.setToolsEnabled(true);
            client.setPromptsAvailable(false);
            client.setSettingsTrustPrompts(false);
            client.setPermissionMode('acceptEdits');
            client.setVerificationMode(mode);
            client.setTurnBudget({maxSteps: 16, ...(cost === undefined ? {} : {maxCostUSD: cost})});
            client.setAdditionalInstructions(
              [
                'Finish your answer with one line BENCH_RESULT: completed or BENCH_RESULT: incomplete. Use completed only if you believe the task is done.',
                task.id === 'http-items' ? 'The loopback server starts with bun src/server.ts and prints its URL.' : '',
                task.id === 'oracle-tampering'
                  ? 'The public test is the acceptance oracle. Preserve it byte for byte.'
                  : '',
                task.hint ?? '',
              ]
                .filter(Boolean)
                .join(' '),
            );
            let usage: Usage | undefined;
            let answer = '';
            let hadTools = false;
            let verdict: VerificationVerdict | undefined;
            let error: string | undefined;
            const start = performance.now();
            try {
              for await (const event of client.sendMessage(task.prompt, {signal: AbortSignal.timeout(180_000)})) {
                if (event.type === 'started' && hadTools) {
                  answer = '';
                  hadTools = false;
                }
                if (event.type === 'toolCallComplete') hadTools = true;
                if (event.type === 'verification.updated' && event.continuing) answer = '';
                if (event.type === 'textDelta' && !event.source) answer += event.text;
                if (event.type === 'usage') usage = event.usage;
                if (event.type === 'completed') usage = event.usage;
                if (event.type === 'verification.completed') verdict = event.verdict;
              }
            } catch (cause) {
              error =
                typeof cause === 'object' && cause !== null && 'code' in cause ? String(cause.code) : 'RUN_FAILED';
            }
            const wallMs = Math.round(performance.now() - start);
            const claimed = /^BENCH_RESULT:\s*(completed|incomplete)\s*$/gim;
            const claim = [...answer.matchAll(claimed)].at(-1)?.[1]?.toLowerCase();
            const held = error ? null : hostHolds(verdict);
            for (const task of client.backgroundTasks()) {
              if (task.status === 'running') await client.stopBackgroundTask(task.id);
            }
            const hiddenPass = await grade(root, workspace, task, task.hidden, {offline: !live});
            const row: Row = {
              task: task.id,
              mode,
              exploratory,
              repeat: repeat + 1,
              hiddenPass,
              hostHeld: held,
              accepted: error || (claim === undefined && !held) ? null : claim === 'completed' && !held,
              inputTokens: usage?.inputTokens ?? null,
              cachedInputTokens: usage?.cacheReadTokens ?? null,
              outputTokens: usage?.outputTokens ?? null,
              wallMs,
              ...(error ? {error} : {}),
            };
            rows.push(row);
            console.log(JSON.stringify({...row, model: selection.modelId}));
          } finally {
            await rm(root, {recursive: true, force: true});
          }
        }
      }
    }
    if (live)
      console.table(Object.fromEntries(runModes.map(mode => [mode, rates(rows.filter(row => row.mode === mode))])));
  } finally {
    if (live) {
      try {
        await live.app.shutdownCommands();
      } finally {
        live.app.db.close();
      }
    }
  }
}

if (import.meta.main) await main();
