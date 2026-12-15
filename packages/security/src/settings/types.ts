import type {
  ConfiguredHook,
  HookEventName,
  HookHandlerDefinition,
  HooksConfig,
  PermissionMode,
  PermissionRuleSet,
} from '@cosmew/contracts';

/**
 * Claude Code style settings (ADR 0061): `~/.cosmew/settings.json` (user), `<project>/.cosmew/settings.json`
 * (project, shared) and `<project>/.cosmew/settings.local.json` (local). Precedence is local > project > user
 * (a `--permission-mode`/`--allowedTools` launch overlay is the highest). Pure: parsing, merging, trust
 * and the pieces of the sandbox derived from rules. File access belongs to the composition root.
 *
 * Cosmew addition: a file inside the repository is untrusted data. Until the user approved its exact
 * content (a hash), it can only TIGHTEN: deny and ask rules apply, but allow rules, a looser default
 * mode, a disabled sandbox, excluded commands, extra domains and extra directories are ignored.
 */

export type SettingsScope = 'user' | 'project' | 'local' | 'cli';
export const SETTINGS_SCOPES: readonly SettingsScope[] = ['user', 'project', 'local'];

export interface SettingsFile {
  permissions: {
    allow: string[];
    ask: string[];
    deny: string[];
    defaultMode?: PermissionMode;
    additionalDirectories: string[];
  };
  sandbox: {
    enabled?: boolean;
    autoAllowBashIfSandboxed?: boolean;
    excludedCommands: string[];
    allowUnsandboxedCommands?: boolean;
    allowedDomains: string[];
  };
  hooks: HooksConfig;
}

export const emptySettingsFile = (): SettingsFile => ({
  permissions: {allow: [], ask: [], deny: [], additionalDirectories: []},
  sandbox: {excludedCommands: [], allowedDomains: []},
  hooks: {},
});

export interface ParsedHookSnippetEntry {
  event: HookEventName;
  matcher?: string;
  definition: HookHandlerDefinition;
  configured: ConfiguredHook;
}

export interface ParsedHookSnippetResult {
  entries: ParsedHookSnippetEntry[];
  problems: string[];
}

export interface SettingsLayer {
  scope: SettingsScope;
  file: SettingsFile;
  /** User-owned input (user settings, CLI flags) or a repository file the user approved by hash. */
  trusted: boolean;
  /** Directory relative `additionalDirectories` resolve against. */
  baseDir: string;
}

export interface EffectiveSettings {
  rules: PermissionRuleSet;
  defaultMode?: PermissionMode;
  /** Absolute directories whose files commands and edits may change besides the working directory. */
  additionalDirectories: string[];
  sandbox: {
    enabled: boolean;
    autoAllowBashIfSandboxed: boolean;
    excludedCommands: string[];
    allowUnsandboxedCommands: boolean;
    allowedDomains: string[];
  };
  /** Trusted lifecycle hooks merged in execution order (user -> project -> local). */
  hooks: ConfiguredHook[];
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
