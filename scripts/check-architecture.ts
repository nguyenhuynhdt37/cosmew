import {existsSync, readdirSync, readFileSync, statSync} from 'node:fs';
import {dirname, extname, isAbsolute, join, relative, resolve} from 'node:path';
import {parseArgs} from 'node:util';
import * as babelPlugin from 'prettier/plugins/babel';

export type ArchitectureRule =
  'package-dag' | 'deep-import' | 'tests-boundary' | 'circular-dependency' | 'version-sync' | 'dependency-catalog';

export interface ArchitectureViolation {
  rule: ArchitectureRule;
  workspace?: string;
  file?: string;
  line?: number;
  message: string;
}

export interface ArchitectureReport {
  ok: boolean;
  violations: ArchitectureViolation[];
  summary: {
    workspacesScanned: number;
    filesScanned: number;
    violationsByRule: Record<ArchitectureRule, number>;
  };
}

export interface ModuleSpecifierOccurrence {
  specifier: string;
  line: number;
}

/**
 * Permitted `@cosmew/*` dependency DAG from `docs/architecture/dependency-rules.md`.
 * Every workspace under `packages/*` and `apps/*` must be registered here.
 */
export const ALLOWED_COSMEW_DAG: Readonly<Record<string, readonly string[]>> = {
  '@cosmew/contracts': [],
  '@cosmew/core': ['@cosmew/contracts'],
  '@cosmew/models': ['@cosmew/contracts'],
  '@cosmew/workspace': ['@cosmew/contracts'],
  '@cosmew/security': ['@cosmew/contracts'],
  '@cosmew/persistence': ['@cosmew/contracts'],
  '@cosmew/agents': ['@cosmew/contracts'],
  '@cosmew/sdk': ['@cosmew/contracts'],
  '@cosmew/code-intel': ['@cosmew/contracts', '@cosmew/workspace'],
  '@cosmew/tools': ['@cosmew/contracts', '@cosmew/workspace', '@cosmew/security', '@cosmew/code-intel'],
  '@cosmew/mcp': ['@cosmew/contracts', '@cosmew/security'],
  '@cosmew/tui': ['@cosmew/contracts', '@cosmew/sdk'],
  '@cosmew/web': [],
  '@cosmew/cli': [
    '@cosmew/agents',
    '@cosmew/code-intel',
    '@cosmew/contracts',
    '@cosmew/core',
    '@cosmew/mcp',
    '@cosmew/models',
    '@cosmew/persistence',
    '@cosmew/sdk',
    '@cosmew/security',
    '@cosmew/tools',
    '@cosmew/tui',
    '@cosmew/workspace',
  ],
};

/** `@cosmew/contracts` must stay dependency-light and only depend on `zod`. */
export const CONTRACTS_ALLOWED_EXTERNAL_DEPS: ReadonlySet<string> = new Set(['zod']);

const REPO_ROOT = resolve(dirname(import.meta.path), '..');
const IGNORED_DIRS = new Set(['node_modules', 'dist', '.astro', '.git', '.cache', 'coverage']);
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.astro']);
const JS_EXTENSIONS = new Set(['.js', '.jsx', '.mjs', '.cjs']);
const RESOLVE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.astro'];
const RESOLVE_INDEX_FILES = ['index.ts', 'index.tsx', 'index.mts', 'index.js', 'index.jsx'];
const DEEP_COSMEW_SRC_RE = /^@cosmew\/[^/]+\/src(?:\/|$)/;

interface PackageManifest {
  name?: string;
  version?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

interface WorkspaceInfo {
  relDir: string;
  absDir: string;
  manifestPath: string;
  manifest: PackageManifest;
  name: string;
  pathAliases: LocalPathAlias[];
}

interface LocalPathAlias {
  prefix: string;
  suffix: string;
  targets: string[];
}

interface AstNodeLike {
  type?: string;
  loc?: {start?: {line?: number}};
  source?: AstNodeLike;
  expression?: AstNodeLike;
  callee?: AstNodeLike;
  arguments?: AstNodeLike[];
  argument?: AstNodeLike;
  parameter?: AstNodeLike;
  literal?: AstNodeLike;
  name?: string;
  value?: unknown;
  [key: string]: unknown;
}

type BabelParseOptions = Parameters<typeof babelPlugin.parsers.babel.parse>[1];

function toPosixPath(filePath: string): string {
  return filePath.replace(/\\/g, '/');
}

function isWithinDir(parentDir: string, targetPath: string): boolean {
  const rel = relative(parentDir, targetPath);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractStringLiteral(node: AstNodeLike | undefined): string | undefined {
  if (!node || typeof node !== 'object') return undefined;
  if ((node.type === 'StringLiteral' || node.type === 'Literal') && typeof node.value === 'string') {
    return node.value;
  }
  if (node.type === 'TSLiteralType') {
    return extractStringLiteral(node.literal);
  }
  return undefined;
}

function extractAstroFrontmatter(content: string): {code: string; lineOffset: number} | null {
  const match = /^(?:\uFEFF)?---[ \t]*\r?\n([\s\S]*?)\r?\n---(?=[ \t]*(?:\r?\n|$))/.exec(content);
  if (!match) return null;
  return {code: match[1]!, lineOffset: 1};
}

/**
 * Parse a TS/TSX/JS/JSX/Astro file into an AST (via Prettier's Babel/TS parser) and extract
 * all static, type-only, re-export, `import()`, `require()`, and `import('...').T` specifiers.
 * Comments and ordinary string/template literals are ignored by construction.
 */
export function extractModuleSpecifiers(content: string, filepath: string): ModuleSpecifierOccurrence[] {
  const ext = extname(filepath).toLowerCase();
  let source = content;
  let parsePath = filepath;
  let lineOffset = 0;

  if (ext === '.astro') {
    const frontmatter = extractAstroFrontmatter(content);
    if (!frontmatter) return [];
    source = frontmatter.code;
    parsePath = `${filepath}.ts`;
    lineOffset = frontmatter.lineOffset;
  }

  const parser = JS_EXTENSIONS.has(ext) ? babelPlugin.parsers.babel : babelPlugin.parsers['babel-ts'];
  const ast = parser.parse(source, {filepath: parsePath} as BabelParseOptions) as AstNodeLike;

  const occurrences: ModuleSpecifierOccurrence[] = [];
  const record = (specifier: string | undefined, node: AstNodeLike) => {
    if (!specifier) return;
    const line = (node.loc?.start?.line ?? 1) + lineOffset;
    occurrences.push({specifier, line});
  };

  const visit = (value: unknown): void => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }

    const node = value as AstNodeLike;
    switch (node.type) {
      case 'ImportDeclaration':
      case 'ExportNamedDeclaration':
      case 'ExportAllDeclaration':
      case 'ImportExpression':
        record(extractStringLiteral(node.source), node);
        break;
      case 'TSExternalModuleReference':
        record(extractStringLiteral(node.expression), node);
        break;
      case 'CallExpression': {
        const isDynamicImport = node.callee?.type === 'Import';
        const isRequire = node.callee?.type === 'Identifier' && node.callee.name === 'require';
        if (isDynamicImport || isRequire) {
          record(extractStringLiteral(node.arguments?.[0]), node);
        }
        break;
      }
      case 'TSImportType': {
        const spec =
          extractStringLiteral(node.source) ??
          extractStringLiteral(node.argument) ??
          extractStringLiteral(node.parameter);
        record(spec, node);
        break;
      }
    }

    for (const [key, child] of Object.entries(node)) {
      if (
        key === 'loc' ||
        key === 'start' ||
        key === 'end' ||
        key === 'tokens' ||
        key === 'comments' ||
        key === 'extra'
      ) {
        continue;
      }
      if (child && typeof child === 'object') visit(child);
    }
  };

  visit(ast);
  return occurrences;
}

function readJsonFile<T>(filePath: string): T {
  return JSON.parse(readFileSync(filePath, 'utf8')) as T;
}

function readWorkspacePathAliases(wsAbsDir: string): LocalPathAlias[] {
  const tsconfigPath = join(wsAbsDir, 'tsconfig.json');
  if (!existsSync(tsconfigPath)) return [];
  try {
    const raw = readFileSync(tsconfigPath, 'utf8');
    const parsed = JSON.parse(raw) as {
      compilerOptions?: {baseUrl?: string; paths?: Record<string, string[]>};
    };
    const paths = parsed.compilerOptions?.paths;
    if (!paths || typeof paths !== 'object') return [];
    const baseDir = parsed.compilerOptions?.baseUrl ? resolve(wsAbsDir, parsed.compilerOptions.baseUrl) : wsAbsDir;
    const aliases: LocalPathAlias[] = [];
    for (const [pattern, replacements] of Object.entries(paths)) {
      if (!Array.isArray(replacements) || replacements.length === 0) continue;
      const star = pattern.indexOf('*');
      if (star < 0) {
        aliases.push({
          prefix: pattern,
          suffix: '',
          targets: replacements.map(target => resolve(baseDir, target)),
        });
      } else {
        aliases.push({
          prefix: pattern.slice(0, star),
          suffix: pattern.slice(star + 1),
          targets: replacements.map(target => resolve(baseDir, target)),
        });
      }
    }
    return aliases;
  } catch {
    return [];
  }
}

function discoverWorkspaces(rootDir: string): WorkspaceInfo[] {
  const workspaces: WorkspaceInfo[] = [];
  for (const group of ['packages', 'apps'] as const) {
    const groupDir = join(rootDir, group);
    if (!existsSync(groupDir)) continue;
    const entries = readdirSync(groupDir, {withFileTypes: true})
      .filter(entry => entry.isDirectory())
      .map(entry => entry.name)
      .sort();
    for (const dirName of entries) {
      const absDir = join(groupDir, dirName);
      const manifestPath = join(absDir, 'package.json');
      if (!existsSync(manifestPath)) continue;
      const manifest = readJsonFile<PackageManifest>(manifestPath);
      const relDir = `${group}/${dirName}`;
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

function walkSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name))) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const absPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkSourceFiles(absPath, out);
    } else if (entry.isFile() && SOURCE_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
      out.push(absPath);
    }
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
  for (const extension of RESOLVE_EXTENSIONS) {
    candidates.push(`${basePath}${extension}`);
  }
  for (const indexFile of RESOLVE_INDEX_FILES) {
    candidates.push(join(basePath, indexFile));
  }
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return candidate;
    }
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
  if (parts.length < 2 || !parts[1]) return null;
  return `@cosmew/${parts[1]}`;
}

/**
 * Find deterministic canonical simple cycles in a directed graph.
 * Uses Tarjan's strongly connected components followed by shortest-cycle BFS per SCC vertex
 * so dense SCCs remain bounded in $O(|V|(|V|+|E|))$ time while reporting every cyclic component.
 */
export function findCycles(adjacency: ReadonlyMap<string, readonly string[]>): string[][] {
  const nodes = [...adjacency.keys()].sort();
  let nextIndex = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const sccs: string[][] = [];

  const strongConnect = (v: string): void => {
    indices.set(v, nextIndex);
    lowlink.set(v, nextIndex);
    nextIndex++;
    stack.push(v);
    onStack.add(v);

    const neighbors = [...(adjacency.get(v) ?? [])].sort();
    for (const w of neighbors) {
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
      while (true) {
        const w = stack.pop()!;
        onStack.delete(w);
        component.push(w);
        if (w === v) break;
      }
      if (component.length > 1 || (adjacency.get(v) ?? []).includes(v)) {
        sccs.push(component.sort());
      }
    }
  };

  for (const node of nodes) {
    if (!indices.has(node)) strongConnect(node);
  }

  const canonicalKey = (cycleWithoutClosing: string[]): {key: string; cycle: string[]} => {
    let minIndex = 0;
    for (let i = 1; i < cycleWithoutClosing.length; i++) {
      if (cycleWithoutClosing[i]! < cycleWithoutClosing[minIndex]!) minIndex = i;
    }
    const rotated = [...cycleWithoutClosing.slice(minIndex), ...cycleWithoutClosing.slice(0, minIndex)];
    return {key: rotated.join('\0'), cycle: [...rotated, rotated[0]!]};
  };

  const seen = new Map<string, string[]>();

  for (const component of sccs) {
    const memberSet = new Set(component);
    for (const start of component) {
      const directNeighbors = [...new Set(adjacency.get(start) ?? [])].filter(n => memberSet.has(n)).sort();
      if (directNeighbors.includes(start)) {
        const {key, cycle} = canonicalKey([start]);
        seen.set(key, cycle);
        if (component.length === 1) continue;
      }

      const parent = new Map<string, string>();
      const queue: string[] = [];
      for (const next of directNeighbors) {
        if (next === start) continue;
        parent.set(next, start);
        queue.push(next);
      }

      let found: string[] | null = null;
      while (queue.length > 0 && !found) {
        const current = queue.shift()!;
        const neighbors = [...new Set(adjacency.get(current) ?? [])].filter(n => memberSet.has(n)).sort();
        for (const next of neighbors) {
          if (next === start) {
            const path: string[] = [current];
            let cursor = current;
            while (cursor !== start) {
              const prev = parent.get(cursor)!;
              path.push(prev);
              cursor = prev;
            }
            path.reverse();
            found = path;
            break;
          }
          if (!parent.has(next)) {
            parent.set(next, current);
            queue.push(next);
          }
        }
      }

      if (found) {
        const {key, cycle} = canonicalKey(found);
        seen.set(key, cycle);
      }
    }
  }

  return [...seen.values()].sort((a, b) => a.join(' -> ').localeCompare(b.join(' -> ')));
}

/**
 * Check whether an external npm package name is explicitly documented in `docs/delivery/dependency-catalog.md`.
 * Requires explicit Markdown delimiters (backticks, table cells, or link labels) so short names like `ai`
 * never false-match inside prose words.
 */
export function isDependencyDocumentedInCatalog(catalogMarkdown: string, packageName: string): boolean {
  const escaped = escapeRegExp(packageName);
  const pattern = new RegExp(`(?:\`|\\[|\\|\\s*)${escaped}(?:@[^\`\\s|)]+)?(?:\`|\\]|\\s*\\|)`);
  return pattern.test(catalogMarkdown);
}

/**
 * Run all 5 Cosmew architecture guardrails against `rootDir`:
 * 1. Workspace package DAG (`docs/architecture/dependency-rules.md`)
 * 2. Zero cross-package `src/` deep-imports & `tests/` boundary isolation
 * 3. Zero circular dependencies inside each package/app
 * 4. Version sync between `apps/cli/package.json` and `apps/tui/package.json`
 * 5. External dependency catalog sync (`docs/delivery/dependency-catalog.md`)
 */
export function checkArchitecture(rootDir: string): ArchitectureReport {
  const absRoot = resolve(rootDir);
  const testsDir = join(absRoot, 'tests');
  const violations: ArchitectureViolation[] = [];
  const workspaces = discoverWorkspaces(absRoot);
  const workspaceByAbsDir = new Map(workspaces.map(ws => [ws.absDir, ws]));
  let filesScanned = 0;

  // 1, 2, 3: Package DAG, deep-import & tests/ boundary, internal circular dependencies
  for (const ws of workspaces) {
    const allowedCosmewList = ALLOWED_COSMEW_DAG[ws.name];
    if (!allowedCosmewList) {
      violations.push({
        rule: 'package-dag',
        workspace: ws.name,
        file: `${ws.relDir}/package.json`,
        message: `Workspace "${ws.name}" (${ws.relDir}) is not registered in ALLOWED_COSMEW_DAG.`,
      });
    }
    const allowedCosmew = new Set(allowedCosmewList ?? []);

    // 1a. Validate manifest dependencies
    const depSections = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const;
    for (const section of depSections) {
      const record = ws.manifest[section];
      if (!record) continue;
      for (const depName of Object.keys(record).sort()) {
        if (depName.startsWith('@cosmew/')) {
          if (allowedCosmewList && !allowedCosmew.has(depName)) {
            violations.push({
              rule: 'package-dag',
              workspace: ws.name,
              file: `${ws.relDir}/package.json`,
              message: `Disallowed workspace dependency "${depName}" in ${section} of ${ws.name} (allowed: ${allowedCosmewList.join(', ') || 'none'}).`,
            });
          }
        } else if (ws.name === '@cosmew/contracts' && section === 'dependencies') {
          if (!CONTRACTS_ALLOWED_EXTERNAL_DEPS.has(depName)) {
            violations.push({
              rule: 'package-dag',
              workspace: ws.name,
              file: `${ws.relDir}/package.json`,
              message: `@cosmew/contracts only permits external dependency "zod", found "${depName}".`,
            });
          }
        }
      }
    }

    // 1b, 2, 3: Scan AST imports inside all source & test files in this workspace
    const files = walkSourceFiles(ws.absDir);
    filesScanned += files.length;
    const adjacency = new Map<string, string[]>();

    for (const file of files) {
      const relFile = toPosixPath(relative(absRoot, file));
      const content = readFileSync(file, 'utf8');
      let specifiers: ModuleSpecifierOccurrence[];
      try {
        specifiers = extractModuleSpecifiers(content, file);
      } catch (error) {
        violations.push({
          rule: 'circular-dependency',
          workspace: ws.name,
          file: relFile,
          message: `Failed to parse AST for import analysis: ${error instanceof Error ? error.message : String(error)}`,
        });
        adjacency.set(file, []);
        continue;
      }

      const localNeighbors = new Set<string>();
      for (const {specifier, line} of specifiers) {
        // Deep-import of `@cosmew/<pkg>/src/...`
        if (DEEP_COSMEW_SRC_RE.test(specifier)) {
          violations.push({
            rule: 'deep-import',
            workspace: ws.name,
            file: relFile,
            line,
            message: `Forbidden deep import "${specifier}" targeting another package's src/ internals.`,
          });
        }

        // DAG check for `@cosmew/*` imports
        const cosmewPkg = extractCosmewPackageName(specifier);
        if (cosmewPkg) {
          if (allowedCosmewList && !allowedCosmew.has(cosmewPkg)) {
            violations.push({
              rule: 'package-dag',
              workspace: ws.name,
              file: relFile,
              line,
              message: `Disallowed import "${specifier}" (${cosmewPkg}) in ${ws.name} (allowed: ${allowedCosmewList.join(', ') || 'none'}).`,
            });
          }
          continue;
        }

        // Relative imports: tests/ boundary, cross-package deep-imports, or intra-workspace graph edge
        if (isRelativeSpecifier(specifier)) {
          const target = resolve(dirname(file), specifier);
          if (isWithinDir(testsDir, target)) {
            violations.push({
              rule: 'tests-boundary',
              workspace: ws.name,
              file: relFile,
              line,
              message: `Forbidden relative import "${specifier}" crossing from ${ws.relDir} into tests/.`,
            });
            continue;
          }

          if (!isWithinDir(ws.absDir, target)) {
            const targetRel = toPosixPath(relative(absRoot, target));
            const targetWorkspace = [...workspaceByAbsDir.values()].find(other => isWithinDir(other.absDir, target));
            violations.push({
              rule: 'deep-import',
              workspace: ws.name,
              file: relFile,
              line,
              message: targetWorkspace
                ? `Forbidden cross-package relative import "${specifier}" (${targetRel}) from ${ws.name} into ${targetWorkspace.name}.`
                : `Forbidden relative import "${specifier}" (${targetRel}) escaping workspace ${ws.relDir}.`,
            });
            continue;
          }

          const resolved = resolveCandidateFile(target);
          if (resolved && isWithinDir(ws.absDir, resolved)) {
            localNeighbors.add(resolved);
          }
          continue;
        }

        // Workspace-local tsconfig path aliases (e.g. `@/*` in `apps/web`)
        const aliased = resolveAliasedLocalFile(specifier, ws);
        if (aliased) {
          localNeighbors.add(aliased);
        }
      }

      adjacency.set(file, [...localNeighbors].sort());
    }

    const cycles = findCycles(adjacency);
    for (const cycle of cycles) {
      const formatted = cycle.map(absPath => toPosixPath(relative(absRoot, absPath))).join(' -> ');
      violations.push({
        rule: 'circular-dependency',
        workspace: ws.name,
        file: toPosixPath(relative(absRoot, cycle[0]!)),
        message: `Circular dependency detected in ${ws.name}: ${formatted}`,
      });
    }
  }

  // 4. Version sync between apps/cli and apps/tui
  const cliManifestPath = join(absRoot, 'apps', 'cli', 'package.json');
  const tuiManifestPath = join(absRoot, 'apps', 'tui', 'package.json');
  if (!existsSync(cliManifestPath) || !existsSync(tuiManifestPath)) {
    violations.push({
      rule: 'version-sync',
      message: `Missing manifest required for version sync: ${!existsSync(cliManifestPath) ? 'apps/cli/package.json' : 'apps/tui/package.json'}.`,
    });
  } else {
    const cliVersion = readJsonFile<PackageManifest>(cliManifestPath).version;
    const tuiVersion = readJsonFile<PackageManifest>(tuiManifestPath).version;
    if (typeof cliVersion !== 'string' || !cliVersion.trim() || typeof tuiVersion !== 'string' || !tuiVersion.trim()) {
      violations.push({
        rule: 'version-sync',
        file: 'apps/cli/package.json',
        message: `Invalid version in apps/cli/package.json (${String(cliVersion)}) or apps/tui/package.json (${String(tuiVersion)}).`,
      });
    } else if (cliVersion !== tuiVersion) {
      violations.push({
        rule: 'version-sync',
        file: 'apps/cli/package.json',
        message: `Version mismatch: apps/cli/package.json (${cliVersion}) !== apps/tui/package.json (${tuiVersion}).`,
      });
    }
  }

  // 5. Dependency catalog sync
  const catalogPath = join(absRoot, 'docs', 'delivery', 'dependency-catalog.md');
  if (!existsSync(catalogPath)) {
    violations.push({
      rule: 'dependency-catalog',
      file: 'docs/delivery/dependency-catalog.md',
      message: 'Missing docs/delivery/dependency-catalog.md.',
    });
  } else {
    const catalogMarkdown = readFileSync(catalogPath, 'utf8');
    for (const ws of workspaces) {
      const deps = ws.manifest.dependencies;
      if (!deps) continue;
      for (const depName of Object.keys(deps).sort()) {
        if (depName.startsWith('@cosmew/')) continue;
        if (!isDependencyDocumentedInCatalog(catalogMarkdown, depName)) {
          violations.push({
            rule: 'dependency-catalog',
            workspace: ws.name,
            file: `${ws.relDir}/package.json`,
            message: `External dependency "${depName}" in ${ws.name} is missing from docs/delivery/dependency-catalog.md.`,
          });
        }
      }
    }
  }

  const violationsByRule: Record<ArchitectureRule, number> = {
    'package-dag': 0,
    'deep-import': 0,
    'tests-boundary': 0,
    'circular-dependency': 0,
    'version-sync': 0,
    'dependency-catalog': 0,
  };
  for (const violation of violations) {
    violationsByRule[violation.rule]++;
  }

  return {
    ok: violations.length === 0,
    violations,
    summary: {
      workspacesScanned: workspaces.length,
      filesScanned,
      violationsByRule,
    },
  };
}

export function formatArchitectureReport(report: ArchitectureReport): string {
  if (report.ok) {
    return `Architecture guardrails passed (${report.summary.workspacesScanned} workspaces, ${report.summary.filesScanned} files, 0 violations).`;
  }
  const lines = [
    `Architecture guardrails failed with ${report.violations.length} violation(s) across ${report.summary.workspacesScanned} workspaces (${report.summary.filesScanned} files):`,
  ];
  for (const violation of report.violations) {
    const location = violation.file ? (violation.line ? `${violation.file}:${violation.line}` : violation.file) : '';
    const prefix = location ? `[${violation.rule}] ${location}: ` : `[${violation.rule}] `;
    lines.push(`  - ${prefix}${violation.message}`);
  }
  return lines.join('\n');
}

if (import.meta.main) {
  const {values} = parseArgs({
    args: Bun.argv.slice(2),
    strict: true,
    options: {
      root: {type: 'string', default: REPO_ROOT},
      json: {type: 'boolean', default: false},
      help: {type: 'boolean', default: false},
    },
  });

  if (values.help) {
    process.stdout.write('Usage: bun scripts/check-architecture.ts [--root <dir>] [--json]\n');
    process.exit(0);
  }

  const report = checkArchitecture(values.root!);
  if (values.json) {
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } else if (report.ok) {
    process.stdout.write(formatArchitectureReport(report) + '\n');
  } else {
    process.stderr.write(formatArchitectureReport(report) + '\n');
  }
  if (!report.ok) process.exitCode = 1;
}
