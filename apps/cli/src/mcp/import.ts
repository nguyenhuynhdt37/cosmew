import {constants, closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename, dirname, isAbsolute, join, relative, resolve, sep} from 'node:path';
import {type McpImportSource, type McpImportSourceId, type McpServerConfiguration} from '@cosmew/contracts';
import {MAX_MCP_IMPORT_FILE_BYTES, parseMcpImportFile, type McpServerSpec} from '@cosmew/mcp';

type SourceFile = [McpImportSourceId, string, string, Parameters<typeof parseMcpImportFile>[1]];

function inside(root: string, path: string): boolean {
  const suffix = relative(root, path);
  return !isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith('..' + sep);
}

function canonical(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/** Read a bounded regular file and refuse symlinks at the final component. */
export function readBoundedMcpFile(path: string, limit: number): string {
  const before = lstatSync(path);
  if (!before.isFile()) throw new Error('Expected a regular file, without a symbolic link.');
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || before.dev !== stat.dev || before.ino !== stat.ino) {
      throw new Error('The file changed during discovery.');
    }
    if (stat.size > limit) throw new Error(`File exceeds ${limit / 1024} KiB.`);
    const buffer = Buffer.alloc(limit + 1);
    let length = 0;
    while (length < buffer.length) {
      const read = readSync(fd, buffer, length, buffer.length - length, null);
      if (!read) break;
      length += read;
    }
    if (length > limit) throw new Error(`File exceeds ${limit / 1024} KiB.`);
    return buffer.subarray(0, length).toString('utf8');
  } finally {
    closeSync(fd);
  }
}

function buildImportSourceFiles(
  home: string,
  platform: NodeJS.Platform,
  environment: Readonly<Record<string, string | undefined>>,
): SourceFile[] {
  const appConfig =
    platform === 'darwin'
      ? join(home, 'Library', 'Application Support')
      : platform === 'win32'
        ? environment.APPDATA || join(home, 'AppData', 'Roaming')
        : join(home, '.config');
  return [
    ['claude-code', 'Claude Code', join(home, '.claude.json'), 'mcpServers'],
    ['claude-desktop', 'Claude Desktop', join(appConfig, 'Claude', 'claude_desktop_config.json'), 'mcpServers'],
    ['cursor', 'Cursor', join(home, '.cursor', 'mcp.json'), 'mcpServers'],
    ['codex', 'Codex', join(environment.CODEX_HOME || join(home, '.codex'), 'config.toml'), 'toml'],
    ['vscode', 'VS Code', join(appConfig, 'Code', 'User', 'mcp.json'), 'servers'],
    ['vscode', 'VS Code', join(appConfig, 'Code', 'User', 'settings.json'), 'vscode-settings'],
    ['gemini', 'Gemini CLI', join(home, '.gemini', 'settings.json'), 'mcpServers'],
    ['opencode', 'OpenCode', join(home, '.config', 'opencode', 'opencode.json'), 'mcp'],
    ['opencode', 'OpenCode', join(home, '.config', 'opencode', 'opencode.jsonc'), 'mcp'],
  ];
}

function scanImportSource(params: {
  file: SourceFile;
  home: string;
  workspace: string;
  root: string;
  active: ReadonlySet<string>;
  names: ReadonlySet<string>;
}): McpImportSource | null {
  const {file, home, workspace, root, active, names} = params;
  const [id, label, filename, format] = file;
  const absolute = resolve(filename);
  const path = inside(home, absolute) ? '~/' + relative(home, absolute).split(sep).join('/') : absolute;
  const source: McpImportSource = {id, label, path, candidates: [], problems: []};
  try {
    if (inside(resolve(workspace), absolute) || inside(root, absolute)) {
      source.problems.push('Skipped a configuration path inside the workspace.');
      return source;
    }
    const target = join(realpathSync(dirname(absolute)), basename(absolute));
    if (inside(root, target)) {
      source.problems.push('Skipped a configuration path inside the workspace.');
      return source;
    }
    const parsed = parseMcpImportFile(readBoundedMcpFile(target, MAX_MCP_IMPORT_FILE_BYTES), format);
    source.problems = parsed.problems;
    source.candidates = parsed.candidates.map(candidate => ({
      ...candidate,
      origin: label,
      alreadyConfigured: names.has(candidate.name) || active.has(mcpImportIdentity(candidate.config)),
    }));
    return source;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // An absent file is the normal case (the tool is not installed); it is not a problem to show.
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    source.problems.push(
      code
        ? 'User configuration file could not be read.'
        : error instanceof Error
          ? error.message
          : 'User configuration file could not be read.',
    );
    return source;
  }
}

export function discoverMcpImports(
  existing: readonly McpServerSpec[],
  workspace: string,
  options: {
    home?: string;
    platform?: NodeJS.Platform;
    environment?: Readonly<Record<string, string | undefined>>;
  } = {},
): McpImportSource[] {
  const environment = options.environment ?? process.env;
  const platform = options.platform ?? process.platform;
  const home = resolve(
    options.home ?? (platform === 'win32' ? environment.USERPROFILE : environment.HOME) ?? homedir(),
  );
  const files = buildImportSourceFiles(home, platform, environment);
  const root = canonical(workspace);
  const active = new Set(existing.map(mcpImportIdentity));
  const names = new Set(existing.map(server => server.name));
  return files
    .map(file => scanImportSource({file, home, workspace, root, active, names}))
    .filter((source): source is McpImportSource => source !== null);
}

export function mcpImportIdentity(config: McpServerConfiguration): string {
  return config.transport === 'http' ? config.url : JSON.stringify([config.command, config.args ?? []]);
}
