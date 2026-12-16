import {expect, test} from 'bun:test';
import {estimateTextTokens, type Message, type ToolCall} from '@cosmew/contracts';
import {pruneOldToolOutputs} from '../../packages/core/src/context/builder';
import {PruneRecall, RECALL_NOTICE_HEADER, type RecallEntry} from '../../packages/core/src/context/prune-recall';

/**
 * A/B for ADR 0195. Baseline = what the model sees after cache-aware pruning today. Treatment =
 * the same request plus the recall notice appended at the end. "Evidence visible" asks whether the
 * lines a follow-up edit depends on are present in the model-visible request. It measures what the
 * harness puts in front of the model, not whether a live model then uses it (Needs verification).
 */

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const trailer = (n: number) => `\n\n[tool_output output_id=${uuid(n)}; use tool_output to retrieve archived evidence]`;

function sourceFile(name: string, extra: Record<number, string> = {}): string[] {
  return Array.from({length: 120}, (_, i) => {
    const line = i + 1;
    if (extra[line]) return extra[line]!;
    return `  // ${name} filler line ${line} that only exists to make the page realistically large`;
  });
}
const numbered = (lines: string[]) => lines.map((text, i) => `${String(i + 1).padStart(3)}\t${text}`).join('\n');

const B_LINES = sourceFile('b', {
  40: 'export function computeTotal(items: Item[]): number {',
  41: '  const gross = items.reduce((sum, item) => sum + item.price, 0);',
  42: '  const rounded = Math.round(gross * 100) / 100; // NEEDLE-ROUND-42',
  43: '  return rounded;',
  44: '}',
  70: 'export function applyDiscount(total: number, rate: number): number {',
  71: '  return total - total * rate; // NEEDLE-DISCOUNT-71',
  72: '}',
  90: 'const data = 1;',
  91: 'const index = 2;',
});

type Round = {call: ToolCall; result: string; name?: string};
interface Scenario {
  id: string;
  /** Lines the next edit needs. Treatment must surface them (positive) or must not (negative). */
  needle?: string;
  forbid?: string;
  expectFrame: boolean;
  /** Rounds in the protected tail, oldest first. */
  tail: Round[];
  /** A user request that arrives after the pruned span. */
  user?: string;
  /** Extra rounds placed between the pruned read and the tail. */
  middle?: Round[];
  /** Pruned entries to include besides b.ts. */
  extraReads?: {path: string; lines: string[]}[];
  readOf?: string;
}

const call = (id: string, name: string, input: Record<string, unknown>): ToolCall => ({id, name, input});

const SCENARIOS: Scenario[] = [
  {
    id: 'stack trace points into pruned read',
    needle: 'NEEDLE-ROUND-42',
    expectFrame: true,
    tail: [
      {
        call: call('t1', 'exec_command', {cmd: 'bun test'}),
        result: 'FAIL cart total\nExpected 12.35, received 12.34\n    at computeTotal (src/b.ts:42:10)\nExit code: 1',
      },
      {call: call('t2', 'exec_command', {cmd: 'git status'}), result: 'On branch dev\nnothing to commit'},
    ],
  },
  {
    id: 'user request names a symbol declared in the pruned read',
    needle: 'NEEDLE-DISCOUNT-71',
    expectFrame: true,
    user: 'Please make applyDiscount reject negative rates.',
    tail: [
      {call: call('t1', 'exec_command', {cmd: 'ls'}), result: 'package.json\nsrc'},
      {call: call('t2', 'exec_command', {cmd: 'pwd'}), result: '/work'},
    ],
  },
  {
    id: 'a newly read file calls a function declared in the pruned read',
    needle: 'NEEDLE-DISCOUNT-71',
    expectFrame: true,
    tail: [
      {
        call: call('t1', 'read', {path: 'src/checkout.ts'}),
        result:
          '  1\timport {applyDiscount} from "./b";\n  2\texport const pay = (t: number) => applyDiscount(t, 0.1);',
      },
      {call: call('t2', 'exec_command', {cmd: 'pwd'}), result: '/work'},
    ],
  },
  {
    id: 'grep hit lands in the pruned file',
    needle: 'NEEDLE-ROUND-42',
    expectFrame: true,
    tail: [
      {
        call: call('t1', 'grep', {pattern: 'Math.round'}),
        result: 'src/b.ts:42:  const rounded = Math.round(gross * 100)',
      },
      {call: call('t2', 'exec_command', {cmd: 'pwd'}), result: '/work'},
    ],
  },
  {
    id: 'unrelated follow-up (negative)',
    needle: 'NEEDLE-ROUND-42',
    expectFrame: false,
    tail: [
      {call: call('t1', 'exec_command', {cmd: 'ls docs'}), result: 'readme.md\nguide.md'},
      {call: call('t2', 'exec_command', {cmd: 'pwd'}), result: '/work'},
    ],
  },
  {
    id: 'generic words that are declared in the pruned read (negative)',
    expectFrame: false,
    tail: [
      {call: call('t1', 'exec_command', {cmd: 'echo'}), result: 'the data index value result error name'},
      {call: call('t2', 'exec_command', {cmd: 'pwd'}), result: '/work'},
    ],
  },
  {
    id: 'path only listed by git status (weak signal, negative)',
    expectFrame: false,
    tail: [
      {call: call('t1', 'exec_command', {cmd: 'git status --short'}), result: ' M src/b.ts\n M src/other.ts'},
      {call: call('t2', 'exec_command', {cmd: 'pwd'}), result: '/work'},
    ],
  },
  {
    id: 'file was edited after the capture (stale)',
    forbid: 'NEEDLE-ROUND-42',
    expectFrame: true,
    middle: [
      {
        call: call('m1', 'edit', {path: 'src/b.ts', old_string: 'Math.round', new_string: 'roundHalfEven'}),
        result: 'Edited src/b.ts',
        name: 'edit',
      },
    ],
    tail: [
      {call: call('t1', 'exec_command', {cmd: 'bun test'}), result: 'FAIL\n    at computeTotal (src/b.ts:42:10)'},
      {call: call('t2', 'exec_command', {cmd: 'pwd'}), result: '/work'},
    ],
  },
  {
    id: 'model already re-read the file (satisfied, negative)',
    expectFrame: false,
    tail: [
      {call: call('t1', 'exec_command', {cmd: 'bun test'}), result: 'FAIL\n    at computeTotal (src/b.ts:42:10)'},
      {call: call('t2', 'read', {path: 'src/b.ts'}), result: '  1\tfresh read'},
    ],
  },
  {
    id: 'bare basename shared by two pruned reads (ambiguous, negative)',
    expectFrame: false,
    readOf: 'src/a/index.ts',
    extraReads: [{path: 'src/b/index.ts', lines: sourceFile('other')}],
    tail: [
      {call: call('t1', 'exec_command', {cmd: 'bun test'}), result: 'FAIL at index.ts:3'},
      {call: call('t2', 'exec_command', {cmd: 'pwd'}), result: '/work'},
    ],
  },
  {
    id: 'line is outside the captured page (negative)',
    expectFrame: false,
    tail: [
      {call: call('t1', 'exec_command', {cmd: 'bun test'}), result: 'FAIL\n    at run (src/b.ts:9000:1)'},
      {call: call('t2', 'exec_command', {cmd: 'pwd'}), result: '/work'},
    ],
  },
];

interface Built {
  original: Message[];
  projected: Message[];
  entries: RecallEntry[];
  pruned: number;
}

function build(scenario: Scenario): Built {
  const messages: Message[] = [{role: 'user', content: 'Investigate the cart total bug'}];
  const reads = [
    {path: scenario.readOf ?? 'src/b.ts', lines: scenario.readOf ? sourceFile('a') : B_LINES},
    ...(scenario.extraReads ?? []),
  ];
  let n = 1;
  for (const read of reads) {
    const id = `read-${n}`;
    messages.push({role: 'assistant', content: '', toolCalls: [call(id, 'read', {path: read.path})]});
    messages.push({role: 'tool', toolCallId: id, toolName: 'read', content: numbered(read.lines) + trailer(n)});
    n++;
  }
  const round = (item: Round) => {
    messages.push({role: 'assistant', content: '', toolCalls: [item.call]});
    messages.push({
      role: 'tool',
      toolCallId: item.call.id,
      toolName: item.name ?? item.call.name,
      content: item.result,
    });
  };
  for (const item of scenario.middle ?? []) round(item);
  if (scenario.user) messages.push({role: 'user', content: scenario.user});
  for (const item of scenario.tail) round(item);

  const ids = new Map(
    messages.filter(m => m.toolName === 'read' && m.content.length > 512).map((m, i) => [m, uuid(i + 1)]),
  );
  const result = pruneOldToolOutputs(messages, {
    protectTokens: 0,
    minimumSavingsTokens: 1,
    archiveId: message => ids.get(message),
  });
  const entries = [...result.pruned.keys()].map(index => ({
    index,
    message: messages[index]!,
    archiveId: ids.get(messages[index]!)!,
  }));
  return {original: messages, projected: result.messages, entries, pruned: result.pruned.size};
}

const visible = (messages: readonly Message[], needle: string) => messages.some(m => m.content.includes(needle));

test('A/B: recall puts the dependent evidence back without touching the cached prefix', () => {
  const rows: string[] = [];
  let positives = 0;
  let baselineHits = 0;
  let treatmentHits = 0;
  let negatives = 0;
  let falsePositives = 0;
  let addedTokens = 0;
  let frames = 0;

  for (const scenario of SCENARIOS) {
    const built = build(scenario);
    expect(built.pruned).toBeGreaterThan(0);
    const recall = new PruneRecall(50_000);
    const frame = recall.plan({entries: built.entries, history: built.projected, frameBudgetTokens: 2_000});
    const treatment = frame ? [...built.projected, frame.message] : built.projected;

    // Prefix invariance: every message the provider may have cached is unchanged and the notice is last.
    expect(treatment.slice(0, built.projected.length)).toEqual(built.projected);
    if (frame) expect(treatment.at(-1)).toBe(frame.message);
    expect(!!frame).toBe(scenario.expectFrame);

    if (scenario.needle && scenario.expectFrame) {
      positives++;
      if (visible(built.projected, scenario.needle)) baselineHits++;
      if (visible(treatment, scenario.needle)) treatmentHits++;
      expect(visible(treatment, scenario.needle)).toBe(true);
    }
    if (scenario.forbid) expect(visible(treatment, scenario.forbid)).toBe(false);
    if (!scenario.expectFrame) {
      negatives++;
      if (frame) falsePositives++;
    }
    if (frame) {
      frames++;
      addedTokens += frame.tokens;
      expect(frame.message.content.startsWith(RECALL_NOTICE_HEADER)).toBe(true);
      expect(frame.tokens).toBeLessThanOrEqual(2_000);
    }
    rows.push(
      `${scenario.id.padEnd(66)} frame=${frame ? 'yes' : 'no '} tokens=${String(frame?.tokens ?? 0).padStart(4)}`,
    );
  }

  console.log(
    [
      '--- prune-recall A/B (deterministic) ---',
      ...rows,
      `evidence visible, baseline : ${baselineHits}/${positives}`,
      `evidence visible, treatment: ${treatmentHits}/${positives}`,
      `false positives            : ${falsePositives}/${negatives}`,
      `mean added tokens / frame  : ${frames ? Math.round(addedTokens / frames) : 0}`,
    ].join('\n'),
  );
  expect(baselineHits).toBe(0);
  expect(treatmentHits).toBe(positives);
  expect(falsePositives).toBe(0);
});

test('each pruned output is restored once and the per-turn budget is honored', () => {
  const built = build(SCENARIOS[0]!);
  const recall = new PruneRecall(50_000);
  const first = recall.plan({entries: built.entries, history: built.projected, frameBudgetTokens: 2_000});
  expect(first).toBeDefined();
  // Not committed yet: the same plan is still available (the caller may refuse the frame).
  expect(recall.plan({entries: built.entries, history: built.projected, frameBudgetTokens: 2_000})).toBeDefined();
  first!.commit();
  expect(recall.plan({entries: built.entries, history: built.projected, frameBudgetTokens: 2_000})).toBeUndefined();

  const tight = new PruneRecall(150);
  expect(tight.plan({entries: built.entries, history: built.projected, frameBudgetTokens: 2_000})).toBeUndefined();
  const small = new PruneRecall(50_000);
  const bounded = small.plan({entries: built.entries, history: built.projected, frameBudgetTokens: 400});
  if (bounded) expect(bounded.tokens).toBeLessThanOrEqual(400);
});

test('recall never grants access: it needs a live archive id and excerpts only text already seen', () => {
  const built = build(SCENARIOS[0]!);
  const recall = new PruneRecall(50_000);
  expect(recall.plan({entries: [], history: built.projected, frameBudgetTokens: 2_000})).toBeUndefined();
  const frame = recall.plan({entries: built.entries, history: built.projected, frameBudgetTokens: 2_000})!;
  for (const line of frame.message.content.split('\n').filter(l => /^\s*\d+\t/.test(l))) {
    expect(built.original.some(message => message.content.includes(line))).toBe(true);
  }
  expect(frame.message.content).not.toContain('NEEDLE-DISCOUNT-71');
});

test('planning cost stays small with 256 pruned entries', () => {
  const messages: Message[] = [{role: 'user', content: 'go'}];
  const entries: RecallEntry[] = [];
  for (let n = 0; n < 256; n++) {
    messages.push({role: 'assistant', content: '', toolCalls: [call(`r${n}`, 'read', {path: `src/f${n}.ts`})]});
    const index =
      messages.push({
        role: 'tool',
        toolCallId: `r${n}`,
        toolName: 'read',
        content: numbered(B_LINES) + trailer(n + 1),
      }) - 1;
    entries.push({index, message: messages[index]!, archiveId: uuid(n + 1)});
  }
  const history = messages.map((m, i) =>
    entries.some(e => e.index === i) ? {...m, content: '[pruned earlier read output]'} : m,
  );
  for (const [id, text] of [
    ['x1', 'FAIL at src/f200.ts:42'],
    ['x2', 'ok'],
  ] as const) {
    history.push({role: 'assistant', content: '', toolCalls: [call(id, 'exec_command', {cmd: 'bun test'})]});
    history.push({role: 'tool', toolCallId: id, toolName: 'exec_command', content: text});
  }
  const started = performance.now();
  const frame = new PruneRecall(50_000).plan({entries, history, frameBudgetTokens: 2_000});
  const elapsed = performance.now() - started;
  console.log(`plan() over 256 entries: ${elapsed.toFixed(1)} ms, frame tokens ${frame?.tokens}`);
  expect(frame?.message.content).toContain('src/f200.ts');
  expect(estimateTextTokens(frame!.message.content)).toBeLessThanOrEqual(2_000);
  expect(elapsed).toBeLessThan(750);
});

test('host notices appended after the user message do not displace the user request as a signal', () => {
  const built = build(SCENARIOS[1]!);
  const history = [
    ...built.projected,
    {role: 'user' as const, content: '[Lesson from past mistakes] Verify through the normal tool permissions.'},
  ];
  const frame = new PruneRecall(50_000).plan({entries: built.entries, history, frameBudgetTokens: 2_000});
  expect(frame?.message.content).toContain('NEEDLE-DISCOUNT-71');
});
