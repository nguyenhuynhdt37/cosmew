import {
  FutrynError,
  type ConfiguredHook,
  type ErrorCode,
  type HookImportSourceId,
  type HookPromptPort,
  type HookSettingsScope,
  type ModelPort,
  type PermissionMode,
  type PermissionSettingsPort,
  type PluginTrustState,
  type Usage,
} from '@cosmew/contracts';
import type {HookExecutor} from '@cosmew/tools';

export const MAX_IMPORT_ITEMS_PER_BATCH = 64;
export const MAX_HOOK_MATCHER_CHARS = 128;
export const MAX_DIAGNOSTICS = 32;

export interface PluginHooksEntry {
  pluginId: string;
  enabled: boolean;
  trustState: PluginTrustState;
  hooks: ConfiguredHook[];
}

export interface HooksManagerOptions {
  permissionSettings: PermissionSettingsPort;
  hookExecutor: HookExecutor;
  workspace: string;
  getPermissionMode?: () => PermissionMode;
  pluginHooks?: () => PluginHooksEntry[];
  redact?: (text: string) => string;
}

export interface IndexedPluginHook {
  id: string;
  pluginId: string;
  enabled: boolean;
  trustState: PluginTrustState;
  configured: ConfiguredHook;
}

export interface ResolvedHookRecord {
  configured: ConfiguredHook;
  scope: HookSettingsScope | 'plugin';
  trusted: boolean;
  trustReason?: string;
}

export type HookImportFileFormat = 'settings' | 'standalone';

export interface HookSourceSpec {
  id: HookImportSourceId;
  label: string;
  filename: string;
  format: HookImportFileFormat;
  untrustedWorkspace?: boolean;
}

export interface DiscoverHookImportsOptions {
  includeWorkspace?: boolean;
  home?: string;
  platform?: NodeJS.Platform;
  environment?: Readonly<Record<string, string | undefined>>;
}

export interface HookPromptEvaluatorOptions {
  resolveModel(requestedModel?: string): {model: ModelPort; modelId: string; recordUsage(usage: Usage): void};
  redact(text: string): string;
}

export interface HookAgentEvaluatorOptions {
  runExplore(prompt: string, model: string | undefined, signal?: AbortSignal): Promise<string>;
  fallbackPromptEvaluator: HookPromptPort;
  redact(text: string): string;
}

export function createCosmewError(code: ErrorCode, message: string): FutrynError {
  const error = new FutrynError(code);
  error.message = message;
  return error;
}
