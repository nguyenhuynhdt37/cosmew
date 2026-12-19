import {lstatSync, readFileSync} from 'node:fs';
import {isAbsolute} from 'node:path';
import type {CustomLspServerConfig} from '@cosmew/code-intel';
import {
  DEFAULT_AGENT_MAX_DEPTH,
  DEFAULT_AGENT_MAX_THREADS,
  DEFAULT_MEMORY_MAX_UNUSED_DAYS,
  type HostAgentsConfig,
} from '@cosmew/contracts';
import {
  loadHostAgents,
  loadHostConfig,
  loadHostModelRouting,
  loadHostPermissions,
  loadHostVoiceConfig,
  type HostConfigDiagnostic,
  type HostModelRoutingConfig,
  type HostPermissionConfig,
  type HostProviderEntry,
  type HostVoiceTomlConfig,
} from '@cosmew/models';
import type {FormatterOverride} from '@cosmew/tools';

/**
 * Cấu hình host cấp người dùng (ADR 0046): `<state directory>/config.toml`. Chỉ đọc từ thư mục
 * trạng thái. Workspace không bao giờ đóng góp provider, nhờ đó repository vừa clone không thể
 * chuyển hướng prompt sang host của nó hoặc buộc Cosmew chạy lệnh của nó.
 */
export const HOST_CONFIG_MAX_BYTES = 256 * 1024;

export interface LoadedHostConfig {
  path: string;
  providers: HostProviderEntry[];
  /** Các giá trị quyền mặc định (`sandbox_mode`, `approval_policy`, `[sandbox_workspace_write]`; ADR 0055). */
  permissions: HostPermissionConfig;
  /** Cấu hình subagent (`[agents]` và `[agents.<role>]`; Wave 2 S5). */
  agents: HostAgentsConfig;
  /** Định tuyến model cấp người dùng (`[model_routing]`; ADR 0188). Không bao giờ đọc từ repository. */
  modelRouting: Omit<HostModelRoutingConfig, 'diagnostics'>;
  /** Cấu hình phiên âm giọng nói cấp người dùng (`[voice]`; ADR 0203). Không bao giờ đọc từ repository. */
  voice: Omit<HostVoiceTomlConfig, 'diagnostics'>;
  diagnostics: HostConfigDiagnostic[];
  /** Giá trị false khi tệp có tồn tại nhưng không thể dùng trọn vẹn (không an toàn, không đọc được, không phải TOML). */
  usable: boolean;
  memoriesEnabled: boolean;
  memoriesAutoExtract: boolean;
  memoryMaxUnusedDays: number;
  /** Các LSP server tùy chỉnh do người dùng khai báo (`[lsp.<id>]`, ADR 0124). Không bao giờ đọc từ repository. */
  lspServers: CustomLspServerConfig[];
  formatterEnabled: boolean;
  formatterOverrides: FormatterOverride[];
}

export function readHostConfigText(path: string): {text: string} | {error: string} | null {
  let stat;
  try {
    stat = lstatSync(path);
  } catch {
    return null;
  }
  if (stat.isSymbolicLink() || !stat.isFile()) return {error: 'config.toml must be a regular file, not a link'};
  if (stat.size > HOST_CONFIG_MAX_BYTES) return {error: 'config.toml is larger than 256 KiB'};
  if (process.platform !== 'win32') {
    if (process.getuid && stat.uid !== process.getuid()) return {error: 'config.toml is owned by another user'};
    if (stat.mode & 0o022) return {error: 'config.toml is writable by other users; run chmod go-w on it'};
  }
  try {
    return {text: readFileSync(path, 'utf8')};
  } catch {
    return {error: 'config.toml could not be read'};
  }
}

export function loadHostConfigFromFile(path: string, reserved: ReadonlySet<string>): LoadedHostConfig {
  const base = {
    path,
    providers: [],
    memoriesEnabled: true,
    memoriesAutoExtract: false,
    memoryMaxUnusedDays: DEFAULT_MEMORY_MAX_UNUSED_DAYS,
    lspServers: [] as CustomLspServerConfig[],
    formatterEnabled: true,
    formatterOverrides: [] as FormatterOverride[],
    permissions: {diagnostics: []} as HostPermissionConfig,
    agents: {
      enabled: true,
      maxThreads: DEFAULT_AGENT_MAX_THREADS,
      maxDepth: DEFAULT_AGENT_MAX_DEPTH,
      roles: {},
    } as HostAgentsConfig,
    modelRouting: {} as Omit<HostModelRoutingConfig, 'diagnostics'>,
    voice: {} as Omit<HostVoiceTomlConfig, 'diagnostics'>,
    diagnostics: [] as HostConfigDiagnostic[],
  };
  const read = readHostConfigText(path);
  if (!read) return {...base, usable: true};
  if ('error' in read) return {...base, diagnostics: [{message: read.error}], usable: false};
  let parsed: unknown;
  try {
    parsed = Bun.TOML.parse(read.text);
  } catch {
    return {...base, diagnostics: [{message: 'config.toml is not valid TOML'}], usable: false};
  }
  const memories = (parsed as {memories?: {enabled?: unknown; max_unused_days?: unknown; auto_extract?: unknown}})
    .memories;
  const memoriesEnabled = memories?.enabled !== false;
  const memoriesAutoExtract = memories?.auto_extract === true;
  const invalidAutoExtract = memories?.auto_extract !== undefined && typeof memories.auto_extract !== 'boolean';
  const configuredDays = memories?.max_unused_days;
  const validDays = typeof configuredDays === 'number' && Number.isSafeInteger(configuredDays);
  const memoryMaxUnusedDays = validDays ? Math.min(365, Math.max(0, configuredDays)) : DEFAULT_MEMORY_MAX_UNUSED_DAYS;
  const config = loadHostConfig(parsed, reserved);
  const permissions = loadHostPermissions(parsed);
  const agents = loadHostAgents(parsed);
  const modelRoutingLoaded = loadHostModelRouting(parsed);
  const voiceLoaded = loadHostVoiceConfig(parsed);
  const lsp = loadHostLspServers(parsed);
  const formatter = loadHostFormatters(parsed);
  const {diagnostics: agentDiagnostics, ...agentsConfig} = agents;
  const {diagnostics: modelRoutingDiagnostics, ...modelRouting} = modelRoutingLoaded;
  const {diagnostics: voiceDiagnostics, ...voice} = voiceLoaded;
  return {
    path,
    providers: config.providers,
    memoriesEnabled,
    memoriesAutoExtract,
    memoryMaxUnusedDays,
    lspServers: lsp.servers,
    formatterEnabled: formatter.enabled,
    formatterOverrides: formatter.overrides,
    permissions,
    agents: agentsConfig,
    modelRouting,
    voice,
    diagnostics: [
      ...config.diagnostics,
      ...permissions.diagnostics,
      ...agentDiagnostics,
      ...modelRoutingDiagnostics,
      ...voiceDiagnostics,
      ...lsp.diagnostics,
      ...formatter.diagnostics,
      ...(configuredDays !== undefined && !validDays
        ? [{message: 'memories.max_unused_days must be an integer; using the default.'}]
        : []),
      ...(invalidAutoExtract ? [{message: 'memories.auto_extract must be a boolean; defaulting to false.'}] : []),
    ],
    usable: true,
  };
}

const LSP_ID = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const LSP_EXT = /^\.[a-z0-9][a-z0-9._-]{0,15}$/i;

/** Phân tích các bảng `[lsp.<id>]` cấp người dùng từ `~/.cosmew/config.toml` (ADR 0124). Không bao giờ đọc cấu hình repo. */
export function loadHostLspServers(parsed: unknown): {
  servers: CustomLspServerConfig[];
  diagnostics: HostConfigDiagnostic[];
} {
  const servers: CustomLspServerConfig[] = [];
  const diagnostics: HostConfigDiagnostic[] = [];
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {servers, diagnostics};
  const lspSection = (parsed as {lsp?: unknown}).lsp;
  if (lspSection === undefined) return {servers, diagnostics};
  if (!lspSection || typeof lspSection !== 'object' || Array.isArray(lspSection)) {
    diagnostics.push({message: '[lsp] must be a table of language server definitions.'});
    return {servers, diagnostics};
  }
  for (const [id, raw] of Object.entries(lspSection as Record<string, unknown>)) {
    if (!LSP_ID.test(id)) {
      diagnostics.push({message: `[lsp.${id}]: invalid server id (use lowercase letters, digits, - or _).`});
      continue;
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      diagnostics.push({message: `[lsp.${id}]: must be a table.`});
      continue;
    }
    const table = raw as Record<string, unknown>;
    const command = typeof table.command === 'string' ? table.command.trim() : '';
    if (!command || command.length > 512 || /[\x00-\x1f\x7f]/.test(command)) {
      diagnostics.push({message: `[lsp.${id}]: command must be a non-empty executable name or absolute path.`});
      continue;
    }
    if (!Array.isArray(table.extensions) || table.extensions.length === 0 || table.extensions.length > 20) {
      diagnostics.push({
        message: `[lsp.${id}]: extensions must be a non-empty list of file extensions (e.g. [".zig"]).`,
      });
      continue;
    }
    const extensions: string[] = [];
    let extOk = true;
    for (const item of table.extensions) {
      if (typeof item !== 'string' || !LSP_EXT.test(item)) {
        extOk = false;
        break;
      }
      extensions.push(item.toLowerCase());
    }
    if (!extOk) {
      diagnostics.push({message: `[lsp.${id}]: each extension must start with "." (e.g. ".zig").`});
      continue;
    }
    const rawArgs = table.args ?? [];
    if (
      !Array.isArray(rawArgs) ||
      rawArgs.length > 32 ||
      !rawArgs.every(a => typeof a === 'string' && !/[\x00-\x1f\x7f]/.test(a))
    ) {
      diagnostics.push({message: `[lsp.${id}]: args must be a list of strings without control characters.`});
      continue;
    }
    const rawRoots = table.roots ?? [];
    if (
      !Array.isArray(rawRoots) ||
      rawRoots.length > 20 ||
      !rawRoots.every(
        r => typeof r === 'string' && r.length > 0 && r.length <= 128 && !/[/\\]|\.\.|[\x00-\x1f\x7f]/.test(r),
      )
    ) {
      diagnostics.push({message: `[lsp.${id}]: roots must be a list of project marker filenames.`});
      continue;
    }
    const languageId =
      typeof table.language_id === 'string' && /^[a-z0-9][a-z0-9._+-]{0,31}$/i.test(table.language_id)
        ? table.language_id
        : undefined;
    if (table.language_id !== undefined && !languageId) {
      diagnostics.push({message: `[lsp.${id}]: invalid language_id; defaulting to "${id}".`});
    }
    servers.push({
      id,
      extensions: [...new Set(extensions)],
      roots: [...new Set(rawRoots as string[])],
      command,
      args: [...(rawArgs as string[])],
      ...(languageId ? {languageId} : {}),
    });
  }
  return {servers, diagnostics};
}

/** Cấu hình formatter chỉ ở cấp người dùng, được tải qua cùng bộ đọc tệp tin cậy như LSP. */
function loadHostFormatters(parsed: unknown): {
  enabled: boolean;
  overrides: FormatterOverride[];
  diagnostics: HostConfigDiagnostic[];
} {
  const overrides: FormatterOverride[] = [];
  const diagnostics: HostConfigDiagnostic[] = [];
  const raw = (parsed as {formatter?: unknown} | null)?.formatter;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    if (raw !== undefined) diagnostics.push({message: '[formatter] must be a table.'});
    return {enabled: true, overrides, diagnostics};
  }
  const {enabled, ...entries} = raw as Record<string, unknown>;
  if (enabled !== undefined && typeof enabled !== 'boolean')
    diagnostics.push({message: 'formatter.enabled must be a boolean.'});
  for (const [id, value] of Object.entries(entries)) {
    if (!LSP_ID.test(id) || !value || typeof value !== 'object' || Array.isArray(value)) {
      diagnostics.push({message: '[formatter] entries must be named tables with valid formatter IDs.'});
      continue;
    }
    const {command, extensions, disabled} = value as Record<string, unknown>;
    if (disabled === true) {
      overrides.push({id, disabled: true});
      continue;
    }
    if (
      (disabled !== undefined && disabled !== false) ||
      !Array.isArray(command) ||
      command.length === 0 ||
      command.length > 32 ||
      !command.every(arg => typeof arg === 'string' && arg.length <= 1024 && !/[\x00-\x1f\x7f]/.test(arg)) ||
      !(isAbsolute(command[0]) || /^[a-zA-Z0-9_][a-zA-Z0-9_.+-]*$/.test(command[0])) ||
      !Array.isArray(extensions) ||
      extensions.length === 0 ||
      extensions.length > 32 ||
      !extensions.every(ext => typeof ext === 'string' && LSP_EXT.test(ext))
    ) {
      diagnostics.push({message: `[formatter.${id}] needs an executable argv array and a list of extensions.`});
      continue;
    }
    overrides.push({id, command, extensions: [...new Set(extensions.map(ext => ext.toLowerCase()))]});
  }
  return {enabled: enabled !== false, overrides, diagnostics};
}
