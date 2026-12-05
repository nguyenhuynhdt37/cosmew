/**
 * Benchmark TUI streaming trên PTY 120×40 cho Cosmew, OpenCode và Codex CLI
 * dùng chung cấu hình mock /v1/responses SSE (40 sections Markdown @ 25 ms/chunk).
 *
 * Chạy thử 1 vòng:  bun benchmarks/runners/tui_stream_bench.ts --repeats 1
 * Chạy chính thức:  bun benchmarks/runners/tui_stream_bench.ts --repeats 5
 */
import {existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {TerminalScreen} from '../../tests/fixtures/terminal-screen';

type Agent = 'cosmew' | 'opencode' | 'codex';
const ALL_AGENTS: readonly Agent[] = ['cosmew', 'opencode', 'codex'];
const COLS = 120;
const ROWS = 40;
const CHUNK_MS = 25;
const PROMPT_TEXT = 'write the answer';
const STREAM_MARKER = 'STREAM_DONE';
const TYPE_CHARS = ['q', 'z', 'x', 'w', 'v', 'k', 'j', 'y', 'p', 'm'];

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

const TOKENS = ANSWER.match(/.{1,28}/gs) ?? [];

function percentile(values: number[], p: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return Math.round((sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (idx - lo)) * 100) / 100;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function cpuOf(pid: number): number {
  try {
    const out = Bun.spawnSync(['/bin/ps', '-o', 'time=', '-p', String(pid)])
      .stdout.toString()
      .trim();
    if (!out) return 0;
    const parts = out.split(/[-:]/);
    if (parts.length === 2) {
      return (Number(parts[0]) * 60 + Number(parts[1])) * 1000;
    }
    if (parts.length === 3) {
      return (Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2])) * 1000;
    }
    return 0;
  } catch {
    return 0;
  }
}

function descendants(pid: number): number[] {
  try {
    const kids = Bun.spawnSync(['pgrep', '-P', String(pid)])
      .stdout.toString()
      .split('\n')
      .filter(Boolean)
      .map(Number)
      .filter(n => Number.isFinite(n) && n > 0);
    return kids.flatMap(k => [k, ...descendants(k)]);
  } catch {
    return [];
  }
}

function treePids(rootPid: number): number[] {
  return [rootPid, ...descendants(rootPid)];
}

function sampleTreeRssKiB(rootPid: number): {rssKiB: number; cpuMs: number; count: number} {
  const pids = treePids(rootPid);
  if (!pids.length) return {rssKiB: 0, cpuMs: 0, count: 0};
  let rssKiB = 0;
  let cpuMs = 0;
  for (const pid of pids) {
    try {
      const out = Bun.spawnSync(['/bin/ps', '-o', 'rss=,time=', '-p', String(pid)])
        .stdout.toString()
        .trim();
      if (!out) continue;
      const [rssStr, timeStr] = out.split(/\s+/);
      rssKiB += Number(rssStr ?? 0) || 0;
      if (timeStr) {
        const parts = timeStr.split(/[-:]/);
        if (parts.length === 2) cpuMs += (Number(parts[0]) * 60 + Number(parts[1])) * 1000;
        else if (parts.length === 3)
          cpuMs += (Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2])) * 1000;
      }
    } catch {
      // ignore exited pid
    }
  }
  return {rssKiB, cpuMs, count: pids.length};
}

function sseEncode(eventName: string, data: unknown): Uint8Array {
  return new TextEncoder().encode(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
}

function makeMockServer() {
  let streamRequests = 0;
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    idleTimeout: 120,
    async fetch(request) {
      const url = new URL(request.url);
      if (request.method === 'GET' && url.pathname.endsWith('/models')) {
        return Response.json({
          object: 'list',
          data: [{id: 'gpt-6-sol', object: 'model', created: 1, owned_by: 'bench'}],
        });
      }
      if (request.method === 'GET' && url.pathname.includes('/models/')) {
        return Response.json({id: 'gpt-6-sol', object: 'model', created: 1, owned_by: 'bench'});
      }

      const body = (await request.json().catch(() => ({}))) as {
        stream?: boolean;
        model?: string;
        input?: unknown;
        messages?: unknown;
      };
      const raw = JSON.stringify(body);
      const isMain = raw.includes(PROMPT_TEXT) && (raw.length > 1500 || streamRequests === 0);

      if (url.pathname.endsWith('/responses')) {
        const respId = `resp_bench_${Date.now()}`;
        const msgId = `msg_bench_${Date.now()}`;
        const createdAt = 1760000000;
        const shortResp = {
          id: respId,
          object: 'response',
          created_at: createdAt,
          model: 'gpt-6-sol',
          status: 'completed',
          output: [
            {
              id: msgId,
              type: 'message',
              role: 'assistant',
              status: 'completed',
              content: [{type: 'output_text', text: 'ok', annotations: []}],
            },
          ],
          error: null,
          incomplete_details: null,
          usage: {
            input_tokens: 20,
            input_tokens_details: {cached_tokens: 0},
            output_tokens: 2,
            output_tokens_details: {reasoning_tokens: 0},
            total_tokens: 22,
          },
        };
        if (body.stream !== true) {
          return Response.json(shortResp);
        }
        const parts = isMain && streamRequests++ === 0 ? [...TOKENS, `\n${STREAM_MARKER}`] : ['Bench title'];
        const fullText = parts.join('');
        return new Response(
          new ReadableStream<Uint8Array>({
            async start(controller) {
              controller.enqueue(
                sseEncode('response.created', {
                  type: 'response.created',
                  response: {
                    id: respId,
                    object: 'response',
                    created_at: createdAt,
                    model: 'gpt-6-sol',
                    status: 'in_progress',
                    output: [],
                    error: null,
                    incomplete_details: null,
                  },
                }),
              );
              controller.enqueue(
                sseEncode('response.output_item.added', {
                  type: 'response.output_item.added',
                  output_index: 0,
                  item: {id: msgId, type: 'message', role: 'assistant', status: 'in_progress', content: []},
                }),
              );
              controller.enqueue(
                sseEncode('response.content_part.added', {
                  type: 'response.content_part.added',
                  item_id: msgId,
                  output_index: 0,
                  content_index: 0,
                  part: {type: 'output_text', text: '', annotations: []},
                }),
              );
              for (const part of parts) {
                controller.enqueue(
                  sseEncode('response.output_text.delta', {
                    type: 'response.output_text.delta',
                    item_id: msgId,
                    output_index: 0,
                    content_index: 0,
                    delta: part,
                  }),
                );
                if (parts.length > 1) {
                  await Bun.sleep(CHUNK_MS);
                }
              }
              controller.enqueue(
                sseEncode('response.output_item.done', {
                  type: 'response.output_item.done',
                  output_index: 0,
                  item: {
                    id: msgId,
                    type: 'message',
                    role: 'assistant',
                    status: 'completed',
                    content: [{type: 'output_text', text: fullText, annotations: []}],
                  },
                }),
              );
              controller.enqueue(
                sseEncode('response.completed', {
                  type: 'response.completed',
                  response: {
                    ...shortResp,
                    output: [
                      {
                        id: msgId,
                        type: 'message',
                        role: 'assistant',
                        status: 'completed',
                        content: [{type: 'output_text', text: fullText, annotations: []}],
                      },
                    ],
                    usage: {
                      input_tokens: 1500,
                      input_tokens_details: {cached_tokens: 0},
                      output_tokens: parts.length,
                      output_tokens_details: {reasoning_tokens: 0},
                      total_tokens: 1500 + parts.length,
                    },
                  },
                }),
              );
              controller.close();
            },
          }),
          {headers: {'content-type': 'text/event-stream'}},
        );
      }

      // Fallback /v1/chat/completions
      const base = {id: 'chatcmpl_bench', object: 'chat.completion.chunk', created: 1, model: 'gpt-6-sol'};
      if (body.stream !== true) {
        return Response.json({
          id: 'chatcmpl_bench',
          object: 'chat.completion',
          created: 1,
          model: 'gpt-6-sol',
          choices: [{index: 0, message: {role: 'assistant', content: 'ok'}, finish_reason: 'stop'}],
          usage: {prompt_tokens: 10, completion_tokens: 1, total_tokens: 11},
        });
      }
      const enc = (v: unknown) => new TextEncoder().encode(`data: ${JSON.stringify(v)}\n\n`);
      const parts = isMain && streamRequests++ === 0 ? [...TOKENS, `\n${STREAM_MARKER}`] : ['Bench title'];
      return new Response(
        new ReadableStream<Uint8Array>({
          async start(controller) {
            controller.enqueue(
              enc({...base, choices: [{index: 0, delta: {role: 'assistant', content: ''}, finish_reason: null}]}),
            );
            for (const part of parts) {
              controller.enqueue(enc({...base, choices: [{index: 0, delta: {content: part}, finish_reason: null}]}));
              if (parts.length > 1) await Bun.sleep(CHUNK_MS);
            }
            controller.enqueue(
              enc({
                ...base,
                choices: [{index: 0, delta: {}, finish_reason: 'stop'}],
                usage: {prompt_tokens: 1500, completion_tokens: parts.length, total_tokens: 1500 + parts.length},
              }),
            );
            controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));
            controller.close();
          },
        }),
        {headers: {'content-type': 'text/event-stream'}},
      );
    },
  });
  return {
    server,
    baseURL: `http://127.0.0.1:${server.port}/v1`,
    reset() {
      streamRequests = 0;
    },
  };
}

async function runSingle(agent: Agent, repeat: number, batchId: string) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `tui-bench-${agent}-`)));
  const home = join(dir, 'home');
  const work = join(dir, 'work');
  const scratch = join(dir, 'tmp');
  mkdirSync(home, {recursive: true, mode: 0o700});
  mkdirSync(work, {recursive: true, mode: 0o700});
  mkdirSync(scratch, {recursive: true, mode: 0o700});
  const mock = makeMockServer();

  let cmd: string[] = [];
  let env: Record<string, string> = {};
  let shutdownCosmew = async () => {};

  if (agent === 'cosmew') {
    const stateDir = join(dir, 'cosmew-home');
    mkdirSync(stateDir, {recursive: true, mode: 0o700});
    const {startup} = await import('../../apps/cli/src/bootstrap/startup');
    const {memoryVault} = await import('../../tests/fixtures');
    const {providerSchema} = await import('@cosmew/contracts');
    const app = startup(stateDir, {vault: memoryVault()});
    app.registry.add(
      providerSchema.parse({
        id: 'bench',
        name: 'Benchmark Responses',
        protocol: 'responses',
        baseURL: mock.baseURL,
        auth: 'none',
        catalog: 'manual',
        models: ['gpt-6-sol'],
        metadataVersion: 1,
        timeoutMs: 60000,
      }),
    );
    await app.accounts.add('bench', 'Bench', {kind: 'none'});
    const client = app.createFutrynClient(work);
    for (const step of ['theme', 'auth', 'security']) client.completeOnboardingStep(step);
    await client.discoverModels();
    client.selectModel('gpt-6-sol');
    shutdownCosmew = async () => {
      await app.shutdownCommands();
      app.db.close();
    };
    const cosmewBin = Bun.which('cosmew') ?? resolve('apps/cli/src/index.ts');
    cmd = cosmewBin.endsWith('.ts')
      ? [process.execPath, cosmewBin, 'tui', '--standalone']
      : [cosmewBin, 'tui', '--standalone'];
    env = {
      PATH: process.env.PATH!,
      HOME: home,
      USER: 'benchmark',
      TMPDIR: scratch,
      COSMEW_HOME: stateDir,
      COSMEW_STANDALONE: '1',
      COSMEW_COMMAND_BACKEND: 'none',
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      LANG: 'en_US.UTF-8',
      COLUMNS: String(COLS),
      LINES: String(ROWS),
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
    };
  } else if (agent === 'opencode') {
    const cfgPath = join(dir, 'opencode.json');
    writeFileSync(
      cfgPath,
      JSON.stringify({
        $schema: 'https://opencode.ai/config.json',
        model: 'openai/gpt-6-sol',
        small_model: 'openai/gpt-6-sol',
        autoupdate: false,
        share: 'disabled',
        agent: {
          title: {disable: true},
          summary: {disable: true},
        },
        provider: {
          openai: {
            npm: '@ai-sdk/openai',
            options: {baseURL: mock.baseURL, apiKey: 'bench-key'},
            models: {
              'gpt-6-sol': {
                id: 'gpt-6-sol',
                name: 'GPT-6-Sol',
                tool_call: false,
                reasoning: true,
                limit: {context: 272000, input: 272000, output: 128000},
                options: {serviceTier: 'priority'},
                variants: {
                  medium: {reasoningEffort: 'medium', serviceTier: 'priority'},
                },
              },
            },
          },
        },
      }),
    );
    const ocBin = Bun.which('opencode') ?? 'opencode';
    cmd = [ocBin, '--standalone', work];
    env = {
      PATH: process.env.PATH!,
      HOME: home,
      USER: 'benchmark',
      TMPDIR: scratch,
      XDG_CONFIG_HOME: join(home, '.config'),
      XDG_DATA_HOME: join(home, '.local/share'),
      XDG_STATE_HOME: join(home, '.local/state'),
      XDG_CACHE_HOME: join(home, '.cache'),
      OPENCODE_CONFIG: cfgPath,
      OPENCODE_DISABLE_AUTOUPDATE: '1',
      OPENCODE_DISABLE_MODELS_FETCH: '1',
      OPENCODE_DISABLE_LSP_DOWNLOAD: 'true',
      OPENAI_API_KEY: 'bench-key',
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      LANG: 'en_US.UTF-8',
      COLUMNS: String(COLS),
      LINES: String(ROWS),
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
    };
  } else {
    const codexHome = join(home, '.codex');
    mkdirSync(codexHome, {recursive: true, mode: 0o700});
    writeFileSync(
      join(codexHome, 'config.toml'),
      [
        'model = "gpt-6-sol"',
        'model_reasoning_effort = "medium"',
        'service_tier = "priority"',
        'model_provider = "benchmark"',
        'web_search = "disabled"',
        'mcp_servers = {}',
        '',
        '[model_providers.benchmark]',
        'name = "Benchmark Responses"',
        `base_url = ${JSON.stringify(mock.baseURL)}`,
        'wire_api = "responses"',
        'experimental_bearer_token = "bench-key"',
        'supports_websockets = false',
        'request_max_retries = 0',
        'stream_max_retries = 0',
        '',
        `[projects.${JSON.stringify(work)}]`,
        'trust_level = "trusted"',
      ].join('\n'),
    );
    const codexBin = Bun.which('codex') ?? 'codex';
    cmd = [
      codexBin,
      '--cd',
      work,
      '--disable',
      'daemon_auto_start',
      '--disable',
      'multi_agent',
      '--sandbox',
      'read-only',
      '--ask-for-approval',
      'never',
    ];
    env = {
      PATH: process.env.PATH!,
      HOME: home,
      USER: 'benchmark',
      TMPDIR: scratch,
      CODEX_HOME: codexHome,
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      LANG: 'en_US.UTF-8',
      COLUMNS: String(COLS),
      LINES: String(ROWS),
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
    };
  }

  let ptyBytes = 0;
  let syncFrames = 0;
  let streamingActive = false;
  const streamChunkTimes: number[] = [];
  const screen = new TerminalScreen(COLS, ROWS);

  const terminal = new Bun.Terminal({
    cols: COLS,
    rows: ROWS,
    data(term, chunk) {
      const now = performance.now();
      ptyBytes += chunk.byteLength;
      const latin = Buffer.from(chunk).toString('latin1');
      syncFrames += (latin.match(/\x1b\[\?2026h/g) ?? []).length;

      if (latin.includes('\x1b[6n')) term.write('\x1b[1;1R');
      if (latin.includes('\x1b[?u')) term.write('\x1b[?0u');
      if (latin.includes('\x1b[c')) term.write('\x1b[?62;c');
      if (latin.includes('\x1b]10;?')) term.write('\x1b]10;rgb:ffff/ffff/ffff\x07');
      if (latin.includes('\x1b]11;?')) term.write('\x1b]11;rgb:0000/0000/0000\x07');

      screen.write(chunk);
      if (streamingActive) {
        streamChunkTimes.push(now);
      }
    },
  });

  const child = Bun.spawn(cmd, {cwd: work, terminal, env});
  let peakRssKiB = 0;
  const rssSamplesMiB: number[] = [];
  let maxCpuMs = 0;
  let maxProcesses = 1;
  let stopSampling = false;

  const sampler = (async () => {
    while (!stopSampling) {
      const s = sampleTreeRssKiB(child.pid);
      if (s.rssKiB > 0) {
        rssSamplesMiB.push(s.rssKiB / 1024);
        if (s.rssKiB > peakRssKiB) peakRssKiB = s.rssKiB;
      }
      if (s.cpuMs > maxCpuMs) maxCpuMs = s.cpuMs;
      if (s.count > maxProcesses) maxProcesses = s.count;
      await Bun.sleep(150);
    }
  })();

  const has = (substr: string | RegExp) => {
    const txt = screen.text();
    return typeof substr === 'string' ? txt.includes(substr) : substr.test(txt);
  };
  const wait = async (cond: string | RegExp | (() => boolean), timeoutMs = 30000, label = 'condition') => {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (typeof cond === 'function' ? cond() : has(cond)) return;
      await Bun.sleep(5);
    }
    throw new Error(`Timeout waiting for ${label}\n--- SCREEN ---\n${screen.text()}`);
  };

  const startedAt = performance.now();
  let firstScreenMs: number | null = null;
  let readyMs: number | null = null;
  let idleRssMiB: number | null = null;
  let firstTokenEchoMs: number | null = null;
  let streamDurationMs: number | null = null;
  let cancelLatencyMs: number | null = null;
  const typingSamples: number[] = [];
  let status = 'OK';
  let errorDetail: string | null = null;

  try {
    if (agent === 'cosmew') {
      await wait('Accessing workspace:', 25000, 'cosmew workspace gate');
      firstScreenMs = round2(performance.now() - startedAt);
      await Bun.sleep(250);
      terminal.write('\x1b[A');
      await Bun.sleep(80);
      terminal.write('\r');
      await wait('manual mode on', 25000, 'cosmew main prompt');
    } else if (agent === 'opencode') {
      await wait(
        () => /Ask anything|opencode|GPT-6-Sol/i.test(screen.text()) && screen.text().trim().length > 25,
        25000,
        'opencode first screen',
      );
      firstScreenMs = round2(performance.now() - startedAt);
      await wait(/Ask anything/i, 25000, 'opencode ready input');
      await Bun.sleep(2000);
    } else {
      await wait(
        () =>
          /OpenAI Codex/i.test(screen.text()) &&
          /gpt-6-sol/i.test(screen.text()) &&
          screen.text().includes('Ask Codex to do anything'),
        25000,
        'codex first screen',
      );
      firstScreenMs = round2(performance.now() - startedAt);
      await Bun.sleep(1000);
    }

    readyMs = round2(performance.now() - startedAt);
    const idleSample = sampleTreeRssKiB(child.pid);
    idleRssMiB = round2(idleSample.rssKiB / 1024);

    // Gửi prompt và Enter
    terminal.write(PROMPT_TEXT);
    await Bun.sleep(180);
    const submitAt = performance.now();
    terminal.write('\r');

    await wait('Section 0', 45000, `${agent} Section 0`);
    firstTokenEchoMs = round2(performance.now() - submitAt);
    streamingActive = true;
    const streamStart = performance.now();

    // Kiểm tra độ trễ gõ phím khi đang stream Markdown 25ms/chunk (gõ @@ làm neo tránh trùng chữ đang stream)
    terminal.write('@@');
    await wait('@@', 3000, `${agent} typing anchor`);
    await Bun.sleep(120);
    let draft = '@@';
    for (const ch of TYPE_CHARS) {
      draft += ch;
      const t0 = performance.now();
      terminal.write(ch);
      const deadline = Date.now() + 1500;
      let echoed = false;
      while (Date.now() < deadline) {
        if (screen.text().includes(draft)) {
          echoed = true;
          break;
        }
        await Bun.sleep(2);
      }
      typingSamples.push(echoed ? round2(performance.now() - t0) : -1);
      await Bun.sleep(150);
    }

    await wait(STREAM_MARKER, 150000, `${agent} ${STREAM_MARKER}`);
    streamingActive = false;
    streamDurationMs = round2(performance.now() - streamStart);
    await Bun.sleep(250);
    // Xoá bản nháp vừa gõ để phép đo Ctrl+C / thoát được công bằng
    terminal.write('\x15');
    await Bun.sleep(80);

    // Đo độ trễ thoát bằng Ctrl+C (tối đa 3 lần cách nhau 120 ms)
    const cancelStart = performance.now();
    terminal.write('\x03');
    let exited = await Promise.race([child.exited.then(() => true), Bun.sleep(150).then(() => false)]);
    if (!exited) {
      terminal.write('\x03');
      exited = await Promise.race([child.exited.then(() => true), Bun.sleep(150).then(() => false)]);
    }
    if (!exited) {
      terminal.write('\x03');
      exited = await Promise.race([child.exited.then(() => true), Bun.sleep(1500).then(() => false)]);
    }
    if (exited) {
      cancelLatencyMs = round2(performance.now() - cancelStart);
    } else {
      terminal.write('\x04');
      const exited2 = await Promise.race([child.exited.then(() => true), Bun.sleep(600).then(() => false)]);
      cancelLatencyMs = exited2 ? round2(performance.now() - cancelStart) : null;
    }
  } catch (err) {
    status = 'ERROR';
    errorDetail = err instanceof Error ? err.message.slice(0, 800) : String(err).slice(0, 800);
  } finally {
    streamingActive = false;
    stopSampling = true;
    await sampler.catch(() => {});
    const finalSample = sampleTreeRssKiB(child.pid);
    if (finalSample.rssKiB > peakRssKiB) peakRssKiB = finalSample.rssKiB;
    if (finalSample.cpuMs > maxCpuMs) maxCpuMs = finalSample.cpuMs;

    for (const pid of [child.pid, ...descendants(child.pid)]) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // ignore
      }
    }
    await child.exited.catch(() => {});
    terminal.close();
    await shutdownCosmew().catch(() => {});
    mock.server.stop(true);
    rmSync(dir, {recursive: true, force: true});
  }

  const chunkGaps: number[] = [];
  for (let i = 1; i < streamChunkTimes.length; i++) {
    chunkGaps.push(round2(streamChunkTimes[i]! - streamChunkTimes[i - 1]!));
  }
  const validTyping = typingSamples.filter(v => v >= 0);

  return {
    batch_id: batchId,
    harness: agent,
    repeat,
    status,
    error: errorDetail,
    cols: COLS,
    rows: ROWS,
    chunk_interval_ms: CHUNK_MS,
    tokens_total: TOKENS.length,
    first_screen_ms: firstScreenMs,
    ready_ms: readyMs,
    first_section_ms: firstTokenEchoMs,
    stream_duration_ms: streamDurationMs,
    idle_rss_mib: idleRssMiB,
    mean_rss_mib: rssSamplesMiB.length ? round2(rssSamplesMiB.reduce((a, b) => a + b, 0) / rssSamplesMiB.length) : null,
    peak_rss_mib: peakRssKiB > 0 ? round2(peakRssKiB / 1024) : null,
    cpu_ms: maxCpuMs,
    max_processes: maxProcesses,
    pty_bytes: ptyBytes,
    pty_kib: round2(ptyBytes / 1024),
    sync_frames: syncFrames,
    stream_chunks_observed: streamChunkTimes.length,
    frame_gap_median_ms: percentile(chunkGaps, 0.5),
    frame_gap_p95_ms: percentile(chunkGaps, 0.95),
    frame_gap_max_ms: chunkGaps.length ? round2(Math.max(...chunkGaps)) : null,
    ui_freeze_count: chunkGaps.filter(g => g > 500).length,
    typing_echoed: validTyping.length,
    typing_total: TYPE_CHARS.length,
    typing_echo_median_ms: percentile(validTyping, 0.5),
    typing_echo_p95_ms: percentile(validTyping, 0.95),
    typing_samples_ms: typingSamples,
    cancel_latency_ms: cancelLatencyMs,
  };
}

function toCsv(rows: Record<string, unknown>[], cols: string[]): string {
  const header = cols.join(',');
  const lines = rows.map(row =>
    cols
      .map(c => {
        const val = row[c];
        if (val === null || val === undefined) return '';
        const str = String(val);
        return str.includes(',') || str.includes('"') || str.includes('\n') ? `"${str.replaceAll('"', '""')}"` : str;
      })
      .join(','),
  );
  return [header, ...lines].join('\n') + '\n';
}

async function main() {
  const {values} = parseArgs({
    args: process.argv.slice(2),
    options: {
      repeats: {type: 'string', default: '5'},
      agents: {type: 'string'},
      merge: {type: 'boolean', default: false},
    },
  });
  const repeats = Number(values.repeats);
  if (!Number.isInteger(repeats) || repeats < 1 || repeats > 20) {
    throw new Error('--repeats must be 1..20');
  }
  const selectedAgents = values.agents ? (values.agents.split(',').map(s => s.trim()) as Agent[]) : [...ALL_AGENTS];

  const batchId = crypto.randomUUID();
  const rawDir = resolve('benchmarks/raw-results');
  mkdirSync(rawDir, {recursive: true});
  const jsonlPath = join(rawDir, 'ui-runs.jsonl');
  const existingRuns: Awaited<ReturnType<typeof runSingle>>[] =
    values.merge && existsSync(jsonlPath)
      ? readFileSync(jsonlPath, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map(line => JSON.parse(line))
          .filter(r => !selectedAgents.includes(r.harness))
      : [];
  const runs: Awaited<ReturnType<typeof runSingle>>[] = [...existingRuns];

  for (let repeat = 1; repeat <= repeats; repeat++) {
    const offset = (repeat - 1) % selectedAgents.length;
    const rotated = [...selectedAgents.slice(offset), ...selectedAgents.slice(0, offset)];
    for (const agent of rotated) {
      const row = await runSingle(agent, repeat, batchId);
      runs.push(row);
      console.log(
        `${agent} r=${repeat} status=${row.status} D01=${row.first_screen_ms}ms E03=${row.peak_rss_mib}MiB cpu=${row.cpu_ms}ms I03=${row.frame_gap_p95_ms}ms D09=${row.typing_echo_median_ms}ms (${row.typing_echoed}/${row.typing_total}) bytes=${row.pty_kib}KiB`,
      );
      if (row.error) console.error('  err:', row.error.split('\n')[0]);
    }
  }

  writeFileSync(join(rawDir, 'ui-runs.jsonl'), runs.map(r => JSON.stringify(r)).join('\n') + '\n');
  const csvCols = [
    'batch_id',
    'harness',
    'repeat',
    'status',
    'first_screen_ms',
    'ready_ms',
    'first_section_ms',
    'stream_duration_ms',
    'idle_rss_mib',
    'mean_rss_mib',
    'peak_rss_mib',
    'cpu_ms',
    'max_processes',
    'pty_bytes',
    'pty_kib',
    'sync_frames',
    'frame_gap_median_ms',
    'frame_gap_p95_ms',
    'frame_gap_max_ms',
    'ui_freeze_count',
    'typing_echoed',
    'typing_total',
    'typing_echo_median_ms',
    'typing_echo_p95_ms',
    'cancel_latency_ms',
  ];
  writeFileSync(join(rawDir, 'ui-metrics.csv'), toCsv(runs, csvCols));
  console.log(`Saved ${runs.length} runs to benchmarks/raw-results/ui-runs.jsonl and ui-metrics.csv`);
}

if (import.meta.main) {
  await main();
}
