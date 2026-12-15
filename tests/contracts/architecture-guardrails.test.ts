import {describe, expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {
  checkArchitecture,
  extractModuleSpecifiers,
  findCycles,
  formatArchitectureReport,
  isDependencyDocumentedInCatalog,
} from '../../scripts/check-architecture';
import {analyzeModuleAst} from '../../scripts/architecture/ast';

const repoRoot = resolve(import.meta.dir, '../..');

function writeText(rootDir: string, relPath: string, content: string): void {
  const abs = join(rootDir, relPath);
  mkdirSync(dirname(abs), {recursive: true});
  writeFileSync(abs, content, 'utf8');
}

function writeJson(rootDir: string, relPath: string, value: unknown): void {
  writeText(rootDir, relPath, JSON.stringify(value, null, 2) + '\n');
}

function withCleanFixture<T>(fn: (rootDir: string) => T): T {
  const rootDir = mkdtempSync(join(tmpdir(), 'cosmew-arch-fixture-'));
  try {
    writeJson(rootDir, 'packages/contracts/package.json', {
      name: '@cosmew/contracts',
      version: '0.1.0',
      dependencies: {zod: '4.6.7'},
    });
    writeText(rootDir, 'packages/contracts/src/index.ts', 'export interface Port { id: string }\n');

    writeJson(rootDir, 'packages/workspace/package.json', {
      name: '@cosmew/workspace',
      version: '0.1.0',
      dependencies: {'@cosmew/contracts': 'workspace:*'},
    });
    writeText(
      rootDir,
      'packages/workspace/src/index.ts',
      "import type {Port} from '@cosmew/contracts';\nexport const createPort = (id: string): Port => ({id});\n",
    );

    writeJson(rootDir, 'packages/sdk/package.json', {
      name: '@cosmew/sdk',
      version: '0.1.0',
      dependencies: {'@cosmew/contracts': 'workspace:*'},
    });
    writeText(
      rootDir,
      'packages/sdk/src/index.ts',
      "import type {Port} from '@cosmew/contracts';\nexport type ClientPort = Port;\n",
    );

    writeJson(rootDir, 'apps/cli/package.json', {
      name: '@cosmew/cli',
      version: '0.5.0',
      dependencies: {
        '@cosmew/contracts': 'workspace:*',
        '@cosmew/workspace': 'workspace:*',
        '@cosmew/sdk': 'workspace:*',
        '@cosmew/tui': 'workspace:*',
      },
    });
    writeText(
      rootDir,
      'apps/cli/src/index.ts',
      "import {createPort} from '@cosmew/workspace';\nexport const cliPort = createPort('cli');\n",
    );

    writeJson(rootDir, 'apps/tui/package.json', {
      name: '@cosmew/tui',
      version: '0.5.0',
      dependencies: {
        '@cosmew/contracts': 'workspace:*',
        '@cosmew/sdk': 'workspace:*',
      },
    });
    writeText(
      rootDir,
      'apps/tui/src/index.tsx',
      "import type {ClientPort} from '@cosmew/sdk';\nexport const label = (p: ClientPort) => p.id;\n",
    );

    writeJson(rootDir, 'apps/web/package.json', {
      name: '@cosmew/web',
      version: '0.1.0',
      dependencies: {astro: '^7.4.14'},
    });
    writeJson(rootDir, 'apps/web/tsconfig.json', {
      compilerOptions: {paths: {'@/*': ['./src/*']}},
    });
    writeText(rootDir, 'apps/web/src/lib/util.ts', 'export const siteTitle = "Cosmew";\n');
    writeText(
      rootDir,
      'apps/web/src/pages/index.astro',
      "---\nimport {siteTitle} from '@/lib/util';\n---\n<h1>{siteTitle}</h1>\n",
    );

    writeText(rootDir, 'tests/fixtures/helper.ts', 'export const fixture = true;\n');
    writeText(
      rootDir,
      'docs/delivery/dependency-catalog.md',
      '# Catalog\n\n| Package | Version |\n| --- | --- |\n| `zod` | 4.6.7 |\n| `astro` | ^7.4.14 |\n',
    );

    return fn(rootDir);
  } finally {
    rmSync(rootDir, {recursive: true, force: true});
  }
}

describe('architecture guardrails unit tests', () => {
  test('passes on a clean fixture repository adhering to all 7 rules', () => {
    withCleanFixture(dir => {
      const report = checkArchitecture(dir);
      expect(report.violations, formatArchitectureReport(report)).toEqual([]);
      expect(report.warnings).toEqual([]);
      expect(report.ok).toBe(true);
      expect(report.summary.workspacesScanned).toBe(6);
      expect(report.summary.filesScanned).toBe(7);
      expect(Object.keys(report.summary.violationsByRule).sort()).toEqual([
        'anti-barrel-abuse',
        'circular-dependency',
        'deep-import',
        'dependency-catalog',
        'file-size-budget',
        'package-dag',
        'tests-boundary',
        'version-sync',
      ]);
      expect(formatArchitectureReport(report)).toBe(
        'Architecture guardrails passed (6 workspaces, 7 files, 0 violations).',
      );
    });
  });

  test('Rule 1 (package-dag): rejects disallowed @cosmew/* manifest deps, source/test imports, and extra contracts deps', () => {
    withCleanFixture(dir => {
      writeJson(dir, 'packages/contracts/package.json', {
        name: '@cosmew/contracts',
        version: '0.1.0',
        dependencies: {zod: '4.6.7', lodash: '4.17.21'},
      });
      writeJson(dir, 'apps/web/package.json', {
        name: '@cosmew/web',
        version: '0.1.0',
        dependencies: {astro: '^7.4.14', '@cosmew/contracts': 'workspace:*'},
      });
      writeText(
        dir,
        'apps/tui/src/disallowed.test.tsx',
        "import {createPort} from '@cosmew/workspace';\nexport const leaked = createPort('bad');\n",
      );
      writeJson(dir, 'packages/unregistered/package.json', {
        name: '@cosmew/unregistered',
        version: '0.1.0',
      });

      const report = checkArchitecture(dir);
      expect(report.ok).toBe(false);
      const dagMessages = report.violations.filter(v => v.rule === 'package-dag').map(v => v.message);
      expect(dagMessages.some(m => m.includes('@cosmew/contracts only permits external dependency "zod"'))).toBe(true);
      expect(
        dagMessages.some(
          m => m.includes('Disallowed workspace dependency "@cosmew/contracts"') && m.includes('@cosmew/web'),
        ),
      ).toBe(true);
      expect(
        dagMessages.some(m => m.includes('Disallowed import "@cosmew/workspace"') && m.includes('@cosmew/tui')),
      ).toBe(true);
      expect(dagMessages.some(m => m.includes('@cosmew/unregistered') && m.includes('not registered'))).toBe(true);
    });
  });

  test('Rule 2 (deep-import & tests-boundary): rejects @cosmew/*/src/*, cross-package relative imports, and imports into tests/', () => {
    withCleanFixture(dir => {
      writeText(
        dir,
        'apps/cli/src/deep-pkg.ts',
        "import type {Port} from '@cosmew/contracts/src/index';\nexport type Bad = Port;\n",
      );
      writeText(
        dir,
        'apps/cli/src/deep-rel.ts',
        "import {createPort} from '../../../packages/workspace/src/index';\nexport const bad = createPort('x');\n",
      );
      writeText(
        dir,
        'apps/tui/src/boundary.test.ts',
        "import {fixture} from '../../../tests/fixtures/helper';\nexport const badFixture = fixture;\n",
      );

      const report = checkArchitecture(dir);
      expect(report.ok).toBe(false);
      const deepViolations = report.violations.filter(v => v.rule === 'deep-import');
      const testsViolations = report.violations.filter(v => v.rule === 'tests-boundary');
      expect(
        deepViolations.some(
          v => v.file === 'apps/cli/src/deep-pkg.ts' && v.message.includes('@cosmew/contracts/src/index'),
        ),
      ).toBe(true);
      expect(
        deepViolations.some(v => v.file === 'apps/cli/src/deep-rel.ts' && v.message.includes('@cosmew/workspace')),
      ).toBe(true);
      expect(
        testsViolations.some(v => v.file === 'apps/tui/src/boundary.test.ts' && v.message.includes('tests/')),
      ).toBe(true);
    });
  });

  test('Rule 3 (circular-dependency): detects value, type-only, self-loop, and tsconfig-alias cycles while ignoring comments and strings', () => {
    const sample = [
      '// import {fake1} from "./comment-only";',
      '/* export * from "./block-comment"; */',
      'const str = "import x from \'./string-literal\'";',
      'const tpl = `require("./template-literal")`;',
      "import {a} from './real-value';",
      "import type {B} from './real-type';",
      "export * from './real-star';",
      "const dyn = () => import('./real-dynamic');",
      "const cjs = require('./real-require');",
      "type Inline = import('./real-import-type').Foo;",
      'export {a, dyn, cjs, str, tpl};',
      'export type {B, Inline};',
    ].join('\n');
    expect(extractModuleSpecifiers(sample, 'sample.ts').map(o => o.specifier)).toEqual([
      './real-value',
      './real-type',
      './real-star',
      './real-dynamic',
      './real-require',
      './real-import-type',
    ]);

    withCleanFixture(dir => {
      // Type-only 2-file cycle in packages/workspace
      writeText(
        dir,
        'packages/workspace/src/alpha.ts',
        "import type {Beta} from './beta';\nexport type Alpha = {b?: Beta};\n",
      );
      writeText(
        dir,
        'packages/workspace/src/beta.ts',
        "import type {Alpha} from './alpha';\nexport type Beta = {a?: Alpha};\n",
      );
      // Self-loop in packages/sdk
      writeText(dir, 'packages/sdk/src/self.ts', "import './self';\nexport const x = 1;\n");
      // Alias-based 2-file cycle in apps/web
      writeText(dir, 'apps/web/src/lib/a.ts', "import {b} from '@/lib/b';\nexport const a = () => b;\n");
      writeText(dir, 'apps/web/src/lib/b.ts', "import {a} from '@/lib/a';\nexport const b = () => a;\n");
      // Comment/string mentioning a fake cycle in apps/cli must NOT trigger a violation
      writeText(dir, 'apps/cli/src/safe-a.ts', "import {safeB} from './safe-b';\nexport const safeA = () => safeB;\n");
      writeText(
        dir,
        'apps/cli/src/safe-b.ts',
        "// import {safeA} from './safe-a';\nexport const safeB = \"import './safe-a'\";\n",
      );

      const report = checkArchitecture(dir);
      expect(report.ok).toBe(false);
      const cycleMessages = report.violations.filter(v => v.rule === 'circular-dependency').map(v => v.message);
      expect(
        cycleMessages.some(m =>
          m.includes(
            'packages/workspace/src/alpha.ts -> packages/workspace/src/beta.ts -> packages/workspace/src/alpha.ts',
          ),
        ),
      ).toBe(true);
      expect(cycleMessages.some(m => m.includes('packages/sdk/src/self.ts -> packages/sdk/src/self.ts'))).toBe(true);
      expect(
        cycleMessages.some(m => m.includes('apps/web/src/lib/a.ts -> apps/web/src/lib/b.ts -> apps/web/src/lib/a.ts')),
      ).toBe(true);
      expect(cycleMessages.some(m => m.includes('safe-a.ts'))).toBe(false);
    });
  });

  test('Rule 4 (version-sync): rejects mismatched apps/cli and apps/tui versions', () => {
    withCleanFixture(dir => {
      writeJson(dir, 'apps/tui/package.json', {
        name: '@cosmew/tui',
        version: '0.5.1',
        dependencies: {'@cosmew/contracts': 'workspace:*', '@cosmew/sdk': 'workspace:*'},
      });

      const report = checkArchitecture(dir);
      expect(report.ok).toBe(false);
      const versionViolations = report.violations.filter(v => v.rule === 'version-sync');
      expect(versionViolations).toHaveLength(1);
      expect(versionViolations[0]?.message).toContain('0.5.0');
      expect(versionViolations[0]?.message).toContain('0.5.1');
    });
  });

  test('Rule 5 (dependency-catalog): rejects undocumented external deps and avoids substring false positives', () => {
    expect(isDependencyDocumentedInCatalog('The main package is available.', 'ai')).toBe(false);
    expect(isDependencyDocumentedInCatalog('Direct dep `@ai-sdk/openai` only.', 'ai')).toBe(false);
    expect(isDependencyDocumentedInCatalog('| AI SDK | `ai` | 7.0.173 |', 'ai')).toBe(true);

    withCleanFixture(dir => {
      writeJson(dir, 'apps/web/package.json', {
        name: '@cosmew/web',
        version: '0.1.0',
        dependencies: {astro: '^7.4.14', ai: '7.0.173'},
      });
      writeText(dir, 'docs/delivery/dependency-catalog.md', '# Catalog\n\nThe main site uses `zod` and `astro`.\n');

      const report = checkArchitecture(dir);
      expect(report.ok).toBe(false);
      const catalogViolations = report.violations.filter(v => v.rule === 'dependency-catalog');
      expect(catalogViolations).toHaveLength(1);
      expect(catalogViolations[0]?.message).toContain('"ai"');
    });
  });

  test('findCycles returns deterministic canonical cycles for multi-node graphs', () => {
    const graph = new Map<string, readonly string[]>([
      ['a', ['b']],
      ['b', ['c']],
      ['c', ['a']],
      ['d', ['a']],
    ]);
    expect(findCycles(graph)).toEqual([['a', 'b', 'c', 'a']]);
  });

  test('analyzeModuleAst classifies pure barrels and business logic only for TS module files', () => {
    const tsReExport = "export {foo} from './foo';\nexport type {Bar} from './bar';\n";
    const jsReExport = "export {foo} from './foo';\n";
    expect(analyzeModuleAst(tsReExport, 'pkg/src/sub/index.ts')).toMatchObject({
      exportAllLines: [],
      isPureBarrel: true,
      hasBusinessLogic: false,
    });
    expect(analyzeModuleAst(jsReExport, 'pkg/src/sub/index.js')).toMatchObject({
      exportAllLines: [],
      isPureBarrel: false,
      hasBusinessLogic: false,
    });
    expect(analyzeModuleAst("---\nexport {foo} from './foo';\n---\n<div />\n", 'apps/web/src/x.astro')).toMatchObject({
      isPureBarrel: false,
      hasBusinessLogic: false,
    });
    expect(analyzeModuleAst("import {x} from './x';\nexport const y = x + 1;\n", 'pkg/src/index.ts')).toMatchObject({
      isPureBarrel: false,
      hasBusinessLogic: true,
    });
  });

  test('Rule 6 (file-size-budget): enforces soft warning (351..450), hard ceiling (>450), and scope exclusions', () => {
    const makeLines = (count: number, prefix = '') =>
      `${prefix}${Array.from({length: count}, (_, i) => `export const line_${i} = ${i};`).join('\n')}\n`;

    withCleanFixture(dir => {
      // Exactly 350 lines -> no warning, no violation
      writeText(dir, 'packages/workspace/src/at-soft.ts', makeLines(350));
      // 380 lines -> warning only, report remains ok
      writeText(dir, 'packages/workspace/src/soft-warn.ts', makeLines(380));
      // Excluded scopes > 450 lines must NOT trigger warnings or violations
      writeText(dir, 'packages/workspace/src/large.test.ts', makeLines(500));
      writeText(
        dir,
        'packages/workspace/src/types.d.ts',
        Array.from({length: 500}, (_, i) => `export type T${i} = number;`).join('\n') + '\n',
      );
      writeText(dir, 'apps/tui/src/testing/harness.ts', makeLines(500));
      writeText(dir, 'apps/cli/scripts/helper.ts', makeLines(500));

      const warnReport = checkArchitecture(dir);
      expect(warnReport.ok, formatArchitectureReport(warnReport)).toBe(true);
      expect(warnReport.violations).toEqual([]);
      expect(warnReport.warnings).toHaveLength(1);
      expect(warnReport.warnings[0]).toMatchObject({
        rule: 'file-size-budget',
        file: 'packages/workspace/src/soft-warn.ts',
      });
      expect(formatArchitectureReport(warnReport).split('\n')[0]).toBe(
        `Architecture guardrails passed (${warnReport.summary.workspacesScanned} workspaces, ${warnReport.summary.filesScanned} files, 0 violations).`,
      );

      // 451 lines without allowlist -> hard violation
      writeText(dir, 'packages/workspace/src/too-big.ts', makeLines(451));
      const failReport = checkArchitecture(dir);
      expect(failReport.ok).toBe(false);
      expect(failReport.summary.violationsByRule['file-size-budget']).toBe(1);
      expect(failReport.violations[0]).toMatchObject({
        rule: 'file-size-budget',
        file: 'packages/workspace/src/too-big.ts',
      });
    });
  });

  test('Rule 6 (file-size-budget): validates allowlist categories, maxLines, generatedHeader, and stale entries', () => {
    const makeLines = (count: number) =>
      Array.from({length: count}, (_, i) => `export const v_${i} = ${i};`).join('\n') + '\n';

    withCleanFixture(dir => {
      // Valid allowlisted generated file (500 lines, header on line 1)
      writeText(dir, 'packages/workspace/src/gen-ok.ts', `// Generated from test-spec\n${makeLines(499)}`);
      // Allowlisted file exceeding maxLines (520 > 500)
      writeText(dir, 'packages/workspace/src/over-cap.ts', makeLines(520));
      // Allowlisted file whose generatedHeader appears after line 10 (on line 12)
      writeText(dir, 'packages/workspace/src/late-header.ts', `${makeLines(11)}// Generated late\n${makeLines(460)}`);
      // Stale allowlisted file that shrank below hardLimit (200 <= 450)
      writeText(dir, 'packages/workspace/src/shrunk.ts', makeLines(200));

      writeJson(dir, 'docs/architecture/file-size-allowlist.json', {
        softLimit: 350,
        hardLimit: 450,
        entries: [
          {
            path: 'packages/workspace/src/gen-ok.ts',
            category: 'generated-data',
            maxLines: 600,
            generatedHeader: '// Generated from test-spec',
            reason: 'Generated fixture',
          },
          {
            path: 'packages/workspace/src/over-cap.ts',
            category: 'state-machine',
            maxLines: 500,
            reason: 'Exceeds own cap',
          },
          {
            path: 'packages/workspace/src/late-header.ts',
            category: 'generated-data',
            maxLines: 600,
            generatedHeader: '// Generated late',
            reason: 'Header placed past line 10',
          },
          {
            path: 'packages/workspace/src/shrunk.ts',
            category: 'legacy-ratchet',
            maxLines: 600,
            reason: 'Shrank under hard limit',
          },
          {
            path: 'packages/workspace/src/deleted.ts',
            category: 'legacy-ratchet',
            maxLines: 600,
            reason: 'No longer exists',
          },
          {
            path: 'packages/workspace/src/bad-cat.ts',
            category: 'not-a-valid-category',
            maxLines: 600,
            reason: 'Invalid category',
          },
        ],
        legacyBarrels: [],
      });

      const report = checkArchitecture(dir);
      expect(report.ok).toBe(false);
      const sizeViolations = report.violations.filter(v => v.rule === 'file-size-budget');
      expect(sizeViolations.some(v => v.file === 'packages/workspace/src/gen-ok.ts')).toBe(false);
      expect(
        sizeViolations.some(v => v.file === 'packages/workspace/src/over-cap.ts' && v.message.includes('maxLines')),
      ).toBe(true);
      expect(
        sizeViolations.some(
          v => v.file === 'packages/workspace/src/late-header.ts' && v.message.includes('generatedHeader'),
        ),
      ).toBe(true);
      expect(
        sizeViolations.some(v => v.file === 'packages/workspace/src/shrunk.ts' && v.message.includes('Stale')),
      ).toBe(true);
      expect(
        sizeViolations.some(v => v.file === 'packages/workspace/src/deleted.ts' && v.message.includes('Stale')),
      ).toBe(true);
      expect(sizeViolations.some(v => v.message.includes('invalid category'))).toBe(true);
    });
  });

  test('Rule 7 (anti-barrel-abuse): forbids export *, nested pure barrels, stale legacyBarrels, and warns on thick root facades', () => {
    withCleanFixture(dir => {
      // 7a: export * forbidden (with line number); comment/string ignored
      writeText(dir, 'packages/workspace/src/leaf.ts', 'export const leaf = 1;\n');
      writeText(
        dir,
        'packages/workspace/src/star.ts',
        "// export * from './leaf';\nexport const msg = \"export * from './leaf'\";\nexport * from './leaf';\n",
      );

      // 7b: nested pure barrel forbidden; nested index with logic allowed; allowlisted legacy barrel allowed
      writeText(dir, 'packages/workspace/src/nested/a.ts', 'export const a = 1;\n');
      writeText(dir, 'packages/workspace/src/nested/index.ts', "export {a} from './a';\n");
      writeText(dir, 'packages/workspace/src/with-logic/index.ts', 'export const compute = () => 42;\n');
      writeText(dir, 'packages/workspace/src/legacy/item.ts', 'export const item = 1;\n');
      writeText(dir, 'packages/workspace/src/legacy/index.ts', "export {item} from './item';\n");
      writeText(dir, 'packages/workspace/src/reformed/index.ts', 'export const logicNow = true;\n');

      // Excluded test/testing files may use export * and nested barrels
      writeText(dir, 'apps/tui/src/testing/nested/index.ts', "export * from '../x';\n");
      writeText(dir, 'apps/tui/src/testing/x.ts', 'export const x = 1;\n');
      writeText(dir, 'packages/workspace/src/ok.test.ts', "export * from './leaf';\n");

      // 7d: root workspace index.ts with business logic and >100 lines triggers warning (except apps/cli/src/index.ts)
      const logicLines = Array.from({length: 110}, (_, i) => `export const fn_${i} = () => ${i};`).join('\n') + '\n';
      writeText(dir, 'packages/workspace/src/index.ts', logicLines);
      writeText(dir, 'apps/cli/src/index.ts', logicLines);
      // Pure facade root index > 100 lines must NOT warn
      writeText(
        dir,
        'packages/sdk/src/symbols.ts',
        Array.from({length: 110}, (_, i) => `export const s_${i} = ${i};`).join('\n') + '\n',
      );
      writeText(
        dir,
        'packages/sdk/src/index.ts',
        `export {\n${Array.from({length: 110}, (_, i) => `  s_${i},`).join('\n')}\n} from './symbols';\n`,
      );

      writeJson(dir, 'docs/architecture/file-size-allowlist.json', {
        softLimit: 350,
        hardLimit: 450,
        entries: [],
        legacyBarrels: [
          {path: 'packages/workspace/src/legacy/index.ts', reason: 'Still a legacy barrel'},
          {path: 'packages/workspace/src/reformed/index.ts', reason: 'No longer a pure barrel (stale)'},
          {path: 'packages/workspace/src/missing/index.ts', reason: 'Deleted barrel (stale)'},
        ],
      });

      const report = checkArchitecture(dir);
      expect(report.ok).toBe(false);
      const barrelViolations = report.violations.filter(v => v.rule === 'anti-barrel-abuse');
      expect(
        barrelViolations.some(
          v => v.file === 'packages/workspace/src/star.ts' && v.line === 3 && v.message.includes('export *'),
        ),
      ).toBe(true);
      expect(
        barrelViolations.some(
          v => v.file === 'packages/workspace/src/nested/index.ts' && v.message.includes('subfolder pure-barrel'),
        ),
      ).toBe(true);
      expect(barrelViolations.some(v => v.file === 'packages/workspace/src/with-logic/index.ts')).toBe(false);
      expect(barrelViolations.some(v => v.file === 'packages/workspace/src/legacy/index.ts')).toBe(false);
      expect(barrelViolations.some(v => v.file === 'apps/tui/src/testing/nested/index.ts')).toBe(false);
      expect(barrelViolations.some(v => v.file === 'packages/workspace/src/ok.test.ts')).toBe(false);
      expect(
        barrelViolations.some(
          v => v.file === 'packages/workspace/src/reformed/index.ts' && v.message.includes('Stale legacyBarrels'),
        ),
      ).toBe(true);
      expect(
        barrelViolations.some(
          v => v.file === 'packages/workspace/src/missing/index.ts' && v.message.includes('Stale legacyBarrels'),
        ),
      ).toBe(true);

      const barrelWarnings = report.warnings.filter(w => w.rule === 'anti-barrel-abuse');
      expect(barrelWarnings).toHaveLength(1);
      expect(barrelWarnings[0]?.file).toBe('packages/workspace/src/index.ts');
    });
  });
});

describe('repository architecture guardrails', () => {
  test('real Cosmew repository satisfies all architecture guardrails', () => {
    const report = checkArchitecture(repoRoot);
    expect(report.violations, formatArchitectureReport(report)).toEqual([]);
    expect(report.ok).toBe(true);
  });
});
