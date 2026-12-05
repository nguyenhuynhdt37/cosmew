export {
  locateWriteTarget,
  WorkspaceDenied,
  WorkspaceRoot,
  looksBinary,
  type ResolvedPath,
  type WriteTarget,
} from './paths';
export {
  parseFileLineMentions,
  resolveFileLineMentions,
  type FileLineMention,
  type ResolveFileMentionsOptions,
} from './file-mentions';
export {
  ignoredDirectories,
  ignoredDirectory,
  listWorkspaceFiles,
  VENDORED_DIRECTORIES,
  type FileListing,
} from './files';
export {
  ProjectContextLoader,
  MAX_PROJECT_RULE_DEPTH,
  nestedLabel,
  ruleLabel,
  parseRuleFrontmatter,
  matchRuleGlob,
  extractAtImports,
} from './project-context';
export {
  MAX_PATCH_FILE_BYTES,
  SecureFiles,
  WriteBoundaryError,
  writePath,
  contentHash,
  type FileSnapshot,
} from './secure-files';
export {scanExecutionMasks, type ExecutionMasks, type MaskDecision} from './execution-masks';
export {SkillCatalog, renderSkillCatalog, skillInvocations} from './skills';
export {
  parseSkillDocument,
  parseCommandDocument,
  expandCommandArguments,
  SKILL_NAME,
  SKILL_FILE_BYTES,
} from './skill-parser';
export {
  AgentDefinitionCatalog,
  parseAgentDocument,
  AGENT_FILE_BYTES,
  AGENT_DESCRIPTION_CHARS,
} from './agent-definitions';
export {
  GitWorktrees,
  WorktreeError,
  type GitWorktreesOptions,
  type WorktreeFinish,
  type WorktreeInfo,
  type WorktreeRefusal,
} from './worktrees';
export {computeWorkspaceGitDiff, refreshWorkspaceGitDiff, type GitDiffOptions} from './git-diff';

export {captureWorkspaceDiffSnapshot, type WorkspaceDiffSnapshot} from './diff-baseline';
export {
  computePluginDirectoryHash,
  copyPluginDirectorySafe,
  parseMarketplaceDirectory,
  parsePluginDirectory,
  resolveSafePluginSubpath,
  MAX_INSTALLED_PLUGINS,
  MAX_MARKETPLACE_MANIFEST_BYTES,
  MAX_MARKETPLACE_PLUGINS,
  MAX_PLUGIN_FILES,
  MAX_PLUGIN_FILE_BYTES,
  MAX_PLUGIN_TOTAL_BYTES,
  type MarketplacePluginSourceSpec,
  type ParsedMarketplaceCatalog,
  type ParsedMarketplacePluginEntry,
  type ParsedPluginPackage,
} from './plugins';
export {
  createWorkspaceFingerprint,
  isVerificationScratchPath,
  workspaceFingerprintDigest,
  type WorkspaceFingerprintPort,
  type WorkspaceFingerprint,
} from './verification-fingerprint';

export {detectProductSurface} from './product-surface';
