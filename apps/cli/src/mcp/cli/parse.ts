import {parseArgs} from 'node:util';
import {FutrynError, type McpManagementAction} from '@cosmew/contracts';
import {readBoundedMcpFile} from '../import';

const MCP_PARSE_OPTIONS = {
  json: {type: 'boolean'},
  help: {type: 'boolean', short: 'h'},
  managed: {type: 'boolean'},
  'bearer-stdin': {type: 'boolean'},
  clear: {type: 'boolean'},
  url: {type: 'string'},
  command: {type: 'string'},
  args: {type: 'string'},
  package: {type: 'string'},
  version: {type: 'string'},
  integrity: {type: 'string'},
  lockfile: {type: 'string'},
  bin: {type: 'string'},
  cursor: {type: 'string'},
  from: {type: 'string'},
  all: {type: 'boolean'},
  yes: {type: 'boolean'},
  'from-stdin': {type: 'boolean'},
  secret: {type: 'boolean'},
} as const;

const IMPORT_SOURCES = new Set(['claude-code', 'claude-desktop', 'cursor', 'codex', 'vscode', 'gemini', 'opencode']);
const SIMPLE_NAMED_ACTIONS = new Set([
  'login',
  'logout',
  'enable',
  'disable',
  'reconnect',
  'doctor',
  'remove',
  'rollback',
]);

type SimpleNamedAction = 'login' | 'logout' | 'enable' | 'disable' | 'reconnect' | 'doctor' | 'remove' | 'rollback';

export function invalidMcpInput(): never {
  throw new FutrynError('INVALID_INPUT');
}

/** Đọc một tệp thường có giới hạn dung lượng mà không lần theo symlink ở thành phần cuối. */
export function readMcpLockfile(path: string): unknown {
  return JSON.parse(readBoundedMcpFile(path, 512 * 1024));
}

function parseRawMcpArgs(argv: string[]) {
  try {
    return parseArgs({args: argv, allowPositionals: true, strict: true, tokens: true, options: MCP_PARSE_OPTIONS});
  } catch {
    invalidMcpInput();
  }
}

type RawParsed = ReturnType<typeof parseRawMcpArgs>;
export type McpCliValues = RawParsed['values'];

export interface ParsedMcpCli {
  command: string;
  name: string | undefined;
  values: McpCliValues;
  action: McpManagementAction | undefined;
  envKey: string | undefined;
}

function parseMcpEnvAction(
  name: string | undefined,
  positionals: string[],
  values: McpCliValues,
): {action?: McpManagementAction; envKey?: string} {
  if (!name || positionals.length > 3) invalidMcpInput();
  const assignment = positionals[2];
  if (assignment === undefined) {
    if (values.secret) invalidMcpInput();
    return {};
  }
  const separator = assignment.indexOf('=');
  const envKey = separator < 0 ? assignment : assignment.slice(0, separator);
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,64}$/.test(envKey) || envKey === '__proto__') invalidMcpInput();
  if (values.secret) {
    if (separator >= 0) invalidMcpInput();
    return {envKey};
  }
  if (separator < 0) invalidMcpInput();
  return {envKey, action: {type: 'set-env', name, env: {[envKey]: assignment.slice(separator + 1) || null}}};
}

function parseMcpAddOrEditAction(
  command: 'add' | 'edit',
  name: string | undefined,
  argv: string[],
  positionals: string[],
  tokens: RawParsed['tokens'],
  values: McpCliValues,
): McpManagementAction {
  if (!name) invalidMcpInput();
  const terminator = tokens.find(token => token.kind === 'option-terminator');
  const trailing = terminator ? argv.slice(terminator.index + 1) : [];
  if (positionals.length !== 2 + trailing.length) invalidMcpInput();
  if (values.url) {
    if (values.command || values.args || trailing.length) invalidMcpInput();
    return {type: command, name, config: {transport: 'http', url: values.url}};
  }
  if ((trailing.length && (values.command || values.args)) || (!trailing.length && !values.command)) {
    invalidMcpInput();
  }
  let args: unknown;
  try {
    args = values.args ? JSON.parse(values.args) : trailing.slice(1);
  } catch {
    invalidMcpInput();
  }
  if (!Array.isArray(args) || args.length > 256 || args.some(arg => typeof arg !== 'string' || arg.length > 8192)) {
    invalidMcpInput();
  }
  return {type: command, name, config: {transport: 'stdio', command: trailing[0] ?? values.command!, args}};
}

function parseMcpPackageAction(
  command: 'install' | 'update',
  name: string | undefined,
  positionals: string[],
  values: McpCliValues,
): McpManagementAction {
  if (!name || positionals.length !== 2 || !values.version) invalidMcpInput();
  const shared = {
    name,
    version: values.version,
    ...(values.integrity ? {integrity: values.integrity} : {}),
    ...(values.bin ? {bin: values.bin} : {}),
    ...(values.lockfile ? {lockfile: readMcpLockfile(values.lockfile)} : {}),
  };
  if (command === 'install') {
    if (!values.package) invalidMcpInput();
    return {type: 'install', packageName: values.package, ...shared};
  }
  return {type: 'update', ...shared};
}

function resolveCommandAction(
  command: string,
  name: string | undefined,
  argv: string[],
  positionals: string[],
  tokens: RawParsed['tokens'],
  values: McpCliValues,
  permit: (...keys: string[]) => void,
): {action?: McpManagementAction; envKey?: string} {
  if (command === 'list') {
    permit('managed');
    if (positionals.length > 1) invalidMcpInput();
    return {};
  }
  if (command === 'get') {
    if (!name || positionals.length !== 2) invalidMcpInput();
    return {};
  }
  if (command === 'search') {
    permit('cursor');
    if (!name || positionals.length !== 2) invalidMcpInput();
    return {action: {type: 'search', query: name, ...(values.cursor ? {cursor: values.cursor} : {})}};
  }
  if (command === 'recommended') {
    if (positionals.length !== 1) invalidMcpInput();
    return {action: {type: 'recommended'}};
  }
  if (command === 'import') {
    permit('from', 'all', 'yes');
    if (positionals.length !== 1 || (values.from !== undefined && !IMPORT_SOURCES.has(values.from))) invalidMcpInput();
    return {};
  }
  if (command === 'add' && values['from-stdin']) {
    permit('from-stdin', 'yes');
    if (positionals.length !== 1) invalidMcpInput();
    return {};
  }
  if (command === 'env') {
    permit('secret');
    return parseMcpEnvAction(name, positionals, values);
  }
  if (command === 'add' || command === 'edit') {
    permit('url', 'command', 'args');
    return {action: parseMcpAddOrEditAction(command, name, argv, positionals, tokens, values)};
  }
  if (command === 'install' || command === 'update') {
    permit('version', 'integrity', 'lockfile', 'bin', ...(command === 'install' ? ['package'] : []));
    return {action: parseMcpPackageAction(command, name, positionals, values)};
  }
  if (command === 'credentials') {
    permit('bearer-stdin', 'clear');
    if (!name || positionals.length !== 2 || (values.clear && values['bearer-stdin'])) invalidMcpInput();
    // Chỉ lấy giá trị bí mật sau khi mọi đối số đã vượt qua kiểm tra hợp lệ.
    return {};
  }
  if (SIMPLE_NAMED_ACTIONS.has(command)) {
    if (!name || positionals.length !== 2) invalidMcpInput();
    return {action: {type: command as SimpleNamedAction, name}};
  }
  invalidMcpInput();
}

export function parseMcpCli(argv: string[]): ParsedMcpCli {
  const {values, positionals, tokens} = parseRawMcpArgs(argv);
  // Các cờ lặp lại thường do gõ nhầm và không được âm thầm ghi đè định danh cài đặt.
  const flags = tokens.filter(token => token.kind === 'option').map(token => token.name);
  if (new Set(flags).size !== flags.length) invalidMcpInput();
  const command = positionals[0] ?? 'list';
  const name = positionals[1];
  if (values.help) return {command, name, values, action: undefined, envKey: undefined};
  const allowed = new Set(['json', 'help']);
  const permit = (...keys: string[]) => keys.forEach(key => allowed.add(key));
  const {action, envKey} = resolveCommandAction(command, name, argv, positionals, tokens, values, permit);
  if (Object.keys(values).some(key => !allowed.has(key))) invalidMcpInput();
  return {command, name, values, action, envKey};
}
