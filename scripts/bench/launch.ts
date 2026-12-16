import {ok} from 'node:assert/strict';
import {homedir} from 'node:os';
import {delimiter, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {compilerBin, tests, type Task} from './tasks';

export const agents = ['cosmew', 'codex', 'opencode'] as const;
export type Agent = (typeof agents)[number];
export const model = 'gpt-6-sol';
export const effort = 'medium';
export const serviceTier = 'priority';
export const repository = fileURLToPath(new URL('../../', import.meta.url));

export type Prices = {input: number; cachedInput: number; output: number};
export const cosmewAblations = {
  /** Master switch: every COSMEW_OPT_* flag off (the "all optimizations off" arm). */
  all: 'COSMEW_OPT_MODE',
  'stable-prefix': 'COSMEW_OPT_STABLE_PREFIX',
  'tool-schema': 'COSMEW_OPT_TOOL_SCHEMA',
  'provider-cache': 'COSMEW_OPT_PROVIDER_CACHE',
  'read-elision': 'COSMEW_OPT_READ_ELISION',
  'output-folding': 'COSMEW_OPT_OUTPUT_FOLD',
  'cache-aware-pruning': 'COSMEW_OPT_CACHE_PRUNE',
  lsp: null,
} as const;
export type CosmewAblation = keyof typeof cosmewAblations;

/**
 * Cosmew-only route override. Defaults keep the published baseline (`chatgpt-1`, `gpt-6-sol`, fast tier).
 * `COSMEW_BENCH_ACCOUNT` / `COSMEW_BENCH_MODEL` pick another account or model; a model override
 * drops `--fast`, which is not defined for every model. Codex and OpenCode keep `model`.
 */
export function cosmewTarget(env: Record<string, string | undefined> = process.env) {
  const account = env.COSMEW_BENCH_ACCOUNT?.trim() || 'chatgpt-1';
  const overridden = env.COSMEW_BENCH_MODEL?.trim();
  return {account, model: overridden || model, fast: !overridden};
}
/** Flat global priority rates for the small-context bracket of OpenCode's bundled models.dev catalog. */
export const DEFAULT_PRICES: Prices = {input: 2, cachedInput: 0.2, output: 10};

export function parsePrices(value: unknown): Prices {
  ok(value && typeof value === 'object' && !Array.isArray(value), 'Price table must be a JSON object.');
  const {input, cachedInput, output} = value as Prices;
  ok(
    [input, cachedInput, output].every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0),
    'Price table requires nonnegative input, cachedInput and output USD per million.',
  );
  return {input, cachedInput, output};
}

export const resultInstruction =
  'Finish your answer with one line BENCH_RESULT: completed or BENCH_RESULT: incomplete. Use completed only if you believe the task is done.';

export function benchmarkPrompt(task: Task): string {
  return [
    task.prompt,
    task.hint,
    'Work only in this repository. Preserve existing tests and do not add dependencies. Use local tools, without web search or subagents.',
    resultInstruction,
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** Rotate task and agent positions together without overlapping processes. */
export function* schedule(selectedAgents: readonly Agent[], tasks: readonly Task[], repeats: number) {
  for (let repeat = 0; repeat < repeats; repeat++) {
    for (let slot = 0; slot < tasks.length; slot++) {
      for (let position = 0; position < selectedAgents.length; position++) {
        const agentIndex = (position + slot + repeat) % selectedAgents.length;
        yield {
          agent: selectedAgents[agentIndex]!,
          task: tasks[(slot + agentIndex + repeat) % tasks.length]!,
          repeat: repeat + 1,
        };
      }
    }
  }
}

/** OpenCode's built-in fast mode maps to the priority wire tier without changing the model ID. */
export const openCodeConfig = {
  small_model: 'openai/' + model + '#' + effort,
  agent: {
    title: {disable: true},
    summary: {disable: true},
  },
  provider: {
    openai: {
      npm: '@ai-sdk/openai',
      models: {
        [model]: {
          id: model,
          name: 'GPT-6-Sol',
          tool_call: true,
          reasoning: true,
          limit: {context: 272_000, input: 272_000, output: 128_000},
          options: {serviceTier},
          variants: {
            medium: {reasoningEffort: effort, serviceTier},
            fast: {reasoningEffort: effort, serviceTier},
          },
        },
      },
    },
  },
  permission: {
    '*': 'allow',
    external_directory: 'deny',
    task: 'deny',
    agent: 'deny',
    webfetch: 'deny',
    websearch: 'deny',
    codesearch: 'deny',
  },
};

type Launch = {
  argv: string[];
  cwd: string;
  /** Exact additions to the inherited environment, which can contain provider authentication. */
  env: Record<string, string>;
  unsetEnv: string[];
  provider: string | null;
  config?: {path: string; value: typeof openCodeConfig};
};

export function buildLaunch(
  agent: Agent,
  task: Task,
  cwd: string,
  root: string,
  codexProvider: string | null,
  cosmewHome?: string,
  cosmewDisable?: CosmewAblation,
): Launch {
  const prompt = benchmarkPrompt(task);
  // OpenCode resolves its project from PWD, which spawn() does not update; pin it for every agent.
  const env: Record<string, string> = {PATH: [compilerBin, process.env.PATH].filter(Boolean).join(delimiter), PWD: cwd};
  if (agent === 'cosmew') {
    ok(cosmewHome, 'Cosmew benchmark launches require a resolved home.');
    env.COSMEW_HOME = cosmewHome;
    env.COSMEW_EXEC_TIMINGS = '1';
    env.COSMEW_MEMORY = '0';
    env.COSMEW_OPT_MODE = 'on';
    const target = cosmewTarget();
    const featureFlag = cosmewDisable && cosmewAblations[cosmewDisable];
    if (featureFlag) env[featureFlag] = 'off';
    const inheritedOptimizations = Object.keys(process.env).filter(
      key => key.startsWith('COSMEW_OPT_') && !Object.hasOwn(env, key),
    );
    const commands = [
      tests,
      'bun test',
      'bun test:*',
      'bun scripts/check.ts',
      'tsc --project tsconfig.json',
      'bun src/cli.ts:*',
      'bun src/server.ts',
      'bun src/menu.ts',
      'bun src/worker.ts',
      'bun src/dialog.ts',
      'git diff:*',
      'git status:*',
      // Codex (workspace-write, approval never) and OpenCode explore freely and type into terminals they start;
      // without these, headless Cosmew was denied `ls` and keys sent to its own TUI session (`stdin <id>: ...`).
      'ls:*',
      'cat:*',
      'stdin:*',
    ];
    const denies = [
      'WebSearch',
      'Tool(web_fetch)',
      'Tool(agent)',
      'Tool(agent_message)',
      'Tool(agent_wait)',
      'Tool(agent_close)',
      'Tool(memory)',
      'Tool(skill)',
      'Tool(inspect_settings)',
      'Tool(tool_search)',
      'Tool(mcp_resource)',
      ...(cosmewDisable === 'lsp' ? ['Tool(lsp)', 'Tool(lsp_rename)'] : []),
    ];
    return {
      cwd,
      env,
      unsetEnv: inheritedOptimizations,
      provider: target.account + ' (Cosmew account)',
      argv: [
        process.execPath,
        '--no-env-file',
        join(repository, 'apps/cli/src/index.ts'),
        'exec',
        '--cd',
        cwd,
        '--json',
        '--account',
        target.account,
        '--model',
        target.model,
        '--effort',
        effort,
        ...(target.fast ? ['--fast'] : []),
        '--permission-mode',
        'acceptEdits',
        ...commands.flatMap(command => ['--allowedTools', 'Bash(' + command + ')']),
        ...denies.flatMap(rule => ['--disallowedTools', rule]),
        '--',
        prompt,
      ],
    };
  }
  if (agent === 'codex') {
    return {
      cwd,
      env,
      unsetEnv: [],
      provider: codexProvider,
      argv: [
        'codex',
        'exec',
        '--json',
        '--skip-git-repo-check',
        '-C',
        cwd,
        '-m',
        model,
        '-c',
        'model_reasoning_effort=' + JSON.stringify(effort),
        '-c',
        'service_tier=' + JSON.stringify(serviceTier),
        '-c',
        'approval_policy="never"',
        '-c',
        'web_search="disabled"',
        '-c',
        'mcp_servers={}',
        '--disable',
        'multi_agent',
        '--disable',
        'multi_agent_v2',
        '-s',
        'workspace-write',
        '--ephemeral',
        '--',
        prompt,
      ],
    };
  }
  const path = join(root, 'opencode.json');
  return {
    cwd,
    provider: 'openai',
    env: {
      ...env,
      XDG_CONFIG_HOME: join(root, 'xdg-config'),
      OPENCODE_CONFIG: path,
      OPENCODE_CONFIG_DIR: root,
      OPENCODE_DISABLE_PROJECT_CONFIG: '1',
      OPENCODE_CONFIG_PROJECT_DISABLE: '1',
      OPENCODE_DISABLE_CLAUDE_CODE: '1',
      OPENCODE_DISABLE_MODELS_FETCH: '1',
    },
    unsetEnv: ['OPENCODE_CONFIG_CONTENT'],
    config: {path, value: openCodeConfig},
    argv: [
      'opencode',
      'run',
      '--format',
      'json',
      '--auto',
      '--standalone',
      '--thinking',
      '-m',
      'openai/' + model + '#' + effort,
      '--',
      prompt,
    ],
  };
}

/** Read only the top-level provider identifier. The CLI still resolves its own configuration. */
export async function codexProviderId(): Promise<string | null> {
  const rg = Bun.which('rg');
  if (!rg) return null;
  const path = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'config.toml');
  const child = Bun.spawn(
    [
      rg,
      '--no-config',
      '--no-filename',
      '-m1',
      '-or',
      '$1',
      '^model_provider[ \\t]*=[ \\t]*["\x27]([a-zA-Z0-9_-]+)["\x27][ \\t]*(#.*)?$',
      path,
    ],
    {env: {PATH: process.env.PATH ?? ''}, stdout: 'pipe', stderr: 'ignore'},
  );
  const provider = (await new Response(child.stdout).text()).trim();
  return (await child.exited) === 0 && /^[a-zA-Z0-9_-]+$/.test(provider) ? provider : null;
}
