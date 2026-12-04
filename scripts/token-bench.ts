/**
 * Same-scenario request-size and prompt-cache benchmark for Cosmew and OpenCode.
 *
 * Usage: bun scripts/token-bench.ts cosmew|opencode [--json]
 * Set COSMEW_OPT_MODE=off for a Cosmew ablation run on the same scripted workload.
 *
 * A local OpenAI-compatible fake provider scripts the same agent task for both tools (grep → read →
 * read → edit → answer, then a second turn read → edit → answer). It records every request body the
 * tool sends and reports, per request: estimated tokens and the longest prefix shared with
 * the previous main request (what an implicit prefix cache can reuse), and the uncached remainder.
 * Both tools use Cosmew's UTF-8 estimate. No network beyond 127.0.0.1 and no real credentials are used.
 */
import {cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {estimateTextTokens, estimateUtf8Tokens} from '@cosmew/contracts';

const target = (process.argv[2] ?? 'cosmew') as 'cosmew' | 'opencode';
const asJson = process.argv.includes('--json');
const repo = resolve(import.meta.dir, '..');

// ---------------------------------------------------------------- fixture workspace
function fixture(work: string) {
  mkdirSync(join(work, 'src'), {recursive: true});
  mkdirSync(join(work, 'tests'), {recursive: true});
  const filler = (name: string, n: number) =>
    Array.from(
      {length: n},
      (_, i) =>
        `/** ${name} helper ${i}: keeps realistic file sizes for the benchmark. */\nexport function ${name}Helper${i}(value: number): number {\n  return value * ${i + 1} + ${i};\n}\n`,
    ).join('\n');
  writeFileSync(
    join(work, 'src/cart.ts'),
    `import {taxFor} from './tax';\n\nexport interface Item {\n  price: number;\n  qty: number;\n}\n\nexport function computeTotal(items: Item[]): number {\n  let sum = 0;\n  for (const item of items) sum += item.price * item.qty;\n  return sum + taxFor(sum);\n}\n\n${filler('cart', 40)}`,
  );
  writeFileSync(
    join(work, 'src/tax.ts'),
    `export const RATE = 0.1;\n\nexport function taxFor(amount: number): number {\n  return amount * RATE;\n}\n\n${filler('tax', 30)}`,
  );
  writeFileSync(
    join(work, 'tests/cart.test.ts'),
    `import {computeTotal} from '../src/cart';\n\nexport function checkTotal() {\n  return computeTotal([{price: 10, qty: 2}]) === 22;\n}\n`,
  );
  for (let i = 0; i < 12; i++) writeFileSync(join(work, `src/module${i}.ts`), filler(`module${i}`, 25));
  writeFileSync(join(work, 'README.md'), '# Shop\n\nA tiny cart library used by the token benchmark.\n');
  writeFileSync(join(work, 'package.json'), JSON.stringify({name: 'shop', version: '1.0.0', type: 'module'}, null, 2));
  Bun.spawnSync(['git', 'init', '-q'], {cwd: work});
  Bun.spawnSync(['git', 'add', '-A'], {cwd: work});
  Bun.spawnSync(['git', '-c', 'user.email=b@b', '-c', 'user.name=b', 'commit', '-qm', 'init'], {cwd: work});
}

// ---------------------------------------------------------------- scripted fake model
type Tool = {type?: string; function?: {name: string; parameters?: {properties?: Record<string, unknown>}}};
type Body = {stream?: boolean; tools?: Tool[]; messages?: {role: string; content?: unknown}[]};
type Step = {tool: string; args: Record<string, string>} | {text: string};

const TURN1 = 'Find where the cart total is computed and make it round to 2 decimals. Be brief.';
const TURN2 = 'Now update tests/cart.test.ts so it checks a rounded value. Be brief.';
const SCRIPT1: Step[] = [
  {tool: 'grep', args: {pattern: 'computeTotal'}},
  {tool: 'read', args: {path: 'src/cart.ts'}},
  {tool: 'read', args: {path: 'src/tax.ts'}},
  {
    tool: 'edit',
    args: {
      path: 'src/cart.ts',
      old: '  return sum + taxFor(sum);',
      new: '  return Math.round((sum + taxFor(sum)) * 100) / 100;',
    },
  },
  {text: 'Done: computeTotal in src/cart.ts now rounds to 2 decimals.'},
];
const SCRIPT2: Step[] = [
  {tool: 'read', args: {path: 'tests/cart.test.ts'}},
  {
    tool: 'edit',
    args: {
      path: 'tests/cart.test.ts',
      old: '=== 22;',
      new: '=== 22.0;',
    },
  },
  {text: 'Done: the test checks the rounded total.'},
];

function propNames(tool: Tool | undefined) {
  return Object.keys(tool?.function?.parameters?.properties ?? {});
}
function pick(names: string[], ...candidates: string[]) {
  return candidates.find(c => names.includes(c)) ?? candidates[0]!;
}
/** Map the script's neutral arguments onto the tool's own schema names. */
function argsFor(step: {tool: string; args: Record<string, string>}, tools: Tool[], work: string) {
  const tool = tools.find(t => t.function?.name === step.tool);
  const names = propNames(tool);
  const abs = (p: string) => (names.includes('filePath') ? join(work, p) : p);
  if (step.tool === 'grep') return {[pick(names, 'pattern')]: step.args.pattern};
  if (step.tool === 'read') return {[pick(names, 'path', 'filePath', 'file_path')]: abs(step.args.path!)};
  return {
    [pick(names, 'path', 'filePath', 'file_path')]: abs(step.args.path!),
    [pick(names, 'old_string', 'oldString')]: step.args.old,
    [pick(names, 'new_string', 'newString')]: step.args.new,
  };
}

interface Recorded {
  main: boolean;
  bytes: number;
  toolsBytes: number;
  systemBytes: number;
  messages: number;
  serialized: string;
}
const recorded: Recorded[] = [];

function serialize(body: Body) {
  // Prefix caches see the prompt as tools, then messages in order; keep the tool's own key order.
  return JSON.stringify(body.tools ?? []) + '\n' + (body.messages ?? []).map(m => JSON.stringify(m)).join('\n');
}
function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(part => (part as {text?: string}).text ?? '').join('');
  return '';
}

function startServer(work: string) {
  let callId = 0;
  return Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    idleTimeout: 120,
    async fetch(request) {
      if (request.method === 'GET')
        return Response.json({object: 'list', data: [{id: 'bench-model', object: 'model'}]});
      const body = (await request.json().catch(() => ({}))) as Body;
      const messages = body.messages ?? [];
      const main = (body.tools?.length ?? 0) > 0;
      const serialized = serialize(body);
      recorded.push({
        main,
        bytes: Buffer.byteLength(serialized),
        toolsBytes: Buffer.byteLength(JSON.stringify(body.tools ?? [])),
        systemBytes: messages
          .filter(m => m.role === 'system')
          .reduce((n, m) => n + Buffer.byteLength(JSON.stringify(m)), 0),
        messages: messages.length,
        serialized,
      });
      let step: Step = {text: 'Bench title'};
      if (main) {
        const users = messages.filter(m => m.role === 'user').map(m => textOf(m.content));
        const second = users.some(u => u.includes('tests/cart.test.ts so it checks'));
        const lastUser = messages.map(m => m.role).lastIndexOf('user');
        const toolResults = messages.slice(lastUser + 1).filter(m => m.role === 'tool').length;
        const script = second ? SCRIPT2 : SCRIPT1;
        step = script[Math.min(toolResults, script.length - 1)]!;
      }
      const base = {id: 'b', object: 'chat.completion.chunk', created: 1, model: 'bench-model'};
      const usage = {prompt_tokens: estimateTextTokens(serialized), completion_tokens: 20, total_tokens: 0};
      if (!body.stream) {
        const message =
          'text' in step
            ? {role: 'assistant', content: step.text}
            : {
                role: 'assistant',
                content: null,
                tool_calls: [
                  {
                    id: `call_${++callId}`,
                    type: 'function',
                    function: {name: step.tool, arguments: JSON.stringify(argsFor(step, body.tools ?? [], work))},
                  },
                ],
              };
        return Response.json({
          id: 'x',
          object: 'chat.completion',
          created: 1,
          model: 'bench-model',
          choices: [{index: 0, message, finish_reason: 'text' in step ? 'stop' : 'tool_calls'}],
          usage,
        });
      }
      const chunks: unknown[] = [{...base, choices: [{index: 0, delta: {role: 'assistant', content: ''}}]}];
      if ('text' in step) chunks.push({...base, choices: [{index: 0, delta: {content: step.text}}]});
      else
        chunks.push({
          ...base,
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: `call_${++callId}`,
                    type: 'function',
                    function: {name: step.tool, arguments: JSON.stringify(argsFor(step, body.tools ?? [], work))},
                  },
                ],
              },
            },
          ],
        });
      chunks.push({
        ...base,
        choices: [{index: 0, delta: {}, finish_reason: 'text' in step ? 'stop' : 'tool_calls'}],
        usage,
      });
      const text = chunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';
      return new Response(text, {headers: {'content-type': 'text/event-stream'}});
    },
  });
}

// ---------------------------------------------------------------- runners
const dir = realpathSync(mkdtempSync(join(tmpdir(), `token-bench-${target}-`)));
const home = join(dir, 'home');
const work = join(dir, 'work');
mkdirSync(home, {recursive: true});
mkdirSync(work, {recursive: true});
fixture(work);
const server = startServer(work);
const baseURL = `http://127.0.0.1:${server.port}/v1`;
const log: string[] = [];

async function run(cmd: string[], env: Record<string, string>, cwd: string) {
  const child = Bun.spawn(cmd, {cwd, env, stdout: 'pipe', stderr: 'pipe', stdin: 'ignore'});
  const timer = setTimeout(() => child.kill('SIGKILL'), 120_000);
  const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  clearTimeout(timer);
  const code = await child.exited;
  log.push(`$ ${cmd.slice(-3).join(' ')} → ${code}\n${out.slice(-1500)}\n${err.slice(-1500)}`);
  return code;
}

try {
  if (target === 'cosmew') {
    const state = join(dir, 'state');
    const {startup} = await import('../apps/cli/src/bootstrap/startup');
    const {memoryVault} = await import('../tests/fixtures');
    const {providerSchema} = await import('@cosmew/contracts');
    const app = startup(state, {vault: memoryVault()});
    app.registry.add(
      providerSchema.parse({
        id: 'bench',
        name: 'Bench',
        protocol: 'chat',
        baseURL,
        auth: 'none',
        catalog: 'openai',
        metadataVersion: 1,
        timeoutMs: 60000,
      }),
    );
    await app.accounts.add('bench', 'Bench', {kind: 'none'});
    const client = app.createFutrynClient(work);
    for (const step of ['theme', 'auth', 'security']) client.completeOnboardingStep(step);
    await client.discoverModels();
    client.selectModel('bench-model');
    await app.shutdownCommands();
    app.db.close();
    const env = {
      PATH: process.env.PATH!,
      HOME: home,
      TMPDIR: dir,
      COSMEW_HOME: state,
      COSMEW_MEMORY: '0',
      ...(process.env.COSMEW_OPT_MODE === undefined ? {} : {COSMEW_OPT_MODE: process.env.COSMEW_OPT_MODE}),
    };
    const cli = [process.execPath, join(repo, 'apps/cli/src/index.ts'), 'exec'];
    await run([...cli, '-C', work, '--permission-mode', 'acceptEdits', TURN1], env, work);
    await run([...cli, '-C', work, '--permission-mode', 'acceptEdits', '--continue', TURN2], env, work);
  } else {
    writeFileSync(
      join(work, 'opencode.json'),
      JSON.stringify({
        $schema: 'https://opencode.ai/config.json',
        model: 'bench/bench-model',
        small_model: 'bench/bench-model',
        autoupdate: false,
        share: 'disabled',
        provider: {
          bench: {
            npm: '@ai-sdk/openai-compatible',
            name: 'Bench',
            options: {baseURL, apiKey: 'bench'},
            models: {
              'bench-model': {
                name: 'Bench model',
                tool_call: true,
                reasoning: false,
                limit: {context: 200000, output: 8192},
              },
            },
          },
        },
      }),
    );
    Bun.spawnSync(['git', 'add', '-A'], {cwd: work});
    Bun.spawnSync(['git', '-c', 'user.email=b@b', '-c', 'user.name=b', 'commit', '-qm', 'config'], {cwd: work});
    const env = {
      PATH: process.env.PATH!,
      HOME: home,
      TMPDIR: dir,
      XDG_CONFIG_HOME: join(home, '.config'),
      XDG_DATA_HOME: join(home, '.local/share'),
      XDG_STATE_HOME: join(home, '.local/state'),
      XDG_CACHE_HOME: process.env.BENCH_CACHE ?? join(home, '.cache'),
      OPENCODE_DISABLE_AUTOUPDATE: '1',
      OPENCODE_DISABLE_LSP_DOWNLOAD: 'true',
    };
    await run(['opencode', 'run', '--standalone', '--auto', TURN1], env, work);
    await run(['opencode', 'run', '--standalone', '--auto', '--continue', TURN2], env, work);
  }

  // ---------------------------------------------------------------- report
  const lcp = (a: string, b: string) => {
    let i = 0;
    const n = Math.min(a.length, b.length);
    while (i < n && a.charCodeAt(i) === b.charCodeAt(i)) i++;
    if (i > 0 && i < a.length && /[\uD800-\uDBFF]/.test(a[i - 1]!)) i--;
    return Buffer.byteLength(a.slice(0, i));
  };
  let previous = '';
  let totalBytes = 0;
  let uncachedBytes = 0;
  const rows = recorded.map((r, index) => {
    totalBytes += r.bytes;
    const shared = r.main && previous ? lcp(previous, r.serialized) : 0;
    uncachedBytes += r.bytes - shared;
    if (r.main) previous = r.serialized;
    return {
      index,
      kind: r.main ? 'main' : 'side',
      messages: r.messages,
      tokens: estimateUtf8Tokens(r.bytes),
      toolsTokens: estimateUtf8Tokens(r.toolsBytes),
      systemTokens: estimateUtf8Tokens(r.systemBytes),
      cachedPct: r.bytes ? Math.round((1000 * shared) / r.bytes) / 10 : 0,
      uncachedTokens: estimateUtf8Tokens(r.bytes - shared),
    };
  });
  const main = rows.filter(r => r.kind === 'main');
  const summary = {
    target,
    requests: rows.length,
    mainRequests: main.length,
    sideRequests: rows.length - main.length,
    totalInputTokens: estimateUtf8Tokens(totalBytes),
    uncachedInputTokens: estimateUtf8Tokens(uncachedBytes),
    cacheReusePct: totalBytes ? Math.round((1000 * (totalBytes - uncachedBytes)) / totalBytes) / 10 : 0,
    firstMainTokens: main[0]?.tokens ?? 0,
    toolSchemaTokens: main[0]?.toolsTokens ?? 0,
    systemTokens: main[0]?.systemTokens ?? 0,
    editsApplied: {
      cart: readFileSync(join(work, 'src/cart.ts'), 'utf8').includes('Math.round'),
      test: readFileSync(join(work, 'tests/cart.test.ts'), 'utf8').includes('22.0'),
    },
  };
  if (asJson) console.log(JSON.stringify({summary, rows}));
  else {
    console.table(rows);
    console.log(summary);
  }
  if (process.env.TOKEN_BENCH_DUMP) {
    mkdirSync(process.env.TOKEN_BENCH_DUMP, {recursive: true});
    recorded.forEach((r, i) => writeFileSync(join(process.env.TOKEN_BENCH_DUMP!, `${target}-${i}.txt`), r.serialized));
    writeFileSync(join(process.env.TOKEN_BENCH_DUMP, `${target}-log.txt`), log.join('\n\n'));
  }
  if (!summary.editsApplied.cart || !summary.editsApplied.test) console.error(log.join('\n\n'));
} finally {
  server.stop(true);
  if (!process.env.TOKEN_BENCH_KEEP) rmSync(dir, {recursive: true, force: true});
  void cpSync;
}
