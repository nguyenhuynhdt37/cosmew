export {
  SETTINGS_SCOPES,
  emptySettingsFile,
  type EffectiveSettings,
  type ParsedHookSnippetEntry,
  type ParsedHookSnippetResult,
  type SettingsFile,
  type SettingsLayer,
  type SettingsScope,
} from './settings/types';
export {
  countSettingsHooks,
  parseHooksRecord,
  parseHooksSnippet,
  parseStandaloneHooksFile,
} from './settings/hook-parser';
export {describeLoosening, parseSettings, settingsHash} from './settings/parser';
export {matchesExcludedCommand, matchesHookEventMatcher, matchesHookMatcher} from './settings/hook-matcher';
export {mergeSettings, sandboxPathGlobs, splitRuleList} from './settings/main';

export {
  MAX_DANGEROUS_COMMAND_WRAPPER_DEPTH,
  type CommandClassification,
  type DangerousCommandMatch,
  type ShellParsers,
} from './commands/types';
export {SAFE_GIT_GLOBAL_OPTIONS, isKnownSafeCommand} from './commands/safe-commands';
export {
  TRUSTED_SHELL_DIRECTORIES,
  dangerousCommandMatch,
  extractShellScript,
  isProgramLaunch,
  trustedShell,
} from './commands/dangerous-commands';
export {APPROVAL_KIND_FOR_REASON, classifyCommand, commandText} from './commands/main';

export {Redactor, isSensitiveConfigKey, redactModel, registerConfigSecrets, terminalText} from './redaction/main';
export {SecureVault} from './redaction/secure-vault';
export {
  EncryptedFileVault,
  encryptedFileEntryOpener,
  fileKeyEncryptedEntryOpener,
  openKeychainEntry,
  type EncryptedVaultOptions,
  type KeyringEntryLike,
  type LegacyMigrationOptions,
  type LegacyMigrationReport,
  type VaultBackendMode,
} from './redaction/vault-file';
export {
  VAULT_FILE_FILENAME,
  VAULT_KEY_FILENAME,
  readValidatedKeyFile,
  resolveFileMasterKey,
  writeExclusiveKeyFile,
  type ResolveFileMasterKeyOptions,
} from './redaction/vault-key-file';
export {OpenRouterPKCE} from './redaction/provider-oauth';

export type {ExecPolicyContext, ExecSandbox, ReadPolicyContext, WritePolicyContext} from './policy/types';
export {
  PROTECTED_STATE_READ_REASON,
  SECRET_FILE_EXCEPTIONS,
  SECRET_FILE_RULES,
  SENSITIVE_HOME_PATHS,
  isSecretFile,
} from './policy/secret-files';
export {ChildSessionGrants, SessionGrants} from './policy/session-grants';
export {ConfiguredNetworkPolicy, fetchModelsDev, validateEndpoint} from './policy/network-policy';
export {MAX_COMMAND_CHARS, evaluateExec, evaluateRead, evaluateStdin, evaluateWrite} from './policy/main';
