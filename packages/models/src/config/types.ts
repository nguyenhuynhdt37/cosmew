import type {HostAgentsConfig, Provider} from '@cosmew/contracts';

/**
 * Host provider configuration (ADR 0046): `[model_providers.<id>]` tables of the user-level
 * `~/.cosmew/config.toml` (legacy roots remain readable), using Codex field names. This module is pure: it validates already parsed
 * TOML and renders TOML text. Reading the file, running the token command and every network call
 * belong to the composition root and the transport.
 */

/** Codex `auth` table: a command that prints a bearer token, run without a shell. */
export interface TokenCommand {
  command: string;
  args: string[];
  timeoutMs: number;
  refreshIntervalMs: number;
}

export interface HostProviderEntry {
  provider: Provider;
  tokenCommand?: TokenCommand;
}

export interface HostConfigDiagnostic {
  /** Provider id the problem belongs to; absent for file-level problems. */
  providerId?: string;
  message: string;
}

export interface HostConfig {
  providers: HostProviderEntry[];
  diagnostics: HostConfigDiagnostic[];
}

/**
 * Permissions moved to Claude Code style settings files (ADR 0061): `~/.cosmew/settings.json` and the
 * project's `.cosmew/settings.json` / `settings.local.json` (legacy roots remain readable). The Codex keys of ADR 0053/0055 are no
 * longer read; finding one in `config.toml` is reported so nobody believes it still applies.
 */
export interface HostPermissionConfig {
  diagnostics: HostConfigDiagnostic[];
}

export interface HostAgentsLoadedConfig extends HostAgentsConfig {
  diagnostics: HostConfigDiagnostic[];
}

export interface HostModelRoutingConfig {
  smallModel?: string;
  compact?: string;
  title?: string;
  imageModel?: string;
  imageFallback?: boolean;
  diagnostics: HostConfigDiagnostic[];
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

export const loopback = (host: string) => ['localhost', '127.0.0.1', '[::1]'].includes(host);

export class Invalid extends Error {
  constructor(
    message: string,
    readonly policyViolation = false,
  ) {
    super(message);
  }
}

export const fail = (message: string, policyViolation = false): never => {
  throw new Invalid(message, policyViolation);
};

export function defaultCatalogForProtocol(protocol: Provider['protocol']): Provider['catalog'] {
  if (protocol === 'anthropic') return 'anthropic';
  if (protocol === 'gemini') return 'gemini';
  if (protocol === 'bedrock') return 'bedrock';
  if (protocol === 'vertex' || protocol === 'vertex-anthropic') return 'manual';
  return 'openai';
}

export function defaultAuthForProtocol(protocol: Provider['protocol'], hasEnvKey: boolean): Provider['auth'] {
  if (protocol === 'bedrock') return hasEnvKey ? 'api-key' : 'aws-sigv4';
  if (protocol === 'vertex' || protocol === 'vertex-anthropic') return hasEnvKey ? 'api-key' : 'google-adc';
  return 'api-key';
}
