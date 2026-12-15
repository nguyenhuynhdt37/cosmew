import {readFileSync} from 'node:fs';
import {isAbsolute, relative} from 'node:path';

export type ArchitectureRule =
  | 'package-dag'
  | 'deep-import'
  | 'tests-boundary'
  | 'circular-dependency'
  | 'version-sync'
  | 'dependency-catalog'
  | 'file-size-budget'
  | 'anti-barrel-abuse';

export const ALL_ARCHITECTURE_RULES: readonly ArchitectureRule[] = [
  'package-dag',
  'deep-import',
  'tests-boundary',
  'circular-dependency',
  'version-sync',
  'dependency-catalog',
  'file-size-budget',
  'anti-barrel-abuse',
];

export interface ArchitectureViolation {
  rule: ArchitectureRule;
  workspace?: string;
  file?: string;
  line?: number;
  message: string;
}

export interface ArchitectureWarning {
  rule: ArchitectureRule;
  workspace?: string;
  file?: string;
  line?: number;
  message: string;
}

export interface ArchitectureReport {
  ok: boolean;
  violations: ArchitectureViolation[];
  warnings: ArchitectureWarning[];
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

export interface AstModuleAnalysis {
  specifiers: ModuleSpecifierOccurrence[];
  exportAllLines: number[];
  isPureBarrel: boolean;
  hasBusinessLogic: boolean;
}

export type AllowlistCategory =
  'generated-data' | 'static-catalog' | 'facade-contract' | 'state-machine' | 'os-ffi-abi' | 'legacy-ratchet';

export const ALLOWLIST_CATEGORIES: ReadonlySet<string> = new Set<AllowlistCategory>([
  'generated-data',
  'static-catalog',
  'facade-contract',
  'state-machine',
  'os-ffi-abi',
  'legacy-ratchet',
]);

export interface FileSizeAllowlistEntry {
  path: string;
  category: AllowlistCategory;
  maxLines: number;
  generatedHeader?: string;
  reason: string;
}

export interface LegacyBarrelEntry {
  path: string;
  reason: string;
}

export interface FileSizeAllowlist {
  softLimit: number;
  hardLimit: number;
  entries: FileSizeAllowlistEntry[];
  legacyBarrels: LegacyBarrelEntry[];
}

export interface PackageManifest {
  name?: string;
  version?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

export interface LocalPathAlias {
  prefix: string;
  suffix: string;
  targets: string[];
}

export interface WorkspaceInfo {
  relDir: string;
  absDir: string;
  manifestPath: string;
  manifest: PackageManifest;
  name: string;
  pathAliases: LocalPathAlias[];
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

export const IGNORED_DIRS: ReadonlySet<string> = new Set([
  'node_modules',
  'dist',
  '.astro',
  '.git',
  '.cache',
  'coverage',
]);
export const SOURCE_EXTENSIONS: ReadonlySet<string> = new Set([
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.astro',
]);
export const JS_EXTENSIONS: ReadonlySet<string> = new Set(['.js', '.jsx', '.mjs', '.cjs']);
export const TS_MODULE_EXTENSIONS: ReadonlySet<string> = new Set(['.ts', '.tsx', '.mts', '.cts']);
export const DEEP_COSMEW_SRC_RE = /^@cosmew\/[^/]+\/src(?:\/|$)/;

export function toPosixPath(filePath: string): string {
  return filePath.replace(/\\/g, '/');
}

export function isWithinDir(parentDir: string, targetPath: string): boolean {
  const rel = relative(parentDir, targetPath);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

export function readJsonFile<T>(filePath: string): T {
  return JSON.parse(readFileSync(filePath, 'utf8')) as T;
}
