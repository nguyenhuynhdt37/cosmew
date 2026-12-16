import {suggestedServerName, type McpImportCandidate} from '@cosmew/contracts';
import {parseMcpEntry} from './config';
import {mcpValueLooksSecret, mcpValueNeedsInput} from './config-values';
import {parseMcpCommand} from './snippet-command';

export const MAX_MCP_SNIPPET_BYTES = 64 * 1024;
export const MAX_MCP_IMPORT_FILE_BYTES = 1024 * 1024;
const MAX_CANDIDATES = 32;

type ParseResult = {candidates: McpImportCandidate[]; problems: string[]};
type ImportFormat = 'mcpServers' | 'servers' | 'vscode-settings' | 'mcp' | 'toml';
const object = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;

/** Loại bỏ comment và dấu phẩy thừa ngoài các chuỗi JSON. */
function stripJsonComments(text: string): string {
  const pattern = /"(?:[^"\\]|\\[\s\S])*"|\/\*|\/\/[^\r\n]*/g;
  const parts: string[] = [];
  let end = 0;
  for (let token = pattern.exec(text); token; token = pattern.exec(text)) {
    if (token[0].startsWith('"')) continue;
    parts.push(text.slice(end, token.index), ' ');
    if (token[0] === '/*') {
      const close = text.indexOf('*/', pattern.lastIndex);
      if (close < 0) throw new Error('Unterminated comment');
      pattern.lastIndex = close + 2;
    }
    end = pattern.lastIndex;
  }
  parts.push(text.slice(end));
  return parts.join('');
}

function collect(entries: Record<string, unknown>): ParseResult {
  const candidates: McpImportCandidate[] = [];
  const problems: string[] = [];
  const keys = Object.keys(entries);
  if (keys.length > MAX_CANDIDATES) problems.push('Only the first 32 MCP entries were inspected.');
  for (const name of keys.slice(0, MAX_CANDIDATES)) {
    const entry = object(entries[name]);
    if (!entry) {
      parseMcpEntry(name, entries[name], problems);
      continue;
    }
    const {type, command, args, env, environment, url, headers, httpUrl, serverUrl, enabled, bearer_token_env_var} =
      entry;
    if (type !== undefined && !['stdio', 'http', 'sse', 'local', 'remote'].includes(type as string)) {
      problems.push('One MCP entry uses an unsupported transport.');
      continue;
    }
    const endpoint = url ?? httpUrl ?? serverUrl;
    const remote = ['http', 'sse', 'remote'].includes(type as string) || endpoint !== undefined;
    let headerValues = headers;
    if (bearer_token_env_var !== undefined) {
      if (typeof bearer_token_env_var !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(bearer_token_env_var)) {
        problems.push('One MCP entry has an invalid bearer environment reference.');
        continue;
      }
      headerValues = {...object(headers), Authorization: 'Bearer ${' + bearer_token_env_var + '}'};
    }
    const before = problems.length;
    const spec = parseMcpEntry(
      name,
      remote
        ? {url: endpoint ?? null, headers: headerValues, enabled}
        : {
            command: type === 'local' && Array.isArray(command) ? command[0] : command,
            args: type === 'local' && Array.isArray(command) ? command.slice(1) : args,
            env: env ?? environment,
            enabled,
          },
      problems,
    );
    if (!spec || problems.length !== before) continue;
    if (type === 'sse') problems.push(`${name}: SSE endpoint; will try Streamable HTTP.`);
    const {name: _name, ...config} = spec;
    const values = Object.entries(config.transport === 'http' ? config.headers : config.env);
    const needsValue = values.filter(([key, value]) => mcpValueNeedsInput(value, key)).map(([key]) => key);
    const secretKeys = values.filter(([key, value]) => mcpValueLooksSecret(key, value)).map(([key]) => key);
    if (needsValue.length) problems.push(`${name}: enter a value for ${needsValue.join(', ')}.`);
    candidates.push({name, config, needsValue, secretKeys});
  }
  return {candidates, problems};
}

function single(entry: Record<string, unknown>, name?: string): ParseResult {
  const endpoint = entry.url ?? entry.httpUrl ?? entry.serverUrl;
  const command = Array.isArray(entry.command) ? entry.command[0] : entry.command;
  const args = Array.isArray(entry.command) ? entry.command.slice(1) : entry.args;
  const suggested = suggestedServerName(
    typeof endpoint === 'string' ? endpoint : typeof command === 'string' ? command : '',
    [],
    Array.isArray(args) ? args.filter(arg => typeof arg === 'string') : [],
  );
  return collect({[name ?? suggested]: entry});
}

function problem(message: string): ParseResult {
  return {candidates: [], problems: [message]};
}

function parseDocument(text: string, format?: ImportFormat): ParseResult {
  try {
    if (format === 'toml' || (!format && !text.startsWith('{') && /^\s*\[mcp_servers[.\]]/m.test(text))) {
      const entries = object(object(Bun.TOML.parse(text))?.mcp_servers);
      return entries ? collect(entries) : {candidates: [], problems: []};
    }
    const tokens = stripJsonComments(text).trim();
    const fragment = !format && /^"(?:[^"\\]|\\.)*"\s*:/.test(tokens);
    const json = (fragment ? '{' + tokens + '}' : tokens).replace(
      /"(?:[^"\\]|\\[\s\S])*"|(,)\s*(?=[}\]])/g,
      (token, comma) => (comma ? '' : token),
    );
    const root = object(JSON.parse(json));
    if (!root) return problem('MCP configuration must be an object.');
    if (format) {
      const field = format === 'vscode-settings' ? 'mcp' : format;
      const nested = root[field];
      const entries = format === 'vscode-settings' ? object(nested)?.servers : nested;
      if (entries === undefined) return {candidates: [], problems: []};
      const list = object(entries);
      return list ? collect(list) : problem('MCP server entries must be an object.');
    }
    for (const field of ['mcpServers', 'servers', 'mcp']) {
      if (!Object.hasOwn(root, field)) continue;
      const entries = object(root[field]);
      return entries ? collect(entries) : problem('MCP server entries must be an object.');
    }
    if (['command', 'url', 'httpUrl', 'serverUrl'].some(key => Object.hasOwn(root, key))) return single(root);
    return collect(root);
  } catch {
    return problem(
      format === 'toml' || /^\s*\[mcp_servers[.\]]/m.test(text) ? 'Invalid MCP TOML.' : 'Invalid MCP JSON or JSONC.',
    );
  }
}

/** Bộ phân tích thuần cho đoạn cấu hình người dùng cung cấp. Các ứng viên thô sẽ do phía host xử lý. */
export function parseMcpSnippet(text: string): ParseResult {
  if (Buffer.byteLength(text) > MAX_MCP_SNIPPET_BYTES) return problem('MCP snippet is larger than 64 KiB.');
  const input = text.trim();
  if (!input) return problem('Paste an MCP URL, command, or configuration snippet.');
  if (/^(?:[{[]|\/\/|\/\*|"(?:[^"\\]|\\.)*"\s*:)/.test(input) || /^\s*\[mcp_servers[.\]]/m.test(input))
    return parseDocument(input);
  if (/^https?:\/\//i.test(input)) return /\s/.test(input) ? problem('Enter one HTTP URL.') : single({url: input});
  try {
    const {name, entry} = parseMcpCommand(input);
    return single(entry, name);
  } catch (error) {
    return problem(error instanceof Error ? error.message : 'Invalid MCP command.');
  }
}

/** Dùng chung kiểm tra mục nhập như khi dán, với schema tệp người dùng tường minh và giới hạn đọc riêng. */
export function parseMcpImportFile(text: string, format: ImportFormat): ParseResult {
  if (Buffer.byteLength(text) > MAX_MCP_IMPORT_FILE_BYTES) return problem('MCP import file is larger than 1 MiB.');
  return parseDocument(text, format);
}
