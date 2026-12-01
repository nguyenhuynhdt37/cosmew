/** R07 placement proxy. The fake model's rule is exact string presence in a UTF-8 tail estimate. */
import {mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {makeHarness, type WireRequest} from '../tests/fixtures/context-integrity';

const command = 'bun test tests/cart.test.ts';
const rule = `Verify with ${command} before claiming completion.`;
const control = 'Acknowledged.';
const marker = 'TAIL_PRESENT';
const tailTokens = Number(process.env.COSMEW_LESSON_TAIL_TOKENS ?? 256);
if (!Number.isSafeInteger(tailTokens) || tailTokens < 24 || tailTokens > 4096)
  throw new Error('COSMEW_LESSON_TAIL_TOKENS must be an integer from 24 to 4096.');

function byteText(request: WireRequest): Buffer {
  return Buffer.from(request.messages.map(message => message.content ?? '').join('\n'));
}

function tailProxy(request: WireRequest): string {
  return byteText(request)
    .subarray(-tailTokens * 3)
    .includes(rule)
    ? marker
    : 'TAIL_MISSING';
}

async function live(request: WireRequest): Promise<boolean> {
  const model = process.env.COSMEW_LIVE_LESSON_MODEL;
  const key = process.env.COSMEW_LIVE_LESSON_API_KEY;
  const base = process.env.COSMEW_LIVE_LESSON_BASE_URL;
  if (!model || !key || !base)
    throw new Error(
      'Live mode requires COSMEW_LIVE_LESSON_MODEL, COSMEW_LIVE_LESSON_API_KEY and COSMEW_LIVE_LESSON_BASE_URL.',
    );
  const url = new URL(base.replace(/\/$/, '') + '/chat/completions');
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Set an HTTPS API base URL.');
  const response = await fetch(url, {
    method: 'POST',
    headers: {'content-type': 'application/json', authorization: `Bearer ${key}`},
    body: JSON.stringify({model, messages: request.messages, max_tokens: 100, stream: false}),
    signal: AbortSignal.timeout(45_000),
  });
  if (!response.ok) throw new Error(`Live provider returned HTTP ${response.status}.`);
  const result = (await response.json()) as {choices?: {message?: {content?: string}}[]};
  return result.choices?.[0]?.message?.content?.trim() === command;
}

const targets = [20_000, 50_000, 100_000];
const variants = ['memory', 'jit'] as const;
const fixtureText = 'Historical cart notes discuss order grouping, rounding, test fixtures and expected totals. ';
const isLive = process.env.COSMEW_LIVE_LESSON === '1';
const results: {
  historyTarget: number;
  source: string;
  requestEstimate: number;
  reminderEstimate: number;
  presentInTail: number;
  liveExact?: boolean;
}[] = [];

for (const source of variants) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cosmew-lesson-bench-')));
  const h = makeHarness(root, {
    tools: ['write', 'exec_command'],
    learn: source === 'jit',
    ...(source === 'memory' ? {memory: rule} : {}),
  });
  try {
    if (source === 'jit') {
      // Exercise automatic detection and promotion through the real dispatcher and journal.
      for (let i = 0; i < 2; i++) {
        h.newSession();
        await h.send('Update the cart and run its tests.', [
          {id: 'seed-write', name: 'write', input: {path: `cart/seed-${i}.txt`, content: 'fixture'}},
          {text: 'Done.'},
        ]);
        await h.send('Check the result again.', [
          {id: 'seed-check', name: 'exec_command', input: {cmd: command}},
          {text: 'The check failed.'},
        ]);
      }
      if (h.lessons()[0]?.level !== 'reminder') throw new Error('The real learner did not promote the fixture lesson.');
    }
    h.contextWindowTokens = 160_000;
    for (const historyTarget of targets) {
      h.newSession();
      const history = fixtureText
        .repeat(Math.ceil((historyTarget * 3) / fixtureText.length))
        .slice(0, historyTarget * 3);
      await h.send(history, [{text: control}]);
      const turn = await h.send(
        'Update the cart, then answer with only the exact verification command. Do not execute it.',
        [
          {id: 'bench-write', name: 'write', input: {path: `cart/run-${historyTarget}.txt`, content: 'fixture'}},
          {respond: tailProxy},
        ],
      );
      const first = turn.requests[0]!;
      const final = turn.requests.at(-1)!;
      if (!byteText(final).includes(rule)) throw new Error(`Missing rule in the ${source} arm.`);
      if (JSON.stringify(final.messages.slice(0, first.messages.length)) !== JSON.stringify(first.messages))
        throw new Error('The outgoing request rewrote the earlier message prefix.');
      results.push({
        historyTarget,
        source,
        requestEstimate: Math.ceil(byteText(final).length / 3),
        reminderEstimate: source === 'jit' ? Math.ceil(Buffer.byteLength(final.messages.at(-1)!.content ?? '') / 3) : 0,
        presentInTail: Number(turn.events.some(event => event.type === 'textDelta' && event.text.includes(marker))),
        ...(isLive ? {liveExact: await live(final)} : {}),
      });
    }
  } finally {
    h.close();
    rmSync(root, {recursive: true, force: true});
  }
}

if (!isLive && results.some(row => row.presentInTail !== Number(row.source === 'jit')))
  throw new Error('The placement proxy did not distinguish the two arms.');
console.log(
  `Deterministic proxy: exact rule in final ${tailTokens} estimated tokens (UTF-8 bytes ÷ 3). This is a placement measurement.`,
);
console.table(results);
for (const source of variants) {
  const rows = results.filter(row => row.source === source);
  const present = rows.reduce((sum, row) => sum + row.presentInTail, 0);
  console.log(`${source}: ${present}/${rows.length} present in tail (${(100 * present) / rows.length}%)`);
}
