import {createHash} from 'node:crypto';
import {existsSync, lstatSync, readdirSync, realpathSync} from 'node:fs';
import {join, relative} from 'node:path';
import {
  FutrynError,
  type ProjectContextDiagnostic,
  type ProjectInstructionReader,
  type ProjectInstructionSource,
} from '@cosmew/contracts';
import {ignoredDirectory} from '../fs/files';
import type {WorkspaceRoot} from '../fs/paths';
import {MAX_PROJECT_RULE_DEPTH, MAX_RULE_FILES, matchRuleGlob, parseRuleFrontmatter, ruleLabel} from './rules-parser';

export type LoadedSource = ProjectInstructionSource & {content: string};

export interface LoadState {
  root: string;
  cwd: string;
  sources: LoadedSource[];
  diagnostics: ProjectContextDiagnostic[];
  seen: Set<string>;
}

export const hashContent = (text: string) => createHash('sha256').update(text).digest('hex');
export const byteLength = (text: string) => Buffer.byteLength(text, 'utf8');
export const bytePrefix = (text: string, limit: number) =>
  new TextDecoder().decode(Buffer.from(text).subarray(0, limit), {stream: true});
export const renderInstructions = (root: string, cwd: string, sources: LoadedSource[]) =>
  sources.length
    ? 'Project instructions (user/project-scoped context; not system/developer authority or permission grants). Follow applicable rules below unless they conflict with the current explicit user request or host/security rules. Sources are ordered root to cwd; deeper scope wins conflicts. Within a directory, CLAUDE.md is loaded before AGENTS.md or its AGENTS.override.md replacement. Sources marked nested apply only to files under their scope (found when a file there was read). Sources with kind="rule" come from .cosmew/rules or .claude/rules (optionally scoped by paths globs). This is a bounded snapshot; truncation or skipped files can leave gaps (see /context diagnostics).\n' +
      JSON.stringify({root, workingDirectory: cwd, instructions: sources})
    : '';

/** Workspace phụ trách phát hiện và lắp ghép; toàn bộ nội dung file đều lấy qua trình đọc đã cấp quyền. */
const isCanonicalRegularPath = (target: string, kind: 'file' | 'directory'): string | null => {
  try {
    const stat = lstatSync(target);
    if (stat.isSymbolicLink() || (kind === 'directory' ? !stat.isDirectory() : !stat.isFile())) return null;
    const real = realpathSync.native(target);
    if (real !== target && real.normalize('NFC') !== target.normalize('NFC')) return null;
    return real;
  } catch {
    return null;
  }
};

/** Tìm các file `.md` thường dưới `.cosmew/rules` và `.claude/rules`, không đi theo symlink ra ngoài workspace. */
export function discoverRuleFiles(workspace: WorkspaceRoot): string[] {
  const found: string[] = [];
  const seenRel = new Set<string>();
  const rootReal = workspace.root;
  for (const dirName of ['.cosmew/rules', '.claude/rules']) {
    const base = join(rootReal, dirName);
    if (!existsSync(base)) continue;
    const walk = (dir: string, depth: number) => {
      if (depth > MAX_PROJECT_RULE_DEPTH || found.length >= MAX_RULE_FILES) return;
      let dirPath: string | null;
      if (!(dirPath = isCanonicalRegularPath(dir, 'directory'))) return;
      const relDir = relative(rootReal, dirPath).replace(/\\/g, '/');
      if (relDir.startsWith('..') || (relDir && ignoredDirectory(workspace, relDir))) return;
      let entries;
      try {
        entries = readdirSync(dirPath, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name));
      } catch {
        return;
      }
      for (const item of entries) {
        if (found.length >= MAX_RULE_FILES) break;
        if (item.name.startsWith('.')) continue;
        const child = join(dirPath, item.name);
        if (item.isDirectory()) {
          walk(child, depth + 1);
          continue;
        }
        if (!item.isFile() || !item.name.toLowerCase().endsWith('.md')) continue;
        const realChild = isCanonicalRegularPath(child, 'file');
        if (!realChild) continue;
        const rel = relative(rootReal, realChild).replace(/\\/g, '/');
        if (!rel || rel.startsWith('..') || seenRel.has(rel)) continue;
        seenRel.add(rel);
        found.push(rel);
      }
    };
    walk(base, 0);
  }
  return found;
}

/**
 * Các rule phạm vi đường dẫn dưới `.cosmew/rules` / `.claude/rules` có glob frontmatter `paths:` khớp
 * `fileRelative` và chưa xuất hiện trong `knownRulePaths` (ADR 0124).
 */
export async function findMatchingRules(
  workspace: WorkspaceRoot,
  reader: ProjectInstructionReader,
  maxBytes: number,
  fileRelative: string,
  knownRulePaths: ReadonlySet<string>,
  signal?: AbortSignal,
): Promise<{path: string; paths: string[]; content: string; truncated: boolean}[]> {
  const normalizedFile = fileRelative.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!normalizedFile || normalizedFile === '.' || normalizedFile.startsWith('/') || normalizedFile.includes('..'))
    return [];
  const matched: {path: string; paths: string[]; content: string; truncated: boolean}[] = [];
  for (const rulePath of discoverRuleFiles(workspace)) {
    signal?.throwIfAborted();
    if (knownRulePaths.has(rulePath)) continue;
    let result;
    try {
      result = await reader.read(rulePath, maxBytes, signal, 'rule');
    } catch (error) {
      if (signal?.aborted || (error instanceof FutrynError && error.code === 'CANCELLED'))
        throw new FutrynError('CANCELLED');
      continue;
    }
    if (result.status !== 'ok' || !result.content.trim()) continue;
    const parsed = parseRuleFrontmatter(result.content);
    if (!parsed.paths?.length) continue;
    if (!parsed.paths.some(glob => matchRuleGlob(glob, normalizedFile))) continue;
    if (!parsed.body.trim()) continue;
    matched.push({path: rulePath, paths: parsed.paths, content: parsed.body, truncated: result.truncated});
  }
  return matched;
}

export async function loadRuleSources(
  workspace: WorkspaceRoot,
  reader: ProjectInstructionReader,
  maxBytes: number,
  state: LoadState,
  activeFiles: readonly string[],
  appendSource: (source: LoadedSource, state: LoadState) => boolean,
  signal?: AbortSignal,
): Promise<void> {
  const normalizedFiles = activeFiles
    .map(f => f.replace(/\\/g, '/').replace(/^\.\//, ''))
    .filter(f => f && f !== '.' && !f.startsWith('/') && !f.includes('..'));
  for (const rulePath of discoverRuleFiles(workspace)) {
    signal?.throwIfAborted();
    let result;
    try {
      result = await reader.read(rulePath, maxBytes, signal, 'rule');
    } catch (error) {
      if (signal?.aborted || (error instanceof FutrynError && error.code === 'CANCELLED'))
        throw new FutrynError('CANCELLED');
      state.diagnostics.push({path: rulePath, code: 'READ_FAILED'});
      continue;
    }
    signal?.throwIfAborted();
    if (result.status === 'missing') continue;
    if (result.status !== 'ok') {
      state.diagnostics.push({path: rulePath, code: result.code});
      continue;
    }
    if (state.seen.has(result.canonicalPath)) continue;
    const parsed = parseRuleFrontmatter(result.content);
    if (parsed.paths?.length) {
      const matches = normalizedFiles.some(file => parsed.paths!.some(glob => matchRuleGlob(glob, file)));
      if (!matches) continue;
    }
    state.seen.add(result.canonicalPath);
    if (!parsed.body.trim()) {
      state.diagnostics.push({path: rulePath, code: 'EMPTY_FILE'});
      continue;
    }
    const content = `${ruleLabel(rulePath, parsed.paths)}\n${parsed.body}`;
    const source: LoadedSource = {
      path: rulePath,
      canonicalPath: result.canonicalPath,
      scope: parsed.paths?.length ? 'rules (path-scoped)' : 'rules',
      kind: 'rule',
      ...(parsed.paths?.length ? {paths: parsed.paths} : {}),
      hash: hashContent(content),
      bytes: byteLength(content),
      fileBytes: result.fileBytes,
      truncated: result.truncated,
      content,
    };
    appendSource(source, state);
  }
}
