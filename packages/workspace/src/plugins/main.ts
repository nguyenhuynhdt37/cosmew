import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {dirname, join} from 'node:path';
import {findManifestCandidate, parseManifestRawObject, parsePluginDirectory} from './manifest';
import {
  clonePlainData,
  extractAuthor,
  isPlainObject,
  isValidPluginId,
  resolveSafePluginFile,
  resolveSafePluginSubpath,
  sanitizeHomepageUrl,
  sanitizeOneLine,
  sanitizeTags,
  scanPluginFiles,
} from './scanner';
import {
  FORBIDDEN_KEYS,
  HOOKS_FILE_CANDIDATES,
  LSP_FILE_CANDIDATES,
  MCP_FILE_CANDIDATES,
  type CopyPluginDirectoryOptions,
  type ManifestCandidate,
  type ParsedPluginPackage,
  type PluginOverlayManifest,
} from './types';

function readJsonObjectFromStaging(
  stagingRoot: string,
  field: unknown,
  candidates: readonly string[],
  unwrapKeys: readonly string[],
): Record<string, unknown> {
  const canonicalStaging = realpathSync(stagingRoot);
  const extract = (raw: unknown): Record<string, unknown> => {
    if (!isPlainObject(raw)) return {};
    for (const key of unwrapKeys) {
      if (isPlainObject(raw[key])) {
        const cloned = clonePlainData(raw[key]);
        return isPlainObject(cloned) ? cloned : {};
      }
    }
    const cloned = clonePlainData(raw);
    return isPlainObject(cloned) ? cloned : {};
  };

  if (typeof field === 'string') {
    const resolved = resolveSafePluginSubpath(canonicalStaging, field.trim());
    const real = resolved ? resolveSafePluginFile(canonicalStaging, resolved, true) : undefined;
    if (!real) return {};
    try {
      return extract(JSON.parse(readFileSync(real, 'utf8')));
    } catch {
      return {};
    }
  }
  if (isPlainObject(field)) return extract(field);
  for (const candidate of candidates) {
    const real = resolveSafePluginFile(canonicalStaging, join(canonicalStaging, candidate), true);
    if (!real) continue;
    try {
      return extract(JSON.parse(readFileSync(real, 'utf8')));
    } catch {
      return {};
    }
  }
  return {};
}

function mergeHookObjects(base: Record<string, unknown>, extra: Record<string, unknown>): Record<string, unknown> {
  const merged: Record<string, unknown> = {...base};
  for (const [eventName, entries] of Object.entries(extra)) {
    if (FORBIDDEN_KEYS.has(eventName)) continue;
    const prev = merged[eventName];
    if (Array.isArray(prev) && Array.isArray(entries)) {
      merged[eventName] = [...prev, ...entries];
    } else {
      merged[eventName] = entries;
    }
  }
  return merged;
}

function writeMergedOverlayManifest(
  stagingDir: string,
  existingCandidate: ManifestCandidate | undefined,
  overlay: PluginOverlayManifest,
): void {
  const existingRaw = existingCandidate ? parseManifestRawObject(existingCandidate.real, existingCandidate.parser) : {};
  const clonedBase = clonePlainData(existingRaw);
  const merged: Record<string, unknown> = isPlainObject(clonedBase) ? {...clonedBase} : {};

  merged.name = overlay.name;

  const existingVersion =
    typeof existingRaw.version === 'string' && existingRaw.version.trim().length > 0
      ? existingRaw.version.trim().slice(0, 64)
      : undefined;
  const overlayVersion =
    typeof overlay.version === 'string' && overlay.version.trim().length > 0
      ? overlay.version.trim().slice(0, 64)
      : undefined;
  merged.version = existingVersion ?? overlayVersion ?? '0.0.0';

  const existingDescription = sanitizeOneLine(existingRaw.description, 500);
  const overlayDescription = sanitizeOneLine(overlay.description, 500);
  merged.description = existingDescription || overlayDescription;

  const author = extractAuthor(existingRaw.author) ?? extractAuthor(overlay.author);
  if (author) merged.author = author;

  const homepage = sanitizeHomepageUrl(existingRaw.homepage) ?? sanitizeHomepageUrl(overlay.homepage);
  if (homepage) merged.homepage = homepage;

  const existingTags = sanitizeTags(existingRaw.tags ?? existingRaw.keywords) ?? [];
  const overlayTags = sanitizeTags(overlay.tags) ?? [];
  const combinedTags = sanitizeTags([...existingTags, ...overlayTags]);
  if (combinedTags) merged.tags = combinedTags;

  if (overlay.skills && overlay.skills.length > 0) {
    const existingSkills =
      typeof existingRaw.skills === 'string'
        ? [existingRaw.skills]
        : Array.isArray(existingRaw.skills)
          ? existingRaw.skills.filter((s): s is string => typeof s === 'string')
          : [];
    const combinedSkills: string[] = [];
    for (const item of [...existingSkills, ...overlay.skills]) {
      const trimmed = item.trim();
      if (trimmed && !combinedSkills.includes(trimmed)) combinedSkills.push(trimmed);
    }
    if (combinedSkills.length > 0) merged.skills = combinedSkills;
  }

  if (overlay.hooks !== undefined) {
    const overlayHooksCloned = clonePlainData(overlay.hooks);
    if (isPlainObject(overlayHooksCloned)) {
      const baseHooks = readJsonObjectFromStaging(stagingDir, existingRaw.hooks, HOOKS_FILE_CANDIDATES, ['hooks']);
      const extraHooks = isPlainObject(overlayHooksCloned.hooks)
        ? (overlayHooksCloned.hooks as Record<string, unknown>)
        : overlayHooksCloned;
      merged.hooks = mergeHookObjects(baseHooks, extraHooks);
    } else if (typeof overlayHooksCloned === 'string' && existingRaw.hooks === undefined) {
      merged.hooks = overlayHooksCloned;
    }
  }

  if (overlay.mcpServers && Object.keys(overlay.mcpServers).length > 0) {
    const baseMcp = readJsonObjectFromStaging(
      stagingDir,
      existingRaw.mcpServers ?? existingRaw.mcp_servers,
      MCP_FILE_CANDIDATES,
      ['mcpServers', 'mcp_servers'],
    );
    const overlayMcp = clonePlainData(overlay.mcpServers);
    if (isPlainObject(overlayMcp)) {
      merged.mcpServers = {...baseMcp, ...overlayMcp};
      delete merged.mcp_servers;
    }
  }

  if (overlay.lspServers && Object.keys(overlay.lspServers).length > 0) {
    const baseLsp = readJsonObjectFromStaging(
      stagingDir,
      existingRaw.lspServers ?? existingRaw.lsp_servers,
      LSP_FILE_CANDIDATES,
      ['lspServers', 'lsp_servers'],
    );
    const overlayLsp = clonePlainData(overlay.lspServers);
    if (isPlainObject(overlayLsp)) {
      merged.lspServers = {...baseLsp, ...overlayLsp};
      delete merged.lsp_servers;
    }
  }

  const outDir = join(stagingDir, '.cosmew-plugin');
  mkdirSync(outDir, {recursive: true, mode: 0o700});
  writeFileSync(join(outDir, 'plugin.json'), `${JSON.stringify(merged, null, 2)}\n`, {mode: 0o600});
}

/**
 * Sao chép an toàn thư mục plugin cục bộ đã xác thực vào thư mục đích bằng kỹ thuật dàn dựng (staging) nguyên tử.
 * Bỏ qua `.git` và `.DS_Store`, giải tham chiếu symlink file an toàn trong gốc thành file thường thật,
 * từ chối symlink thoát gốc/không phải file, `node_modules` và vi phạm trần dung lượng/số file trước khi chạm vào đích.
 * Tuỳ chọn ghi nhận `.cosmew-plugin/plugin.json` đã gộp khi có `overlayManifest` và chưa có manifest hoặc `strict === false`.
 */
export function copyPluginDirectorySafe(
  sourceDir: string,
  destinationDir: string,
  options?: CopyPluginDirectoryOptions,
): ParsedPluginPackage {
  const scanned = scanPluginFiles(sourceDir);
  if (scanned.error) throw new Error(scanned.error);
  const canonicalSource = realpathSync(sourceDir);

  const overlay = options?.overlayManifest;
  if (overlay) {
    const overlayName = typeof overlay.name === 'string' ? overlay.name.trim() : '';
    if (!isValidPluginId(overlayName)) {
      throw new Error('Plugin overlay manifest "name" must match /^[a-z0-9][a-z0-9._-]{0,63}$/.');
    }
    if (options?.expectedId && overlayName !== options.expectedId) {
      throw new Error(
        `Plugin overlay manifest name "${overlayName}" does not match expected id "${options.expectedId}".`,
      );
    }
  }

  const sourceManifest = findManifestCandidate(canonicalSource, false);
  const willWriteOverlay = Boolean(overlay && (!sourceManifest || overlay.strict === false));

  let expectedFinalId = options?.expectedId;
  if (!willWriteOverlay) {
    const parsed = parsePluginDirectory(canonicalSource, options?.expectedId);
    expectedFinalId = expectedFinalId ?? parsed.manifest.name;
  } else if (overlay) {
    expectedFinalId = expectedFinalId ?? overlay.name.trim();
  }

  const parent = dirname(destinationDir);
  mkdirSync(parent, {recursive: true, mode: 0o700});
  const suffix = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const stagingDir = `${destinationDir}.staging-${suffix}`;
  const backupDir = `${destinationDir}.backup-${suffix}`;
  mkdirSync(stagingDir, {recursive: true, mode: 0o700});
  const pathEntryExists = (targetPath: string): boolean => {
    try {
      lstatSync(targetPath);
      return true;
    } catch {
      return false;
    }
  };
  let movedOldToBackup = false;
  let movedStagingToDest = false;
  try {
    for (const file of scanned.files) {
      const destFile = join(stagingDir, file.relPath);
      mkdirSync(dirname(destFile), {recursive: true, mode: 0o700});
      copyFileSync(file.realPath, destFile);
    }

    if (willWriteOverlay && overlay) {
      const canonicalStaging = realpathSync(stagingDir);
      const stagingManifest = findManifestCandidate(canonicalStaging, true);
      writeMergedOverlayManifest(canonicalStaging, stagingManifest, {...overlay, name: overlay.name.trim()});
    }

    // Xác thực chặt thư mục dàn dựng đã hiện thực hoá (không cho phép bất kỳ symlink nào) trước khi chạm vào đích.
    parsePluginDirectory(stagingDir, expectedFinalId, {rejectAllSymlinks: true});

    if (pathEntryExists(destinationDir)) {
      renameSync(destinationDir, backupDir);
      movedOldToBackup = true;
    }
    renameSync(stagingDir, destinationDir);
    movedStagingToDest = true;

    const finalParsed = parsePluginDirectory(destinationDir, expectedFinalId, {rejectAllSymlinks: true});
    if (movedOldToBackup && pathEntryExists(backupDir)) {
      try {
        rmSync(backupDir, {recursive: true, force: true});
      } catch {
        /* dọn thư mục sao lưu theo cơ chế cố gắng hết sức sau khi tráo đổi thành công */
      }
    }
    return finalParsed;
  } catch (error) {
    if (movedStagingToDest && pathEntryExists(destinationDir)) {
      try {
        rmSync(destinationDir, {recursive: true, force: true});
      } catch {
        /* dọn thư mục đích bị lỗi theo cơ chế cố gắng hết sức */
      }
    }
    if (movedOldToBackup && pathEntryExists(backupDir) && !pathEntryExists(destinationDir)) {
      try {
        renameSync(backupDir, destinationDir);
      } catch {
        /* giữ backupDir trên đĩa nếu khôi phục thất bại */
      }
    }
    try {
      rmSync(stagingDir, {recursive: true, force: true});
    } catch {
      /* dọn thư mục dàn dựng theo cơ chế cố gắng hết sức */
    }
    throw error;
  }
}
