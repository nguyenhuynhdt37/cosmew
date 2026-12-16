import type {CredentialVault, McpManagedServer, McpManagementAction, McpManagementResult} from '@cosmew/contracts';
import type {
  McpCatalog,
  McpElicitationRequest,
  McpElicitationResult,
  McpHub,
  McpOAuthService,
  McpRoot,
  McpSamplingRequest,
  McpSamplingResult,
  McpServerSpec,
  McpSnapshot,
} from '@cosmew/mcp';
import type {FileMcpAuthStore, FileMcpSettings, McpSettingsRead} from '@cosmew/persistence';
import type {createManagedMcpInstaller} from '../install';
import type {ManagedMcpInstallerOptions} from '../install/types';
import {mcpEntries as object, type McpConfigValues} from './values';

export interface PreviousInstallation {
  installationId: string;
  packageName: string;
  version: string;
  integrity: string;
  bin?: string;
  binName?: string;
  updatedAt: string;
}

export interface McpServerMetadata {
  source?: McpManagedServer['source'];
  catalogId?: string;
  installationId?: string;
  packageName?: string;
  version?: string;
  integrity?: string;
  bin?: string;
  binName?: string;
  previousInstallations?: PreviousInstallation[];
}

export const MAX_PREVIOUS_INSTALLATIONS = 5;

export interface McpManagerOptions {
  directory: string;
  vault: CredentialVault;
  redact(text: string): string;
  registerSecret(secret: string): void;
  openURL(url: string): Promise<void>;
  fetch?: typeof fetch;
  installRunner?: ManagedMcpInstallerOptions['runner'];
  onChange?(): void;
  onStatusChange?(): void;
  /** Các spec MCP server bổ sung từ plugin người dùng đã bật và tin cậy SHA-256 (ADR 0125). Tệp mcp.json người dùng luôn thắng khi trùng. */
  extraSpecs?: () => readonly McpServerSpec[];
  roots?: () => readonly McpRoot[];
  onSampling?: (request: McpSamplingRequest, signal: AbortSignal) => Promise<McpSamplingResult>;
  onElicitation?: (request: McpElicitationRequest, signal: AbortSignal) => Promise<McpElicitationResult>;
  onElicitationComplete?: (serverName: string, elicitationId: string) => void;
}

export type PluginValuesDoc = Record<string, {env?: Record<string, string>; headers?: Record<string, string>}>;

export type QueryAction = Extract<McpManagementAction, {type: 'parse' | 'import-scan' | 'search' | 'recommended'}>;
export type NamedAction = Exclude<McpManagementAction, QueryAction>;
export type ActionFor<U extends {type: string}, K extends string> = U extends unknown
  ? K extends U['type']
    ? U
    : never
  : never;
export type NamedActionOutcome = {message?: string; logout?: McpManagementResult['logout']};

export interface LoginControllerEntry {
  controller: AbortController;
  url: string;
  done: Promise<void>;
}

export type McpReadResult = McpSettingsRead & {
  servers: McpServerSpec[];
  problems: string[];
};

export interface ExistingServerContext {
  saved: McpReadResult;
  spec: McpServerSpec;
  previous: Record<string, unknown>;
  meta: McpServerMetadata;
  ensureCurrent: () => void;
}

export interface McpManagerContext {
  readonly options: McpManagerOptions;
  readonly hub: McpHub;
  readonly auth: McpOAuthService;
  readonly store: FileMcpSettings;
  readonly authStore: FileMcpAuthStore;
  readonly values: McpConfigValues;
  readonly catalog: McpCatalog;
  readonly installer: ReturnType<typeof createManagedMcpInstaller>;
  readonly oauthRequired: Set<string>;
  readonly changing: Set<string>;
  readonly loggedOut: Set<string>;
  readonly loginControllers: Map<string, LoginControllerEntry>;
  read(): McpReadResult;
  connect(signal?: AbortSignal): Promise<McpSnapshot>;
}

/** GitHub Remote MCP cần một ứng dụng đã đăng ký trên host cho OAuth trình duyệt. */
export function usesGitHubPat(spec: McpServerSpec): boolean {
  if (spec.transport !== 'http') return false;
  const url = new URL(spec.url);
  return (
    url.origin === 'https://api.githubcopilot.com' &&
    !url.search &&
    (url.pathname === '/mcp' || url.pathname.startsWith('/mcp/'))
  );
}

export function parsePreviousInstallations(raw: unknown): PreviousInstallation[] {
  if (!Array.isArray(raw)) return [];
  const out: PreviousInstallation[] = [];
  for (const item of raw) {
    const entry = object(item);
    if (
      typeof entry.installationId === 'string' &&
      typeof entry.packageName === 'string' &&
      typeof entry.version === 'string' &&
      typeof entry.integrity === 'string' &&
      typeof entry.updatedAt === 'string'
    ) {
      out.push({
        installationId: entry.installationId,
        packageName: entry.packageName,
        version: entry.version,
        integrity: entry.integrity,
        ...(typeof entry.bin === 'string' ? {bin: entry.bin} : {}),
        ...(typeof entry.binName === 'string' ? {binName: entry.binName} : {}),
        updatedAt: entry.updatedAt,
      });
    }
  }
  return out.slice(0, MAX_PREVIOUS_INSTALLATIONS);
}

export function serializeLockfile(lockfile: unknown): string | undefined {
  return lockfile === undefined ? undefined : typeof lockfile === 'string' ? lockfile : JSON.stringify(lockfile);
}
