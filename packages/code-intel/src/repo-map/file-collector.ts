import {readdirSync} from 'node:fs';
import {join} from 'node:path';
import {FutrynError} from '@cosmew/contracts';
import {looksBinary, VENDORED_DIRECTORIES, type ResolvedPath, type WorkspaceRoot} from '@cosmew/workspace';
import {supportsStaticOutline} from '../outline/types';
import {isGitignored, loadAncestorGitignoreRules, loadGitignoreFile, type GitignoreRule} from './gitignore';

export const REPO_MAP_LIMITS = {
  maxFiles: 120,
  maxWalkEntries: 4_000,
  maxFileBytes: 512 * 1024,
  maxTotalBytes: 8 * 1024 * 1024,
  maxChars: 12_000,
  maxSymbolsPerFile: 24,
  maxMethodsPerClass: 10,
  maxWorkspaceSymbolResults: 100,
} as const;

const MAX_NON_SOURCE_ENTRIES = REPO_MAP_LIMITS.maxWalkEntries * 16;

const EXTRA_SKIP_DIRS = new Set([
  ...VENDORED_DIRECTORIES.map(d => d.toLowerCase()),
  '.cosmew',
  '.claude',
  '.codex',
  '.next',
  '.nuxt',
  '.turbo',
  '.cache',
  '.svelte-kit',
  '.astro',
  '.gradle',
  'bazel-out',
  'bin',
  'obj',
  'tmp',
  'pods',
  'deriveddata',
  'coverage',
  'out',
  'target',
  '__pycache__',
  '.mypy_cache',
  '.pytest_cache',
  '.ruff_cache',
  '.venv',
  'venv',
]);

const SOURCE_ROOT_DIRS = new Set([
  'src',
  'packages',
  'apps',
  'lib',
  'cmd',
  'internal',
  'pkg',
  'crates',
  'core',
  'server',
  'client',
]);

const LOW_PRIORITY_DIRS = new Set(['assets', 'data', 'docs', 'fixtures', 'public', 'static']);

interface WalkNode {
  absDir: string;
  ignoreRel: string;
  relDir: string;
  tier: 0 | 1 | 2;
  rules: readonly GitignoreRule[];
}

function asciiCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted) throw new FutrynError('CANCELLED');
}

function childTier(parentTier: 0 | 1 | 2, dirName: string): 0 | 1 | 2 {
  const lower = dirName.toLowerCase();
  if (parentTier === 2 || LOW_PRIORITY_DIRS.has(lower)) return 2;
  if (parentTier === 0 || SOURCE_ROOT_DIRS.has(lower)) return 0;
  return 1;
}

export function collectCandidateFiles(
  workspace: WorkspaceRoot,
  root: ResolvedPath,
  resolvePath: (path: string) => ResolvedPath,
  canRead: (file: ResolvedPath) => boolean,
  signal?: AbortSignal,
): {files: ResolvedPath[]; walkCapped: boolean} {
  checkAbort(signal);
  if (root.kind === 'file') {
    if (!supportsStaticOutline(root.relative) || !canRead(root)) return {files: [], walkCapped: false};
    return {files: [root], walkCapped: false};
  }
  if (root.kind !== 'directory') return {files: [], walkCapped: false};

  const externalRoot = root.root !== workspace.root;
  const basePrefix = root.relative === '.' ? '' : root.relative.replace(/\/+$/, '');
  const ignoreBaseRoot = externalRoot ? root.root : workspace.root;
  const {rules: ancestorRules, startIgnoreRel} = loadAncestorGitignoreRules(ignoreBaseRoot, root.absolute);

  const queues: [WalkNode[], WalkNode[], WalkNode[]] = [[], [], []];
  const heads: [number, number, number] = [0, 0, 0];
  const resultsByTier: [ResolvedPath[], ResolvedPath[], ResolvedPath[]] = [[], [], []];

  queues[1].push({
    absDir: root.absolute,
    ignoreRel: startIgnoreRel,
    relDir: basePrefix,
    tier: 1,
    rules: ancestorRules,
  });

  let sourceVisited = 0;
  let nonSourceVisited = 0;
  let walkCapped = false;

  const dequeue = (): WalkNode | undefined => {
    for (let t = 0 as 0 | 1 | 2; t <= 2; t = (t + 1) as 0 | 1 | 2) {
      if (heads[t] < queues[t].length) {
        const node = queues[t][heads[t]++]!;
        return node;
      }
    }
    return undefined;
  };

  while (!walkCapped) {
    checkAbort(signal);
    const node = dequeue();
    if (!node) break;

    let entries;
    try {
      entries = readdirSync(node.absDir, {withFileTypes: true});
    } catch {
      continue;
    }

    const localRules = loadGitignoreFile(node.absDir, node.ignoreRel);
    const rules = localRules.length ? [...node.rules, ...localRules] : node.rules;

    entries.sort((a, b) => asciiCompare(a.name, b.name));

    for (const entry of entries) {
      checkAbort(signal);
      if (entry.isSymbolicLink()) continue;

      const absPath = join(node.absDir, entry.name);
      const rel = node.relDir ? `${node.relDir}/${entry.name}` : entry.name;
      const ignoreRel = node.ignoreRel ? `${node.ignoreRel}/${entry.name}` : entry.name;

      if (entry.isDirectory()) {
        if (EXTRA_SKIP_DIRS.has(entry.name.toLowerCase())) continue;
        if (isGitignored(rules, ignoreRel, true)) continue;
        sourceVisited++;
        if (sourceVisited > REPO_MAP_LIMITS.maxWalkEntries) {
          walkCapped = true;
          break;
        }
        const nextTier = childTier(node.tier, entry.name);
        queues[nextTier].push({
          absDir: absPath,
          ignoreRel,
          relDir: rel,
          tier: nextTier,
          rules,
        });
        continue;
      }

      if (!entry.isFile()) continue;

      // Tệp không phải mã nguồn không tiêu tốn hạn mức `maxWalkEntries` để cây chứa nhiều tài nguyên không làm cạn quota thư mục nguồn.
      if (!supportsStaticOutline(entry.name)) {
        nonSourceVisited++;
        if (nonSourceVisited > MAX_NON_SOURCE_ENTRIES) {
          walkCapped = true;
          break;
        }
        continue;
      }

      if (isGitignored(rules, ignoreRel, false)) continue;

      sourceVisited++;
      if (sourceVisited > REPO_MAP_LIMITS.maxWalkEntries) {
        walkCapped = true;
        break;
      }

      let resolved: ResolvedPath;
      try {
        resolved = resolvePath(externalRoot ? absPath : rel);
      } catch {
        continue;
      }
      if (resolved.kind !== 'file' || !canRead(resolved)) continue;
      resultsByTier[node.tier].push(resolved);
    }
  }

  for (const tierList of resultsByTier) {
    tierList.sort((a, b) => asciiCompare(a.relative, b.relative));
  }
  const files = [...resultsByTier[0], ...resultsByTier[1], ...resultsByTier[2]];
  return {files, walkCapped};
}

export function readSourceText(
  workspace: WorkspaceRoot,
  file: ResolvedPath,
  remainingBytes: number,
): {text: string; bytes: number} | null {
  const cap = Math.min(REPO_MAP_LIMITS.maxFileBytes, remainingBytes);
  if (cap <= 0) return null;
  try {
    const {bytes, size} = workspace.readBytes(file, cap);
    if (size > cap || bytes.length === 0 || looksBinary(bytes)) return null;
    const text = new TextDecoder('utf-8', {ignoreBOM: true}).decode(bytes);
    return {text, bytes: bytes.length};
  } catch {
    return null;
  }
}
