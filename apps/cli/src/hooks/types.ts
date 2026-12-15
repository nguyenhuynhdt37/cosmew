import {
  FutrynError,
  type ConfiguredHook,
  type ErrorCode,
  type HookSettingsScope,
  type PermissionMode,
  type PermissionSettingsPort,
  type PluginTrustState,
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

export function createCosmewError(code: ErrorCode, message: string): FutrynError {
  const error = new FutrynError(code);
  error.message = message;
  return error;
}
