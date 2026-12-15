import {existsSync, readFileSync} from 'node:fs';
import {basename, extname, join} from 'node:path';
import {
  ALLOWLIST_CATEGORIES,
  toPosixPath,
  type AllowlistCategory,
  type ArchitectureRule,
  type ArchitectureViolation,
  type ArchitectureWarning,
  type AstModuleAnalysis,
  type FileSizeAllowlist,
  type FileSizeAllowlistEntry,
  type LegacyBarrelEntry,
  type WorkspaceInfo,
} from './types';

export const ALLOWLIST_REL_PATH = 'docs/architecture/file-size-allowlist.json';
export const DEFAULT_SOFT_LIMIT = 350;
export const DEFAULT_HARD_LIMIT = 450;
const ROOT_INDEX_LOGIC_WARN_LINES = 100;
const PROD_TS_EXTENSIONS = new Set(['.ts', '.tsx']);
const TEST_FILE_RE = /\.test\.[^/]+$/i;

export interface LoadedAllowlist {
  config: FileSizeAllowlist;
  entryByPath: Map<string, FileSizeAllowlistEntry>;
  legacyBarrelByPath: Map<string, LegacyBarrelEntry>;
}

export interface ScannedProdFileRecord {
  lineCount: number;
  isSubfolderIndex: boolean;
  isPureBarrel: boolean;
}

export function countLines(content: string): number {
  if (content.length === 0) return 0;
  const trimmed = content.endsWith('\r\n')
    ? content.slice(0, -2)
    : content.endsWith('\n')
      ? content.slice(0, -1)
      : content;
  return trimmed.length === 0 ? 1 : trimmed.split(/\r?\n/).length;
}

export function isProdSourceForSizeAndBarrel(relFile: string, wsRelDir: string): boolean {
  if (!relFile.startsWith(`${wsRelDir}/src/`) || relFile.startsWith('apps/tui/src/testing/')) return false;
  const lower = relFile.toLowerCase();
  return !lower.endsWith('.d.ts') && PROD_TS_EXTENSIONS.has(extname(lower)) && !TEST_FILE_RE.test(basename(relFile));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseBoundedLimit(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
  name: string,
  fail: (msg: string) => void,
): number {
  if (value === undefined) return fallback;
  if (typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max) return value;
  fail(`Invalid ${name} (${String(value)}); must be an integer in ${min}..${max}.`);
  return fallback;
}

function extractPathAndReason(
  item: unknown,
  seen: ReadonlyMap<string, unknown>,
  label: string,
  fail: (msg: string) => void,
): {rec: Record<string, unknown>; relPath: string; reason: string} | null {
  if (!isPlainObject(item)) {
    fail(`Invalid ${label} entry in ${ALLOWLIST_REL_PATH}: expected object.`);
    return null;
  }
  const relPath = typeof item.path === 'string' ? toPosixPath(item.path.trim()).replace(/^\.\//, '') : '';
  if (!relPath) {
    fail(`${label} entry is missing a non-empty "path".`);
    return null;
  }
  if (seen.has(relPath)) {
    fail(`Duplicate ${label} entry for "${relPath}".`);
    return null;
  }
  if (typeof item.reason !== 'string' || !item.reason.trim()) {
    fail(`${label} entry "${relPath}" must specify a non-empty "reason".`);
    return null;
  }
  return {rec: item, relPath, reason: item.reason.trim()};
}

function parseSizeEntries(
  rawEntries: unknown,
  hardLimit: number,
  fail: (msg: string) => void,
): {entries: FileSizeAllowlistEntry[]; entryByPath: Map<string, FileSizeAllowlistEntry>} {
  const entries: FileSizeAllowlistEntry[] = [];
  const entryByPath = new Map<string, FileSizeAllowlistEntry>();
  if (rawEntries === undefined) return {entries, entryByPath};
  if (!Array.isArray(rawEntries)) {
    fail(`${ALLOWLIST_REL_PATH} "entries" must be an array.`);
    return {entries, entryByPath};
  }
  for (const item of rawEntries) {
    const base = extractPathAndReason(item, entryByPath, 'allowlist', fail);
    if (!base) continue;
    const {rec, relPath, reason} = base;
    if (typeof rec.category !== 'string' || !ALLOWLIST_CATEGORIES.has(rec.category)) {
      fail(
        `Allowlist entry "${relPath}" has invalid category "${String(rec.category)}" (allowed: ${[...ALLOWLIST_CATEGORIES].join(', ')}).`,
      );
      continue;
    }
    if (typeof rec.maxLines !== 'number' || !Number.isInteger(rec.maxLines) || rec.maxLines <= hardLimit) {
      fail(`Allowlist entry "${relPath}" has invalid maxLines (${String(rec.maxLines)}); must be > ${hardLimit}.`);
      continue;
    }
    let generatedHeader: string | undefined;
    if (rec.generatedHeader !== undefined) {
      if (typeof rec.generatedHeader !== 'string' || !rec.generatedHeader.trim()) {
        fail(`Allowlist entry "${relPath}" has invalid generatedHeader; must be a non-empty string.`);
        continue;
      }
      generatedHeader = rec.generatedHeader;
    }
    const entry: FileSizeAllowlistEntry = {
      path: relPath,
      category: rec.category as AllowlistCategory,
      maxLines: rec.maxLines,
      reason,
      ...(generatedHeader ? {generatedHeader} : {}),
    };
    entries.push(entry);
    entryByPath.set(relPath, entry);
  }
  return {entries, entryByPath};
}

function parseLegacyBarrels(
  rawBarrels: unknown,
  fail: (msg: string) => void,
): {legacyBarrels: LegacyBarrelEntry[]; legacyBarrelByPath: Map<string, LegacyBarrelEntry>} {
  const legacyBarrels: LegacyBarrelEntry[] = [];
  const legacyBarrelByPath = new Map<string, LegacyBarrelEntry>();
  if (rawBarrels === undefined) return {legacyBarrels, legacyBarrelByPath};
  if (!Array.isArray(rawBarrels)) {
    fail(`${ALLOWLIST_REL_PATH} "legacyBarrels" must be an array.`);
    return {legacyBarrels, legacyBarrelByPath};
  }
  for (const item of rawBarrels) {
    const base = extractPathAndReason(item, legacyBarrelByPath, 'legacyBarrels', fail);
    if (!base) continue;
    const entry: LegacyBarrelEntry = {path: base.relPath, reason: base.reason};
    legacyBarrels.push(entry);
    legacyBarrelByPath.set(base.relPath, entry);
  }
  return {legacyBarrels, legacyBarrelByPath};
}

export function loadFileSizeAllowlist(absRoot: string, violations: ArchitectureViolation[]): LoadedAllowlist {
  const empty: LoadedAllowlist = {
    config: {softLimit: DEFAULT_SOFT_LIMIT, hardLimit: DEFAULT_HARD_LIMIT, entries: [], legacyBarrels: []},
    entryByPath: new Map(),
    legacyBarrelByPath: new Map(),
  };
  const allowlistPath = join(absRoot, ALLOWLIST_REL_PATH);
  if (!existsSync(allowlistPath)) return empty;

  const fail = (rule: ArchitectureRule) => (message: string) =>
    violations.push({rule, file: ALLOWLIST_REL_PATH, message});
  const failSize = fail('file-size-budget');

  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(allowlistPath, 'utf8')) as unknown;
  } catch (error) {
    failSize(`Failed to parse ${ALLOWLIST_REL_PATH}: ${error instanceof Error ? error.message : String(error)}`);
    return empty;
  }
  if (!isPlainObject(raw)) {
    failSize(`${ALLOWLIST_REL_PATH} must be a JSON object.`);
    return empty;
  }

  const softLimit = parseBoundedLimit(raw.softLimit, 1, DEFAULT_SOFT_LIMIT, DEFAULT_SOFT_LIMIT, 'softLimit', failSize);
  const hardLimit = parseBoundedLimit(
    raw.hardLimit,
    softLimit,
    DEFAULT_HARD_LIMIT,
    DEFAULT_HARD_LIMIT,
    'hardLimit',
    failSize,
  );
  const {entries, entryByPath} = parseSizeEntries(raw.entries, hardLimit, failSize);
  const {legacyBarrels, legacyBarrelByPath} = parseLegacyBarrels(raw.legacyBarrels, fail('anti-barrel-abuse'));
  return {config: {softLimit, hardLimit, entries, legacyBarrels}, entryByPath, legacyBarrelByPath};
}

export function evaluateProdFileSizeAndBarrel(params: {
  ws: WorkspaceInfo;
  relFile: string;
  content: string;
  analysis: AstModuleAnalysis | null;
  allowlist: LoadedAllowlist;
  scannedProdFiles: Map<string, ScannedProdFileRecord>;
  violations: ArchitectureViolation[];
  warnings: ArchitectureWarning[];
}): void {
  const {ws, relFile, content, analysis, allowlist, scannedProdFiles, violations, warnings} = params;
  const lineCount = countLines(content);
  const base = basename(relFile);
  const isRootWorkspaceIndex = relFile === `${ws.relDir}/src/index.ts` || relFile === `${ws.relDir}/src/index.tsx`;
  const isSubfolderIndex = (base === 'index.ts' || base === 'index.tsx') && !isRootWorkspaceIndex;
  scannedProdFiles.set(relFile, {lineCount, isSubfolderIndex, isPureBarrel: analysis?.isPureBarrel ?? false});

  const addViolation = (rule: ArchitectureRule, message: string, line?: number) =>
    violations.push({rule, workspace: ws.name, file: relFile, ...(line !== undefined ? {line} : {}), message});
  const addWarning = (rule: ArchitectureRule, message: string) =>
    warnings.push({rule, workspace: ws.name, file: relFile, message});

  const {softLimit, hardLimit} = allowlist.config;
  if (lineCount > softLimit && lineCount <= hardLimit) {
    addWarning(
      'file-size-budget',
      `File has ${lineCount} lines (soft target: ${softLimit}, hard ceiling: ${hardLimit}).`,
    );
  } else if (lineCount > hardLimit) {
    const entry = allowlist.entryByPath.get(relFile);
    if (!entry) {
      addViolation(
        'file-size-budget',
        `File has ${lineCount} lines, exceeding hard ceiling of ${hardLimit} lines without an allowlist entry in ${ALLOWLIST_REL_PATH}.`,
      );
    } else {
      if (lineCount > entry.maxLines) {
        addViolation(
          'file-size-budget',
          `File has ${lineCount} lines, exceeding allowlisted maxLines ceiling of ${entry.maxLines} (category: ${entry.category}).`,
        );
      }
      if (entry.generatedHeader && !content.split(/\r?\n/, 10).join('\n').includes(entry.generatedHeader)) {
        addViolation(
          'file-size-budget',
          `Allowlisted file is missing required generatedHeader "${entry.generatedHeader}" within its first 10 lines.`,
        );
      }
    }
  }

  if (!analysis) return;

  for (const line of analysis.exportAllLines) {
    addViolation(
      'anti-barrel-abuse',
      'Forbidden wildcard re-export (`export * from ...`); use explicit named re-exports instead.',
      line,
    );
  }
  if (isSubfolderIndex && analysis.isPureBarrel && !allowlist.legacyBarrelByPath.has(relFile)) {
    addViolation(
      'anti-barrel-abuse',
      'Forbidden subfolder pure-barrel index file; import concrete modules directly instead.',
      1,
    );
  }
  if (
    isRootWorkspaceIndex &&
    relFile !== 'apps/cli/src/index.ts' &&
    analysis.hasBusinessLogic &&
    lineCount > ROOT_INDEX_LOGIC_WARN_LINES
  ) {
    addWarning(
      'anti-barrel-abuse',
      `Workspace root entrypoint contains business logic and ${lineCount} lines (> ${ROOT_INDEX_LOGIC_WARN_LINES}); keep root index.ts as a thin re-export facade.`,
    );
  }
}

export function checkAllowlistStaleness(
  absRoot: string,
  allowlist: LoadedAllowlist,
  scannedProdFiles: ReadonlyMap<string, ScannedProdFileRecord>,
  violations: ArchitectureViolation[],
): void {
  const {hardLimit} = allowlist.config;
  const check = (
    rule: ArchitectureRule,
    file: string,
    extra: (record: ScannedProdFileRecord) => string | null,
  ): void => {
    const label = rule === 'file-size-budget' ? 'allowlist' : 'legacyBarrels';
    const record = scannedProdFiles.get(file);
    const detail = !existsSync(join(absRoot, file))
      ? 'file does not exist.'
      : !record
        ? 'file is outside the production source scope.'
        : extra(record);
    if (detail) violations.push({rule, file, message: `Stale ${label} entry in ${ALLOWLIST_REL_PATH}: ${detail}`});
  };

  for (const entry of allowlist.config.entries) {
    check('file-size-budget', entry.path, rec =>
      rec.lineCount <= hardLimit
        ? `file has ${rec.lineCount} lines (<= hard ceiling ${hardLimit}); remove it from the allowlist.`
        : null,
    );
  }
  for (const barrel of allowlist.config.legacyBarrels) {
    check('anti-barrel-abuse', barrel.path, rec =>
      !rec.isSubfolderIndex || !rec.isPureBarrel
        ? 'file is no longer a subfolder pure-barrel; remove it from legacyBarrels.'
        : null,
    );
  }
}
