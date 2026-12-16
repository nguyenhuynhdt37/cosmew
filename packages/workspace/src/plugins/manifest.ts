import {readFileSync, realpathSync} from 'node:fs';
import {basename, join} from 'node:path';
import {
  describeHookFlags,
  type ConfiguredHook,
  type PluginAssetCounts,
  type PluginFormatKind,
  type PluginGrantSummary,
  type PluginManifest,
} from '@cosmew/contracts';
import {
  countMarkdownFiles,
  countSkillsInDir,
  loadPluginJsonAsset,
  normalizePathList,
  parseHooksObject,
  parseRawLspServers,
  parseRawMcpServers,
  summarizeLspGrant,
  summarizeMcpGrant,
} from './assets';
import {
  extractAuthor,
  hashScannedPluginFiles,
  isPlainObject,
  isRealEntry,
  isValidPluginId,
  resolveSafePluginFile,
  sanitizeHomepageUrl,
  sanitizeOneLine,
  sanitizeTags,
  scanPluginFiles,
} from './scanner';
import {
  HOOKS_FILE_CANDIDATES,
  INFERRED_ASSET_DIRS,
  INFERRED_ASSET_FILES,
  LSP_FILE_CANDIDATES,
  MANIFEST_CANDIDATES,
  MCP_FILE_CANDIDATES,
  type ManifestCandidate,
  type ParsePluginDirectoryOptions,
  type ParsedPluginPackage,
} from './types';

export function findManifestCandidate(
  canonicalRoot: string,
  rejectAllSymlinks: boolean,
): ManifestCandidate | undefined {
  for (const candidate of MANIFEST_CANDIDATES) {
    const abs = join(canonicalRoot, candidate.rel);
    const real = resolveSafePluginFile(canonicalRoot, abs, rejectAllSymlinks);
    if (real) {
      return {abs, real, format: candidate.format, parser: candidate.parser};
    }
  }
  return undefined;
}

function hasInferredPluginAssets(canonicalRoot: string, rejectAllSymlinks: boolean): boolean {
  for (const dir of INFERRED_ASSET_DIRS) {
    if (isRealEntry(join(canonicalRoot, dir), 'dir')) return true;
  }
  for (const file of INFERRED_ASSET_FILES) {
    if (resolveSafePluginFile(canonicalRoot, join(canonicalRoot, file), rejectAllSymlinks)) return true;
  }
  return false;
}

function normalizeInferredPluginName(raw: string): string | undefined {
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .replace(/[-._]+$/, '')
    .slice(0, 64);
  if (!normalized || !isValidPluginId(normalized)) return undefined;
  return normalized;
}

export function parseManifestRawObject(realPath: string, parser: 'json' | 'toml'): Record<string, unknown> {
  let parsedRaw: unknown;
  try {
    const text = readFileSync(realPath, 'utf8');
    parsedRaw = parser === 'toml' ? Bun.TOML.parse(text) : JSON.parse(text);
  } catch {
    throw new Error(`Plugin manifest is not valid ${parser.toUpperCase()}.`);
  }
  if (!isPlainObject(parsedRaw)) {
    throw new Error(`Plugin manifest must be a ${parser.toUpperCase()} object.`);
  }
  // File `plugin.toml` của Codex có thể bọc các trường siêu dữ liệu bên trong `[plugin]`.
  if (isPlainObject(parsedRaw.plugin)) {
    const {plugin: nested, ...rest} = parsedRaw;
    return {...rest, ...nested};
  }
  return parsedRaw;
}

/**
 * Xác thực và phân tích thư mục plugin thành siêu dữ liệu chuẩn hoá, tài nguyên, hook, đặc tả MCP/LSP và hash SHA-256.
 * Hỗ trợ Cosmew (`.cosmew-plugin/plugin.json`, `plugin.json`), Claude Code (`.claude-plugin/plugin.json`),
 * Codex CLI (`.codex-plugin/plugin.{json,toml}`, `plugin.toml`), Cursor (`.cursor-plugin/plugin.json`),
 * Gemini (`.gemini-plugin/plugin.json`), và cấu trúc plugin chỉ gồm tài nguyên tự suy luận.
 * Ném Error chẩn đoán an toàn nếu gói vi phạm ranh giới bảo mật hoặc có manifest không hợp lệ.
 */
export function parsePluginDirectory(
  pluginDir: string,
  expectedId?: string,
  options?: ParsePluginDirectoryOptions,
): ParsedPluginPackage {
  const rejectAllSymlinks = options?.rejectAllSymlinks === true;
  const scanned = scanPluginFiles(pluginDir, options);
  if (scanned.error) throw new Error(scanned.error);
  const canonicalRoot = realpathSync(pluginDir);

  const contentHash = hashScannedPluginFiles(scanned.files);
  const diagnostics: string[] = [];

  const manifestCandidate = findManifestCandidate(canonicalRoot, rejectAllSymlinks);
  let manifestFormat: PluginFormatKind;
  let rawManifest: Record<string, unknown>;
  let name: string;

  if (manifestCandidate) {
    manifestFormat = manifestCandidate.format;
    rawManifest = parseManifestRawObject(manifestCandidate.real, manifestCandidate.parser);
    name = typeof rawManifest.name === 'string' ? rawManifest.name.trim() : '';
    if (!isValidPluginId(name)) {
      throw new Error('Plugin manifest "name" must match /^[a-z0-9][a-z0-9._-]{0,63}$/.');
    }
    if (expectedId && name !== expectedId) {
      throw new Error(`Plugin manifest name "${name}" does not match installed directory "${expectedId}".`);
    }
  } else {
    const inferredName = expectedId
      ? isValidPluginId(expectedId.trim())
        ? expectedId.trim()
        : undefined
      : normalizeInferredPluginName(basename(canonicalRoot));
    if (!hasInferredPluginAssets(canonicalRoot, rejectAllSymlinks) || !inferredName) {
      throw new Error(
        'Missing plugin manifest (expected .cosmew-plugin/plugin.json, .claude-plugin/plugin.json, .codex-plugin/plugin.{json,toml}, .cursor-plugin/plugin.json, .gemini-plugin/plugin.json, plugin.json, or plugin.toml).',
      );
    }
    manifestFormat = 'inferred';
    rawManifest = {};
    name = inferredName;
    diagnostics.push('No manifest file found; inferred plugin layout from directory assets.');
  }

  const version =
    typeof rawManifest.version === 'string' && rawManifest.version.trim().length > 0
      ? rawManifest.version.trim().slice(0, 64)
      : '0.0.0';
  const description = sanitizeOneLine(rawManifest.description, 500);
  const author = extractAuthor(rawManifest.author);
  const homepage = sanitizeHomepageUrl(rawManifest.homepage);
  const tags = sanitizeTags(rawManifest.tags ?? rawManifest.keywords);

  // Manifest Codex có thể dùng cờ boolean bật khả năng (vd `skills = true`); coi boolean như phát hiện mặc định.
  const skillDirs = normalizePathList({
    raw: rawManifest.skills,
    defaultRel: 'skills',
    pluginRoot: canonicalRoot,
    diagnostics,
    label: 'skills',
    rejectAllSymlinks,
  });
  const commandDirs = normalizePathList({
    raw: rawManifest.commands,
    defaultRel: 'commands',
    pluginRoot: canonicalRoot,
    diagnostics,
    label: 'commands',
    rejectAllSymlinks,
  });
  const agentDirs = normalizePathList({
    raw: rawManifest.agents,
    defaultRel: 'agents',
    pluginRoot: canonicalRoot,
    diagnostics,
    label: 'agents',
    rejectAllSymlinks,
  });

  const hooks = loadPluginJsonAsset<ConfiguredHook[]>({
    root: canonicalRoot,
    rawField: rawManifest.hooks,
    label: 'hooks',
    candidates: HOOKS_FILE_CANDIDATES,
    fallback: [],
    diagnostics,
    parse: raw => parseHooksObject(raw, name, canonicalRoot, diagnostics),
    rejectAllSymlinks,
  });

  const rawMcpServers = loadPluginJsonAsset<Record<string, unknown>>({
    root: canonicalRoot,
    rawField: rawManifest.mcpServers ?? rawManifest.mcp_servers,
    label: 'MCP',
    candidates: MCP_FILE_CANDIDATES,
    fallback: {},
    diagnostics,
    parse: raw => parseRawMcpServers(raw, canonicalRoot, diagnostics),
    rejectAllSymlinks,
  });

  const rawLspServers = loadPluginJsonAsset<Record<string, unknown>>({
    root: canonicalRoot,
    rawField: rawManifest.lspServers ?? rawManifest.lsp_servers,
    label: 'LSP',
    candidates: LSP_FILE_CANDIDATES,
    fallback: {},
    diagnostics,
    parse: raw => parseRawLspServers(raw, canonicalRoot, diagnostics),
    rejectAllSymlinks,
  });
  const lspServerNames = Object.keys(rawLspServers);

  const grants: PluginGrantSummary[] = [
    ...hooks.map(hook => {
      const flags = describeHookFlags(hook);
      const flagSuffix = flags.length ? ` [${flags.join(', ')}]` : '';
      const preview = hook.command.length > 160 ? hook.command.slice(0, 157) + '...' : hook.command;
      return {
        kind: 'hook' as const,
        summary: `${hook.event}${hook.matcher ? `(${hook.matcher})` : ''}${flagSuffix}: ${preview}`,
      };
    }),
    ...Object.entries(rawMcpServers).map(([serverName, spec]) => ({
      kind: 'mcp' as const,
      summary: summarizeMcpGrant(serverName, spec),
    })),
    ...Object.entries(rawLspServers).map(([serverName, spec]) => ({
      kind: 'lsp' as const,
      summary: summarizeLspGrant(serverName, spec),
    })),
  ];

  const counts: PluginAssetCounts = {
    skills: skillDirs.reduce((sum, entry) => sum + countSkillsInDir(entry, canonicalRoot, rejectAllSymlinks), 0),
    commands: commandDirs.reduce(
      (sum, entry) => sum + countMarkdownFiles(entry, 4, canonicalRoot, rejectAllSymlinks),
      0,
    ),
    agents: agentDirs.reduce((sum, entry) => sum + countMarkdownFiles(entry, 1, canonicalRoot, rejectAllSymlinks), 0),
    hooks: hooks.length,
    mcpServers: Object.keys(rawMcpServers).length,
    ...(lspServerNames.length > 0 ? {lspServers: lspServerNames.length} : {}),
  };

  const manifest: PluginManifest = {
    name,
    version,
    description,
    format: manifestFormat,
    ...(author ? {author} : {}),
    ...(homepage ? {homepage} : {}),
    ...(tags ? {tags} : {}),
  };

  return {
    manifest,
    format: manifestFormat,
    contentHash,
    skillDirs,
    commandDirs,
    agentDirs,
    hooks,
    rawMcpServers,
    rawLspServers,
    lspServerNames,
    grants,
    counts,
    diagnostics,
  };
}
