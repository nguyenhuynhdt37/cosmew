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
  test('passes on a clean fixture repository adhering to all 5 rules', () => {
    withCleanFixture(dir => {
      const report = checkArchitecture(dir);
      expect(report.violations, formatArchitectureReport(report)).toEqual([]);
      expect(report.ok).toBe(true);
      expect(report.summary.workspacesScanned).toBe(6);
      expect(report.summary.filesScanned).toBe(7);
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
});

describe('repository architecture guardrails', () => {
  test('real Cosmew repository satisfies all architecture guardrails', () => {
    const report = checkArchitecture(repoRoot);
    expect(report.violations, formatArchitectureReport(report)).toEqual([]);
    expect(report.ok).toBe(true);
  });
});
