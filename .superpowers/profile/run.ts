/**
 * Profiles the real Cosmew TUI process in a PTY while a fake provider streams a long Markdown answer.
 * Usage: bun .superpowers/profile/run.ts <outDir>
 */
import {mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import type {FutrynClient} from '@cosmew/sdk';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {memoryVault} from '../../tests/fixtures';
import {TerminalScreen} from '../../tests/fixtures/terminal-screen';

const outDir = resolve(process.argv[2] ?? '.superpowers/profile/out');
const COLS = 120,
  ROWS = 40;
const CHUNK_MS = 25;
const ANSWER = Array.from({length: 40}, (_, s) =>
  [
    `## Section ${s}`,
    '',
    `This paragraph explains part ${s} of the change with **bold words**, \`inline code\` and a [link](https://example.com). It is long enough to wrap across the terminal width several times so layout work is realistic.`,
    '',
    `- first point about ${s}`,
    `- second point with \`code\``,
    '',
    '```ts',
    `export function step${s}(input: number): number {`,
    `  return input * ${s} + 1; // comment`,
    '}',
    '```',
    '',
  ].join('\n'),
).join('\n');
const tokens = ANSWER.match(/.{1,12}/gs) ?? [];

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cosmew-prof-')));
let streamed = 0;
const server = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  async fetch(request) {
    if (request.method === 'GET') return Response.json({data: [{id: 'prof-model'}]});
    const body = (await request.json()) as {stream?: boolean};
    const base = {id: 'p', object: 'chat.completion.chunk', created: 1, model: 'prof-model'};
    if (!body.stream)
      return Response.json({
        id: 'probe',
        object: 'chat.completion',
        created: 1,
        model: 'prof-model',
        choices: [{index: 0, message: {role: 'assistant', content: 'ok'}, finish_reason: 'stop'}],
        usage: {prompt_tokens: 1, completion_tokens: 1, total_tokens: 2},
      });
    const enc = (v: unknown) => new TextEncoder().encode(`data: ${JSON.stringify(v)}\n\n`);
    return new Response(
      new ReadableStream<Uint8Array>({
        async start(c) {
          for (const t of tokens) {
            c.enqueue(enc({...base, choices: [{index: 0, delta: {content: t}, finish_reason: null}]}));
            streamed++;
            await Bun.sleep(CHUNK_MS);
          }
          c.enqueue(enc({...base, choices: [{index: 0, delta: {content: '\nSTREAM_DONE'}, finish_reason: null}]}));
          c.enqueue(
            enc({
              ...base,
              choices: [{index: 0, delta: {}, finish_reason: 'stop'}],
              usage: {prompt_tokens: 1, completion_tokens: 1, total_tokens: 2},
            }),
          );
          c.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));
          c.close();
        },
      }),
      {headers: {'content-type': 'text/event-stream'}},
    );
  },
});

const app = startup(join(dir, 'state'), {vault: memoryVault()});
const {providerSchema} = await import('@cosmew/contracts');
app.registry.add(
  providerSchema.parse({
    id: 'prof',
    name: 'Profile fixture',
    protocol: 'chat',
    baseURL: `http://127.0.0.1:${server.port}/v1`,
    auth: 'none',
    catalog: 'openai',
    metadataVersion: 1,
    timeoutMs: 60000,
  }),
);
await app.accounts.add('prof', 'Profile', {kind: 'none'});
const client: FutrynClient = app.createFutrynClient(dir);
for (const step of ['theme', 'auth', 'security']) client.completeOnboardingStep(step);
await client.discoverModels();
client.selectModel('prof-model');

let output = '';
let bytes = 0;
let writes = 0;
let frames = 0;
const screen = new TerminalScreen(COLS, ROWS);
const terminal = new Bun.Terminal({
  cols: COLS,
  rows: ROWS,
  data(_t, chunk) {
    bytes += chunk.byteLength;
    writes++;
    frames += (
      Buffer.from(chunk)
        .toString('latin1')
        .match(/\x1b\[\?2026h/g) ?? []
    ).length;
    screen.write(chunk);
    output = (output + Buffer.from(chunk).toString('utf8')).slice(-200000);
  },
});
const child = Bun.spawn(
  [
    process.execPath,
    '--cpu-prof',
    '--cpu-prof-md',
    `--cpu-prof-dir=${outDir}`,
    '--cpu-prof-name=tui.cpuprofile',
    resolve('apps/cli/src/index.ts'),
    'tui',
  ],
  {
    cwd: dir,
    terminal,
    env: {
      PATH: process.env.PATH!,
      HOME: dir,
      TMPDIR: dir,
      COSMEW_HOME: join(dir, 'state'),
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      COSMEW_COMMAND_BACKEND: 'none',
      ...(process.env.PROF_NODE_ENV ? {NODE_ENV: process.env.PROF_NODE_ENV} : {}),
    },
  },
);
const has = (t: string) => output.includes(t) || screen.text().includes(t);
const wait = async (t: string, ms = 20000) => {
  const end = Date.now() + ms;
  while (!has(t) && Date.now() < end) await Bun.sleep(3);
  if (!has(t)) throw new Error(`timeout waiting for ${t}\n${screen.text()}`);
};
const phase: Record<string, {ms: number; bytes: number; writes: number; frames?: number; cpuMs?: number}> = {};
const cpu = () => {
  const out = Bun.spawnSync(['ps', '-o', 'time=', '-p', String(child.pid)])
    .stdout.toString()
    .trim();
  const [m, s] = out.split(':');
  return (Number(m) * 60 + Number(s)) * 1000;
};
async function measure(name: string, fn: () => Promise<void>) {
  const b = bytes,
    w = writes,
    f = frames,
    t = performance.now(),
    c = cpu();
  await fn();
  phase[name] = {
    ms: Math.round(performance.now() - t),
    bytes: bytes - b,
    writes: writes - w,
    frames: frames - f,
    cpuMs: Math.round(cpu() - c),
  };
}
try {
  await wait('Accessing workspace:');
  await Bun.sleep(300);
  terminal.write('\x1b[A');
  await Bun.sleep(80);
  terminal.write('\r');
  await wait('manual mode on');
  await measure('idle 2s (no turn)', () => Bun.sleep(2000));
  terminal.write('write the answer');
  await Bun.sleep(100);
  terminal.write('\r');
  await wait('Section 0');
  const typing: number[] = [];
  await measure('stream + typing', async () => {
    let draft = '';
    for (const part of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j']) {
      draft += part;
      const t = performance.now();
      terminal.write(part);
      await wait(draft, 5000);
      typing.push(Math.round(performance.now() - t));
      await Bun.sleep(150);
    }
  });
  await measure('stream rest', () => wait('STREAM_DONE', 120000));
  await Bun.sleep(500);
  await measure('idle 2s (after turn)', () => Bun.sleep(2000));
  const scroll: number[] = [];
  await measure('PgUp x10', async () => {
    for (let i = 0; i < 10; i++) {
      const before = screen.text();
      const t = performance.now();
      terminal.write('\x1b[5~');
      const end = Date.now() + 3000;
      while (screen.text() === before && Date.now() < end) await Bun.sleep(2);
      scroll.push(Math.round(performance.now() - t));
      await Bun.sleep(60);
    }
  });
  console.log(JSON.stringify({tokens: tokens.length, streamed, chunkMs: CHUNK_MS, typing, scroll, phase}, null, 1));
  terminal.write('\x15');
  for (const _ of [1, 2, 3]) {
    terminal.write('\x03');
    await Bun.sleep(300);
  }
  const timer = setTimeout(() => child.kill('SIGINT'), 5000);
  await child.exited;
  clearTimeout(timer);
} finally {
  child.kill('SIGKILL');
  await child.exited;
  terminal.close();
  await app.shutdownCommands();
  app.db.close();
  server.stop(true);
  rmSync(dir, {recursive: true, force: true});
}
