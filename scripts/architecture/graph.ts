import {existsSync, readdirSync, readFileSync, statSync} from 'node:fs';
import {dirname, extname, join, relative, resolve} from 'node:path';
import {
  DEEP_COSMEW_SRC_RE,
  IGNORED_DIRS,
  JS_EXTENSIONS,
  SOURCE_EXTENSIONS,
  isWithinDir,
  readJsonFile,
  toPosixPath,
  type ArchitectureViolation,
  type LocalPathAlias,
  type ModuleSpecifierOccurrence,
  type PackageManifest,
  type WorkspaceInfo,
} from './types';

const RESOLVE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.astro'];
const RESOLVE_INDEX_FILES = ['index.ts', 'index.tsx', 'index.mts', 'index.js', 'index.jsx'];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function readWorkspacePathAliases(wsAbsDir: string): LocalPathAlias[] {
  const tsconfigPath = join(wsAbsDir, 'tsconfig.json');
  if (!existsSync(tsconfigPath)) return [];
  try {
    const parsed = JSON.parse(readFileSync(tsconfigPath, 'utf8')) as {
      compilerOptions?: {baseUrl?: string; paths?: Record<string, string[]>};
    };
    const paths = parsed.compilerOptions?.paths;
    if (!paths || typeof paths !== 'object') return [];
    const baseDir = parsed.compilerOptions?.baseUrl ? resolve(wsAbsDir, parsed.compilerOptions.baseUrl) : wsAbsDir;
    const aliases: LocalPathAlias[] = [];
    for (const [pattern, replacements] of Object.entries(paths)) {
      if (!Array.isArray(replacements) || replacements.length === 0) continue;
      const star = pattern.indexOf('*');
      aliases.push({
        prefix: star < 0 ? pattern : pattern.slice(0, star),
        suffix: star < 0 ? '' : pattern.slice(star + 1),
        targets: replacements.map(target => resolve(baseDir, target)),
      });
    }
    return aliases;
  } catch {
    return [];
  }
}

export function discoverWorkspaces(rootDir: string): WorkspaceInfo[] {
  const workspaces: WorkspaceInfo[] = [];
  for (const group of ['packages', 'apps'] as const) {
    const groupDir = join(rootDir, group);
    if (!existsSync(groupDir)) continue;
    for (const entry of readdirSync(groupDir, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory()) continue;
      const absDir = join(groupDir, entry.name);
      const manifestPath = join(absDir, 'package.json');
      if (!existsSync(manifestPath)) continue;
      const manifest = readJsonFile<PackageManifest>(manifestPath);
      const relDir = `${group}/${entry.name}`;
      workspaces.push({
        relDir,
        absDir,
        manifestPath,
        manifest,
        name: typeof manifest.name === 'string' && manifest.name.trim() ? manifest.name.trim() : relDir,
        pathAliases: readWorkspacePathAliases(absDir),
      });
    }
  }
  return workspaces;
}

export function walkSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name))) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const absPath = join(dir, entry.name);
    if (entry.isDirectory()) walkSourceFiles(absPath, out);
    else if (entry.isFile() && SOURCE_EXTENSIONS.has(extname(entry.name).toLowerCase())) out.push(absPath);
  }
  return out;
}

function resolveCandidateFile(basePath: string): string | null {
  const candidates: string[] = [basePath];
  const ext = extname(basePath).toLowerCase();
  if (JS_EXTENSIONS.has(ext)) {
    const stem = basePath.slice(0, -ext.length);
    candidates.push(`${stem}.ts`, `${stem}.tsx`, `${stem}.mts`, `${stem}.cts`);
  }
  for (const extension of RESOLVE_EXTENSIONS) candidates.push(`${basePath}${extension}`);
  for (const indexFile of RESOLVE_INDEX_FILES) candidates.push(join(basePath, indexFile));
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

function resolveAliasedLocalFile(specifier: string, ws: WorkspaceInfo): string | null {
  for (const alias of ws.pathAliases) {
    if (!specifier.startsWith(alias.prefix) || !specifier.endsWith(alias.suffix)) continue;
    const captured = specifier.slice(alias.prefix.length, specifier.length - alias.suffix.length);
    for (const targetTemplate of alias.targets) {
      const targetPath = targetTemplate.includes('*') ? targetTemplate.replace('*', captured) : targetTemplate;
      if (!isWithinDir(ws.absDir, targetPath)) continue;
      const resolved = resolveCandidateFile(targetPath);
      if (resolved) return resolved;
    }
  }
  return null;
}

function isRelativeSpecifier(specifier: string): boolean {
  return specifier === '.' || specifier === '..' || specifier.startsWith('./') || specifier.startsWith('../');
}

function extractCosmewPackageName(specifier: string): string | null {
  if (!specifier.startsWith('@cosmew/')) return null;
  const parts = specifier.split('/');
  return parts.length >= 2 && parts[1] ? `@cosmew/${parts[1]}` : null;
}

/** Validate a file's specifiers against DAG, deep-import, and `tests/` rules and return local graph neighbors. */
export function evaluateFileSpecifiers(params: {
  absRoot: string;
  testsDir: string;
  ws: WorkspaceInfo;
  workspaces: readonly WorkspaceInfo[];
  file: string;
  relFile: string;
  specifiers: readonly ModuleSpecifierOccurrence[];
  allowedCosmewList: readonly string[] | undefined;
  allowedCosmew: ReadonlySet<string>;
  violations: ArchitectureViolation[];
}): string[] {
  const {absRoot, testsDir, ws, workspaces, file, relFile, specifiers, allowedCosmewList, allowedCosmew, violations} =
    params;
  const localNeighbors = new Set<string>();
  const add = (rule: ArchitectureViolation['rule'], message: string, line: number) =>
    violations.push({rule, workspace: ws.name, file: relFile, line, message});

  for (const {specifier, line} of specifiers) {
    if (DEEP_COSMEW_SRC_RE.test(specifier)) {
      add('deep-import', `Forbidden deep import "${specifier}" targeting another package's src/ internals.`, line);
    }
    const cosmewPkg = extractCosmewPackageName(specifier);
    if (cosmewPkg) {
      if (allowedCosmewList && !allowedCosmew.has(cosmewPkg)) {
        add(
          'package-dag',
          `Disallowed import "${specifier}" (${cosmewPkg}) in ${ws.name} (allowed: ${allowedCosmewList.join(', ') || 'none'}).`,
          line,
        );
      }
      continue;
    }
    if (isRelativeSpecifier(specifier)) {
      const target = resolve(dirname(file), specifier);
      if (isWithinDir(testsDir, target)) {
        add('tests-boundary', `Forbidden relative import "${specifier}" crossing from ${ws.relDir} into tests/.`, line);
        continue;
      }
      if (!isWithinDir(ws.absDir, target)) {
        const targetRel = toPosixPath(relative(absRoot, target));
        const targetWs = workspaces.find(other => isWithinDir(other.absDir, target));
        const msg = targetWs
          ? `Forbidden cross-package relative import "${specifier}" (${targetRel}) from ${ws.name} into ${targetWs.name}.`
          : `Forbidden relative import "${specifier}" (${targetRel}) escaping workspace ${ws.relDir}.`;
        add('deep-import', msg, line);
        continue;
      }
      const resolved = resolveCandidateFile(target);
      if (resolved && isWithinDir(ws.absDir, resolved)) localNeighbors.add(resolved);
      continue;
    }
    const aliased = resolveAliasedLocalFile(specifier, ws);
    if (aliased) localNeighbors.add(aliased);
  }
  return [...localNeighbors].sort();
}

/** Find deterministic canonical simple cycles in a directed graph via Tarjan SCC + per-vertex shortest-cycle BFS. */
export function findCycles(adjacency: ReadonlyMap<string, readonly string[]>): string[][] {
  let nextIndex = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const sccs: string[][] = [];

  const strongConnect = (v: string): void => {
    indices.set(v, nextIndex);
    lowlink.set(v, nextIndex++);
    stack.push(v);
    onStack.add(v);
    for (const w of [...(adjacency.get(v) ?? [])].sort()) {
      if (!adjacency.has(w)) continue;
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v)!, indices.get(w)!));
      }
    }
    if (lowlink.get(v) === indices.get(v)) {
      const component: string[] = [];
      for (let w = ''; w !== v;) {
        w = stack.pop()!;
        onStack.delete(w);
        component.push(w);
      }
      if (component.length > 1 || (adjacency.get(v) ?? []).includes(v)) sccs.push(component.sort());
    }
  };

  for (const node of [...adjacency.keys()].sort()) {
    if (!indices.has(node)) strongConnect(node);
  }

  const canonicalKey = (cycle: string[]): {key: string; cycle: string[]} => {
    let minIndex = 0;
    for (let i = 1; i < cycle.length; i++) if (cycle[i]! < cycle[minIndex]!) minIndex = i;
    const rotated = [...cycle.slice(minIndex), ...cycle.slice(0, minIndex)];
    return {key: rotated.join('\0'), cycle: [...rotated, rotated[0]!]};
  };

  const seen = new Map<string, string[]>();
  for (const component of sccs) {
    const memberSet = new Set(component);
    for (const start of component) {
      const direct = [...new Set(adjacency.get(start) ?? [])].filter(n => memberSet.has(n)).sort();
      if (direct.includes(start)) {
        const entry = canonicalKey([start]);
        seen.set(entry.key, entry.cycle);
        if (component.length === 1) continue;
      }
      const parent = new Map<string, string>();
      const queue = direct.filter(n => n !== start);
      for (const next of queue) parent.set(next, start);

      let found: string[] | null = null;
      while (queue.length > 0 && !found) {
        const current = queue.shift()!;
        for (const next of [...new Set(adjacency.get(current) ?? [])].filter(n => memberSet.has(n)).sort()) {
          if (next === start) {
            const path: string[] = [current];
            for (let cursor = current; cursor !== start; cursor = parent.get(cursor)!) path.push(parent.get(cursor)!);
            found = path.reverse();
            break;
          }
          if (!parent.has(next)) {
            parent.set(next, current);
            queue.push(next);
          }
        }
      }
      if (found) {
        const entry = canonicalKey(found);
        seen.set(entry.key, entry.cycle);
      }
    }
  }
  return [...seen.values()].sort((a, b) => a.join(' -> ').localeCompare(b.join(' -> ')));
}

/** Check whether an external npm package name is explicitly documented in `docs/delivery/dependency-catalog.md`. */
export function isDependencyDocumentedInCatalog(catalogMarkdown: string, packageName: string): boolean {
  const escaped = escapeRegExp(packageName);
  return new RegExp(`(?:\`|\\[|\\|\\s*)${escaped}(?:@[^\`\\s|)]+)?(?:\`|\\]|\\s*\\|)`).test(catalogMarkdown);
}

export function checkDependencyCatalog(
  absRoot: string,
  workspaces: readonly WorkspaceInfo[],
  violations: ArchitectureViolation[],
): void {
  const catalogPath = join(absRoot, 'docs', 'delivery', 'dependency-catalog.md');
  if (!existsSync(catalogPath)) {
    violations.push({
      rule: 'dependency-catalog',
      file: 'docs/delivery/dependency-catalog.md',
      message: 'Missing docs/delivery/dependency-catalog.md.',
    });
    return;
  }
  const catalogMarkdown = readFileSync(catalogPath, 'utf8');
  for (const ws of workspaces) {
    for (const depName of Object.keys(ws.manifest.dependencies ?? {}).sort()) {
      if (depName.startsWith('@cosmew/') || isDependencyDocumentedInCatalog(catalogMarkdown, depName)) continue;
      violations.push({
        rule: 'dependency-catalog',
        workspace: ws.name,
        file: `${ws.relDir}/package.json`,
        message: `External dependency "${depName}" in ${ws.name} is missing from docs/delivery/dependency-catalog.md.`,
      });
    }
  }
}
