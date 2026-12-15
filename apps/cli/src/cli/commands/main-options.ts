import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {parseArgs} from 'node:util';
import {FutrynError, type Account, type GoalView} from '@cosmew/contracts';
import {terminalText} from '@cosmew/security';
import {PERMISSION_CLI_OPTIONS} from '../../bootstrap/permission-flags';
import type {Application} from '../../bootstrap/startup';
import {writeMcpNotices} from '../../mcp/user-mcp';
import {redactJsonValue} from '../../shared/headless';

const stringOptions = [
  'provider',
  'account',
  'alias',
  'name',
  'url',
  'protocol',
  'catalog',
  'auth',
  'method',
  'env',
  'model',
  'timeout-ms',
  'capability',
  'max-output-tokens',
  'max-estimated-cost-usd',
  'tab',
  'query',
  'speed',
  'motion',
  'cell-size',
  'veil',
  'enabled',
  'reduced-motion',
  'css',
  'id',
  'models',
  'env-key',
  'auth-command',
  'auth-mode',
  'aws-region',
  'aws-profile',
  'gcp-project',
  'gcp-location',
  'credential-file',
  'azure-api-version',
  'azure-api-mode',
  'catalog-url',
  'idle-timeout-ms',
  'request-retries',
  'stream-retries',
  'view',
];
/** Repeatable `Name=Value` options of `providers add`. */
const listOptions = ['header', 'env-header', 'query', 'auth-arg'];
const booleanOptions = [
  'json',
  'key-stdin',
  'offline',
  'all',
  'project',
  'generate',
  'stream-usage',
  'tui',
  'inline',
  'fullscreen',
  'no-auth',
  'replay-reasoning',
  'azure-deployment-urls',
  'backend-process',
  'standalone',
];

export type CliOptions = Record<string, string | string[] | boolean | undefined>;
export type CliOutput = (app: Application, value: unknown, json?: boolean) => void;

export const list = (options: CliOptions, key: string): string[] =>
  Array.isArray(options[key]) ? (options[key] as string[]) : [];

export const pairs = (values: string[]): Record<string, string> =>
  Object.fromEntries(
    values.map(value => {
      const at = value.indexOf('=');
      if (at <= 0) throw new FutrynError('INVALID_INPUT');
      return [value.slice(0, at), value.slice(at + 1)];
    }),
  );

export const str = (options: CliOptions, key: string): string | undefined =>
  typeof options[key] === 'string' ? (options[key] as string) : undefined;

export const fail = (): never => {
  throw new FutrynError('INVALID_INPUT');
};

export function numberOption(options: CliOptions, key: string, fallback: number): number {
  const value = str(options, key);
  if (value === undefined) return fallback;
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) fail();
  return Number(value);
}

export type ParsedMainArgs =
  {ok: true; options: CliOptions; positionals: string[]} | {ok: false; error: FutrynError; exitCode: 64};

export function parseMainArgs(args: string[]): ParsedMainArgs {
  try {
    const parsed = parseArgs({
      args,
      allowPositionals: true,
      strict: true,
      options: {
        ...Object.fromEntries([
          ...stringOptions.map(name => [name, {type: 'string' as const}]),
          ...listOptions.map(name => [name, {type: 'string' as const, multiple: true}]),
          ...booleanOptions.map(name => [name, {type: 'boolean' as const}]),
        ]),
        ...PERMISSION_CLI_OPTIONS,
        help: {type: 'boolean', short: 'h'},
        version: {type: 'boolean', short: 'v'},
        V: {type: 'boolean', short: 'V'},
        continue: {type: 'boolean', short: 'c'},
        resume: {type: 'string'},
      },
    });
    return {ok: true, options: parsed.values as CliOptions, positionals: parsed.positionals};
  } catch (error) {
    const invalid = new FutrynError('INVALID_INPUT');
    if (error instanceof Error && /^Option '--view(?: <value>)?' /.test(error.message))
      return {ok: false, error: invalid, exitCode: 64};
    throw invalid;
  }
}

let activeEpipeGuard: {readonly broken: boolean} | undefined;

export function setActiveEpipeGuard(guard: {readonly broken: boolean} | undefined): void {
  activeEpipeGuard = guard;
}

export function isActiveEpipeBroken(): boolean {
  return Boolean(activeEpipeGuard?.broken);
}

export function writeStdout(text: string): void {
  if (activeEpipeGuard?.broken) return;
  process.stdout.write(text);
}

export function output(app: Application, value: unknown, json = false): void {
  const redact = (text: string) => app.redactor.text(text);
  const render =
    typeof value === 'string' && !json
      ? redact(value)
      : (JSON.stringify(redactJsonValue(value, redact), null, json ? 0 : 2) ?? 'null');
  writeStdout(terminalText(render) + '\n');
}

export function printGoal(app: Application, goal: GoalView | null): void {
  if (!goal) {
    output(app, 'No active goal.');
    return;
  }
  const summary = goal.stopReason ?? goal.lastVerdict?.summary;
  output(
    app,
    `Goal ${goal.status} (${goal.turnsCompleted}/${goal.maxTurns} turns) — ${goal.objective}${summary ? '\n' + summary : ''}`,
  );
}

const MCP_NOTE = 'Project MCP files are not started.';

/** Paths that exist and are ignored. Their contents are not read and nothing in them is started. */
export function ignoredProjectMcpFiles(): string[] {
  return [
    join(process.cwd(), '.cosmew', 'mcp.json'),
    join(process.cwd(), '.futryn', 'mcp.json'),
    join(process.cwd(), '.mcp.json'),
  ].filter(path => existsSync(path));
}

export function mcpReportView(report: Awaited<ReturnType<Application['connectMcp']>>) {
  return {...report, ignoredProjectFiles: ignoredProjectMcpFiles(), note: MCP_NOTE};
}

/** Spawns user MCP servers. A failed server is a notice, not a failed command, unless `required`. */
export async function connectUserMcp(app: Application, signal?: AbortSignal, required = false) {
  try {
    const report = await app.connectMcp(signal);
    writeMcpNotices(report);
    return report;
  } catch (error) {
    if (required || signal?.aborted) throw error instanceof FutrynError ? error : new FutrynError('CANCELLED');
    process.stderr.write('Notice: MCP servers were not started.\n');
    return undefined;
  }
}

export async function progress<T>(label: string, work: () => Promise<T>): Promise<T> {
  const active = process.stderr.isTTY;
  if (active) process.stderr.write(label + '…');
  try {
    return await work();
  } finally {
    if (active) process.stderr.write('\n');
  }
}

export async function check(app: Application, account: Account, signal: AbortSignal, generate = false) {
  return app.validateAccount(account, signal, generate);
}
