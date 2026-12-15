import {existsSync, readFileSync} from 'node:fs';
import {dirname, join, relative, resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {analyzeModuleAst, extractModuleSpecifiers} from './architecture/ast';
import {
  checkDependencyCatalog,
  discoverWorkspaces,
  evaluateFileSpecifiers,
  findCycles,
  isDependencyDocumentedInCatalog,
  walkSourceFiles,
} from './architecture/graph';
import {
  checkAllowlistStaleness,
  evaluateProdFileSizeAndBarrel,
  isProdSourceForSizeAndBarrel,
  loadFileSizeAllowlist,
  type ScannedProdFileRecord,
} from './architecture/rules-size-barrel';
import {
  ALL_ARCHITECTURE_RULES,
  ALLOWED_COSMEW_DAG,
  CONTRACTS_ALLOWED_EXTERNAL_DEPS,
  readJsonFile,
  toPosixPath,
  type ArchitectureReport,
  type ArchitectureRule,
  type ArchitectureViolation,
  type ArchitectureWarning,
  type AstModuleAnalysis,
  type ModuleSpecifierOccurrence,
  type PackageManifest,
  type WorkspaceInfo,
} from './architecture/types';

export {ALLOWED_COSMEW_DAG, CONTRACTS_ALLOWED_EXTERNAL_DEPS};
export type {
  ArchitectureReport,
  ArchitectureRule,
  ArchitectureViolation,
  ArchitectureWarning,
  ModuleSpecifierOccurrence,
};
export {extractModuleSpecifiers, findCycles, isDependencyDocumentedInCatalog};

const REPO_ROOT = resolve(dirname(import.meta.path), '..');
const DEP_SECTIONS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const;

function checkWorkspaceManifest(
  ws: WorkspaceInfo,
  allowedCosmewList: readonly string[] | undefined,
  allowedCosmew: ReadonlySet<string>,
  violations: ArchitectureViolation[],
): void {
  const push = (message: string) =>
    violations.push({rule: 'package-dag', workspace: ws.name, file: `${ws.relDir}/package.json`, message});
  if (!allowedCosmewList) push(`Workspace "${ws.name}" (${ws.relDir}) is not registered in ALLOWED_COSMEW_DAG.`);

  for (const section of DEP_SECTIONS) {
    for (const depName of Object.keys(ws.manifest[section] ?? {}).sort()) {
      if (depName.startsWith('@cosmew/')) {
        if (allowedCosmewList && !allowedCosmew.has(depName)) {
          push(
            `Disallowed workspace dependency "${depName}" in ${section} of ${ws.name} (allowed: ${allowedCosmewList.join(', ') || 'none'}).`,
          );
        }
      } else if (
        ws.name === '@cosmew/contracts' &&
        section === 'dependencies' &&
        !CONTRACTS_ALLOWED_EXTERNAL_DEPS.has(depName)
      ) {
        push(`@cosmew/contracts only permits external dependency "zod", found "${depName}".`);
      }
    }
  }
}

function checkVersionSync(absRoot: string, violations: ArchitectureViolation[]): void {
  const cliPath = join(absRoot, 'apps', 'cli', 'package.json');
  const tuiPath = join(absRoot, 'apps', 'tui', 'package.json');
  if (!existsSync(cliPath) || !existsSync(tuiPath)) {
    const missing = !existsSync(cliPath) ? 'apps/cli/package.json' : 'apps/tui/package.json';
    violations.push({rule: 'version-sync', message: `Missing manifest required for version sync: ${missing}.`});
    return;
  }
  const cliVersion = readJsonFile<PackageManifest>(cliPath).version;
  const tuiVersion = readJsonFile<PackageManifest>(tuiPath).version;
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

/** Run all 7 Cosmew architecture guardrails (DAG, deep-import, cycles, versions, catalog, size budget, anti-barrel). */
export function checkArchitecture(rootDir: string): ArchitectureReport {
  const absRoot = resolve(rootDir);
  const testsDir = join(absRoot, 'tests');
  const violations: ArchitectureViolation[] = [];
  const warnings: ArchitectureWarning[] = [];
  const allowlist = loadFileSizeAllowlist(absRoot, violations);
  const scannedProdFiles = new Map<string, ScannedProdFileRecord>();
  const workspaces = discoverWorkspaces(absRoot);
  let filesScanned = 0;

  for (const ws of workspaces) {
    const allowedCosmewList = ALLOWED_COSMEW_DAG[ws.name];
    const allowedCosmew = new Set(allowedCosmewList ?? []);
    checkWorkspaceManifest(ws, allowedCosmewList, allowedCosmew, violations);

    const files = walkSourceFiles(ws.absDir);
    filesScanned += files.length;
    const adjacency = new Map<string, string[]>();

    for (const file of files) {
      const relFile = toPosixPath(relative(absRoot, file));
      const content = readFileSync(file, 'utf8');
      let analysis: AstModuleAnalysis | null = null;
      try {
        analysis = analyzeModuleAst(content, file);
      } catch (error) {
        violations.push({
          rule: 'circular-dependency',
          workspace: ws.name,
          file: relFile,
          message: `Failed to parse AST for import analysis: ${error instanceof Error ? error.message : String(error)}`,
        });
        adjacency.set(file, []);
      }

      if (isProdSourceForSizeAndBarrel(relFile, ws.relDir)) {
        evaluateProdFileSizeAndBarrel({
          ws,
          relFile,
          content,
          analysis,
          allowlist,
          scannedProdFiles,
          violations,
          warnings,
        });
      }
      if (!analysis) continue;

      adjacency.set(
        file,
        evaluateFileSpecifiers({
          absRoot,
          testsDir,
          ws,
          workspaces,
          file,
          relFile,
          specifiers: analysis.specifiers,
          allowedCosmewList,
          allowedCosmew,
          violations,
        }),
      );
    }

    for (const cycle of findCycles(adjacency)) {
      const formatted = cycle.map(absPath => toPosixPath(relative(absRoot, absPath))).join(' -> ');
      violations.push({
        rule: 'circular-dependency',
        workspace: ws.name,
        file: toPosixPath(relative(absRoot, cycle[0]!)),
        message: `Circular dependency detected in ${ws.name}: ${formatted}`,
      });
    }
  }

  checkVersionSync(absRoot, violations);
  checkDependencyCatalog(absRoot, workspaces, violations);
  checkAllowlistStaleness(absRoot, allowlist, scannedProdFiles, violations);

  const violationsByRule = Object.fromEntries(ALL_ARCHITECTURE_RULES.map(rule => [rule, 0])) as Record<
    ArchitectureRule,
    number
  >;
  for (const violation of violations) violationsByRule[violation.rule]++;

  return {
    ok: violations.length === 0,
    violations,
    warnings,
    summary: {workspacesScanned: workspaces.length, filesScanned, violationsByRule},
  };
}

function formatFinding(item: ArchitectureViolation | ArchitectureWarning): string {
  const location = item.file ? (item.line ? `${item.file}:${item.line}` : item.file) : '';
  return `  - ${location ? `[${item.rule}] ${location}: ` : `[${item.rule}] `}${item.message}`;
}

export function formatArchitectureReport(report: ArchitectureReport): string {
  const lines = report.ok
    ? [
        `Architecture guardrails passed (${report.summary.workspacesScanned} workspaces, ${report.summary.filesScanned} files, 0 violations).`,
      ]
    : [
        `Architecture guardrails failed with ${report.violations.length} violation(s) across ${report.summary.workspacesScanned} workspaces (${report.summary.filesScanned} files):`,
        ...report.violations.map(formatFinding),
      ];
  if (report.warnings.length > 0) {
    lines.push(`Warnings (${report.warnings.length}):`, ...report.warnings.map(formatFinding));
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
  const output = values.json ? JSON.stringify(report, null, 2) : formatArchitectureReport(report);
  (values.json || report.ok ? process.stdout : process.stderr).write(output + '\n');
  if (!report.ok) process.exitCode = 1;
}
