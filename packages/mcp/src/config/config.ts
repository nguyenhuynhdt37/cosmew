import {validMcpServerName} from '@cosmew/contracts';

/** Một server từ tệp người dùng `~/.cosmew/mcp.json` (hoặc `COSMEW_HOME/mcp.json`; vẫn hỗ trợ thư mục gốc cũ). */
export type McpServerSpec = {configurationOrigin?: 'plugin'} & (
  | {name: string; transport: 'stdio'; command: string; args: string[]; env: Record<string, string>; enabled?: boolean}
  | {name: string; transport: 'http'; url: string; headers: Record<string, string>; enabled?: boolean}
);

const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,64}$/;
/** Không bao giờ cho phép ký tự đặc biệt của shell trong tên tệp thực thi. Các đối số phải tách riêng trong argv. */
const SHELL_META = /[\n\r\0;&|`$<>]/;

export interface McpConfigParse {
  servers: McpServerSpec[];
  problems: string[];
}

/** `mcp__server__tool`, hoặc null nếu cặp tên không tạo thành mục tiêu rule quyền dài tối đa 100 ký tự. */
export function qualifiedMcpName(server: string, tool: string): string | null {
  if (!validMcpServerName(server) || !TOOL_NAME.test(tool)) return null;
  const name = `mcp__${server}__${tool}`;
  return name.length <= 100 ? name : null;
}

/**
 * Đối tượng `mcpServers` kiểu Claude. Stdio có dạng `{command, args?, env?}`. HTTP có dạng `{url, headers?}`
 * (`type` là `http` hoặc bỏ trống). `sse` bị từ chối. Giá trị được đọc nguyên văn; host có thể phân giải tham chiếu trước khi kết nối.
 * Hàm này không đọc tệp và không khởi chạy tiến trình.
 */
export function parseMcpConfig(text: string): McpConfigParse {
  const problems: string[] = [];
  const servers: McpServerSpec[] = [];
  if (text.length > 256 * 1024) return {servers, problems: ['mcp.json is larger than 256 KiB and was not loaded.']};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {servers, problems: ['mcp.json is not valid JSON.']};
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    return {servers, problems: ['mcp.json must be an object.']};
  const root = parsed as Record<string, unknown>;
  const listed = root.mcpServers;
  if (listed === undefined) return {servers, problems: ['mcp.json has no mcpServers object.']};
  if (!listed || typeof listed !== 'object' || Array.isArray(listed))
    return {servers, problems: ['mcpServers must be an object.']};
  const entries = Object.entries(listed as Record<string, unknown>);
  if (entries.length > 16) problems.push('Only the first 16 MCP servers are loaded.');
  const seen = new Set<string>();
  for (const [name, value] of entries.slice(0, 16)) {
    if (seen.has(name)) continue;
    seen.add(name);
    const spec = parseMcpEntry(name, value, problems);
    if (spec) servers.push(spec);
  }
  return {servers, problems};
}

export function parseMcpEntry(name: string, value: unknown, problems: string[]): McpServerSpec | undefined {
  if (!validMcpServerName(name)) {
    problems.push('One server name was skipped (use letters, digits, "_" and "-", no "__", at most 32).');
    return;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    problems.push(`${name}: server entry must be an object.`);
    return;
  }
  const entry = value as Record<string, unknown>;
  if (entry.type === 'sse' || entry.type === 'websocket') {
    problems.push(`${name}: ${entry.type} transport is not supported.`);
    return;
  }
  if (entry.enabled !== undefined && typeof entry.enabled !== 'boolean') {
    problems.push(`${name}: enabled must be boolean.`);
    return;
  }
  const spec = entry.url !== undefined ? httpServer(name, entry, problems) : stdioServer(name, entry, problems);
  if (spec && typeof entry.enabled === 'boolean') spec.enabled = entry.enabled;
  return spec;
}

function stdioServer(name: string, entry: Record<string, unknown>, problems: string[]): McpServerSpec | undefined {
  if (typeof entry.command !== 'string' || !entry.command.trim()) {
    problems.push(`${name}: needs a command or an http(s) url.`);
    return;
  }
  const command = entry.command.trim();
  if (command.startsWith('-') || SHELL_META.test(command) || command.length > 1024) {
    problems.push(`${name}: command must be one executable, not a shell line.`);
    return;
  }
  if (entry.args !== undefined && !Array.isArray(entry.args)) {
    problems.push(`${name}: args must be an array of strings.`);
    return;
  }
  const args: string[] = [];
  for (const arg of (entry.args ?? []).slice(0, 64)) {
    if (typeof arg !== 'string' || /[\n\r\0]/.test(arg) || arg.length > 1024) {
      problems.push(`${name}: an argument was rejected.`);
      return;
    }
    args.push(arg);
  }
  if (Array.isArray(entry.args) && entry.args.length > 64)
    problems.push(`${name}: only the first 64 arguments are used.`);
  const env: Record<string, string> = {};
  if (entry.env !== undefined) {
    if (!entry.env || typeof entry.env !== 'object' || Array.isArray(entry.env)) {
      problems.push(`${name}: env must be an object of strings.`);
      return;
    }
    const pairs = Object.entries(entry.env as Record<string, unknown>);
    if (pairs.length > 32) problems.push(`${name}: only the first 32 env entries are used.`);
    for (const [key, value] of pairs.slice(0, 32)) {
      if (
        key === '__proto__' ||
        !ENV_KEY.test(key) ||
        typeof value !== 'string' ||
        value.length > 4096 ||
        /[\n\r\0]/.test(value)
      ) {
        problems.push(`${name}: one env entry was rejected.`);
        continue;
      }
      env[key] = value;
    }
  }
  return {name, transport: 'stdio', command, args, env};
}

function httpServer(name: string, entry: Record<string, unknown>, problems: string[]): McpServerSpec | undefined {
  if (typeof entry.url !== 'string') {
    problems.push(`${name}: url must be a string.`);
    return;
  }
  let url: URL;
  try {
    url = new URL(entry.url);
  } catch {
    problems.push(`${name}: url is not valid.`);
    return;
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) {
    problems.push(`${name}: url must be http(s) without credentials or a fragment.`);
    return;
  }
  const headers: Record<string, string> = {};
  if (entry.headers !== undefined) {
    if (!entry.headers || typeof entry.headers !== 'object' || Array.isArray(entry.headers)) {
      problems.push(`${name}: headers must be an object of strings.`);
      return;
    }
    const pairs = Object.entries(entry.headers as Record<string, unknown>);
    if (pairs.length > 16) problems.push(`${name}: only the first 16 headers are used.`);
    for (const [key, value] of pairs.slice(0, 16)) {
      if (
        key === '__proto__' ||
        !/^[\w-]{1,64}$/.test(key) ||
        typeof value !== 'string' ||
        value.length > 4096 ||
        /[\n\r\0]/.test(value)
      ) {
        problems.push(`${name}: one header was rejected.`);
        continue;
      }
      headers[key] = value;
    }
  }
  return {name, transport: 'http', url: url.toString(), headers};
}
