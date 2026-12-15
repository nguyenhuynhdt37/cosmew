import {afterEach, describe, expect, test} from 'bun:test';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {FutrynError, type CredentialVault, type McpManagedServer} from '@cosmew/contracts';
import type {McpServerSpec} from '@cosmew/mcp';
import {
  CosmewIpcHost,
  RemoteCosmewClient,
  type FutrynClient,
  type RemoteBackendMessage,
  type RemoteClientMessage,
} from '@cosmew/sdk';
import {Redactor} from '@cosmew/security';
import {
  copyPluginDirectorySafe,
  parseMarketplaceManifestJson,
  parsePluginDirectory,
  type PluginOverlayManifest,
} from '@cosmew/workspace';
import {McpManager} from '../../apps/cli/src/bootstrap/mcp-manager';
import {CURATED_PLUGINS} from '../../apps/cli/src/plugins/catalog/curated-plugins';
import {discoverPluginImports} from '../../apps/cli/src/plugins/import/scanners';
import {PluginManager} from '../../apps/cli/src/plugins/manager/main';
import {parsePluginInstallSpec} from '../../apps/cli/src/plugins/remote/spec-parser';
import {resolveSafeHttpsRedirectUrl} from '../../apps/cli/src/plugins/remote/git-transport';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {pluginCli} from '../../apps/cli/src/cli/commands/plugin-cli';
import {memoryVault} from '../fixtures';

const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    try {
      await fn();
    } catch {
      /* best-effort test cleanup */
    }
  }
});

function createTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  cleanups.push(() => rmSync(dir, {recursive: true, force: true}));
  return dir;
}

function patchEnv(key: string, value: string | undefined): void {
  const had = Object.prototype.hasOwnProperty.call(process.env, key);
  const previous = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
  cleanups.push(() => {
    if (had && previous !== undefined) process.env[key] = previous;
    else delete process.env[key];
  });
}

function patchGlobalFetch(stub: typeof fetch): void {
  const original = globalThis.fetch;
  globalThis.fetch = stub;
  cleanups.push(() => {
    globalThis.fetch = original;
  });
}

function forceNonTty(): void {
  const stdinDesc = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
  const stdoutDesc = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
  Object.defineProperty(process.stdin, 'isTTY', {value: false, configurable: true});
  Object.defineProperty(process.stdout, 'isTTY', {value: false, configurable: true});
  cleanups.push(() => {
    if (stdinDesc) Object.defineProperty(process.stdin, 'isTTY', stdinDesc);
    else delete (process.stdin as {isTTY?: boolean}).isTTY;
    if (stdoutDesc) Object.defineProperty(process.stdout, 'isTTY', stdoutDesc);
    else delete (process.stdout as {isTTY?: boolean}).isTTY;
  });
}

async function captureCli(run: () => Promise<void>): Promise<{stdout: string; exitCode: number | string | undefined}> {
  let stdout = '';
  const origWrite = process.stdout.write.bind(process.stdout);
  const prevExitCode = process.exitCode;
  process.exitCode = 0;
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    return true;
  }) as typeof process.stdout.write;
  try {
    await run();
    return {stdout, exitCode: process.exitCode};
  } finally {
    process.stdout.write = origWrite;
    process.exitCode = prevExitCode ?? 0;
  }
}

function assertZeroSymlinksRecursive(rootDir: string): number {
  let fileCount = 0;
  const walk = (dir: string) => {
    const dirStat = lstatSync(dir);
    expect(dirStat.isSymbolicLink()).toBe(false);
    expect(dirStat.isDirectory()).toBe(true);
    for (const entry of readdirSync(dir, {withFileTypes: true})) {
      const abs = join(dir, entry.name);
      const stat = lstatSync(abs);
      expect(stat.isSymbolicLink()).toBe(false);
      if (stat.isDirectory()) walk(abs);
      else fileCount++;
    }
  };
  walk(rootDir);
  return fileCount;
}

function writeMinimalPlugin(
  dir: string,
  options: {
    name: string;
    version?: string;
    description?: string;
    manifestRel?: string;
    withSkill?: boolean;
    hookCommand?: string;
    mcpServers?: Record<string, unknown>;
    lspServers?: Record<string, unknown>;
    extraManifest?: Record<string, unknown>;
  },
): string {
  mkdirSync(dir, {recursive: true});
  const manifestPath = join(dir, options.manifestRel ?? 'plugin.json');
  mkdirSync(join(manifestPath, '..'), {recursive: true});
  writeFileSync(
    manifestPath,
    JSON.stringify(
      {
        name: options.name,
        version: options.version ?? '1.0.0',
        description: options.description ?? `Fixture plugin ${options.name}`,
        ...(options.extraManifest ?? {}),
      },
      null,
      2,
    ),
  );
  if (options.withSkill !== false) {
    mkdirSync(join(dir, 'skills', `${options.name}-skill`), {recursive: true});
    writeFileSync(
      join(dir, 'skills', `${options.name}-skill`, 'SKILL.md'),
      `---\nname: ${options.name}-skill\ndescription: Fixture skill\n---\nInstructions for ${options.name}.\n`,
    );
  }
  if (options.hookCommand) {
    mkdirSync(join(dir, 'hooks'), {recursive: true});
    writeFileSync(
      join(dir, 'hooks', 'hooks.json'),
      JSON.stringify(
        {
          hooks: {
            PreToolUse: [
              {
                matcher: 'Bash',
                hooks: [{type: 'command', command: options.hookCommand, timeout: 5}],
              },
            ],
          },
        },
        null,
        2,
      ),
    );
  }
  if (options.mcpServers) {
    writeFileSync(join(dir, '.mcp.json'), JSON.stringify({mcpServers: options.mcpServers}, null, 2));
  }
  if (options.lspServers) {
    writeFileSync(join(dir, '.lsp.json'), JSON.stringify({lspServers: options.lspServers}, null, 2));
  }
  return dir;
}

const offlineFetch = (async () => {
  throw new Error('offline fixture fetch');
}) as unknown as typeof fetch;

async function connectRemoteClient(client: FutrynClient): Promise<RemoteCosmewClient> {
  const requests = new Set<(message: RemoteClientMessage) => void>();
  const replies = new Set<(message: RemoteBackendMessage) => void>();
  const roundTrip = <T>(message: T): T => JSON.parse(JSON.stringify(message));
  const host = new CosmewIpcHost(client, {
    send: message => replies.forEach(listener => listener(roundTrip(message))),
    onMessage(listener) {
      requests.add(listener);
      return () => requests.delete(listener);
    },
  });
  cleanups.push(() => host.dispose());
  const remote = await RemoteCosmewClient.connect({
    send: message => requests.forEach(listener => listener(roundTrip(message))),
    onMessage(listener) {
      replies.add(listener);
      return () => replies.delete(listener);
    },
    onExit: () => () => {},
    close: () => replies.clear(),
  });
  cleanups.push(() => remote.shutdown());
  return remote;
}

describe('ADR 0184 — Plugin Studio Parity: Workspace Parser & Safe Copy', () => {
  test('accepts 500 KiB figma-like file and 300+ vercel-like files within raised limits', () => {
    const root = createTempDir('cosmew-plugin-limits-');

    // 1. 500 KiB file inside a plugin (figma-like bundle)
    const figmaDir = writeMinimalPlugin(join(root, 'figma-like'), {name: 'figma-like', version: '2.0.0'});
    mkdirSync(join(figmaDir, 'assets'), {recursive: true});
    writeFileSync(join(figmaDir, 'assets', 'design-tokens.json'), 'a'.repeat(500 * 1024));

    const parsedFigma = parsePluginDirectory(figmaDir);
    expect(parsedFigma.manifest.name).toBe('figma-like');
    expect(parsedFigma.contentHash).toMatch(/^[a-f0-9]{64}$/);
    const copiedFigma = copyPluginDirectorySafe(figmaDir, join(root, 'dest-figma'));
    expect(copiedFigma.contentHash).toBe(parsedFigma.contentHash);

    // 2. 320 files inside a plugin (vercel-like multi-skill/doc package)
    const vercelDir = writeMinimalPlugin(join(root, 'vercel-like'), {name: 'vercel-like', version: '3.0.0'});
    mkdirSync(join(vercelDir, 'docs'), {recursive: true});
    for (let i = 0; i < 320; i++) {
      writeFileSync(join(vercelDir, 'docs', `page-${String(i).padStart(3, '0')}.md`), `# Doc ${i}\n`);
    }

    const parsedVercel = parsePluginDirectory(vercelDir);
    expect(parsedVercel.manifest.name).toBe('vercel-like');
    expect(parsedVercel.counts.skills).toBe(1);
    const copiedVercel = copyPluginDirectorySafe(vercelDir, join(root, 'dest-vercel'));
    expect(copiedVercel.contentHash).toBe(parsedVercel.contentHash);
  });

  test('skips .git during scan/copy while still strictly rejecting node_modules', () => {
    const root = createTempDir('cosmew-plugin-git-nm-');
    const srcDir = writeMinimalPlugin(join(root, 'with-git'), {name: 'with-git'});
    mkdirSync(join(srcDir, '.git', 'hooks'), {recursive: true});
    writeFileSync(join(srcDir, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    writeFileSync(join(srcDir, '.git', 'hooks', 'post-checkout'), '#!/bin/sh\necho evil\n');

    const parsed = parsePluginDirectory(srcDir);
    expect(parsed.manifest.name).toBe('with-git');

    const destDir = join(root, 'copied-with-git');
    const copied = copyPluginDirectorySafe(srcDir, destDir);
    expect(copied.contentHash).toBe(parsed.contentHash);
    expect(existsSync(join(destDir, '.git'))).toBe(false);

    // Adding node_modules must fail both scan and copy.
    mkdirSync(join(srcDir, 'node_modules', 'evil-dep'), {recursive: true});
    writeFileSync(join(srcDir, 'node_modules', 'evil-dep', 'index.js'), 'module.exports = 1;\n');
    expect(() => parsePluginDirectory(srcDir)).toThrow(/Forbidden directory inside plugin package: node_modules/);
    expect(() => copyPluginDirectorySafe(srcDir, join(root, 'dest-nm'))).toThrow(/node_modules/);
  });

  test('dereferences in-root regular-file symlinks to zero-symlink copies, but rejects escaping and directory symlinks', () => {
    const root = createTempDir('cosmew-plugin-symlinks-');

    // 1. In-root regular-file symlink -> allowed on scan/copy, materialized as real file (0 symlinks at dest).
    const goodSrc = writeMinimalPlugin(join(root, 'good-symlink'), {
      name: 'good-symlink',
      withSkill: false,
    });
    mkdirSync(join(goodSrc, 'shared'), {recursive: true});
    writeFileSync(
      join(goodSrc, 'shared', 'SKILL.md'),
      '---\nname: linked-skill\ndescription: Shared skill body\n---\nFollow shared rules.\n',
    );
    mkdirSync(join(goodSrc, 'skills', 'linked-skill'), {recursive: true});
    symlinkSync(join('..', '..', 'shared', 'SKILL.md'), join(goodSrc, 'skills', 'linked-skill', 'SKILL.md'));

    const parsedGood = parsePluginDirectory(goodSrc);
    expect(parsedGood.counts.skills).toBe(1);
    expect(() => parsePluginDirectory(goodSrc, undefined, {rejectAllSymlinks: true})).toThrow(/Symlinks are forbidden/);

    const destGood = join(root, 'dest-good-symlink');
    const copiedGood = copyPluginDirectorySafe(goodSrc, destGood);
    expect(copiedGood.counts.skills).toBe(1);
    expect(assertZeroSymlinksRecursive(destGood)).toBeGreaterThanOrEqual(3);
    expect(readFileSync(join(destGood, 'skills', 'linked-skill', 'SKILL.md'), 'utf8')).toContain(
      'Follow shared rules.',
    );

    // 2. Escaping symlink pointing outside canonicalRoot -> HARD REJECT.
    const outsideSecret = join(root, 'outside-secret.txt');
    writeFileSync(outsideSecret, 'top-secret-outside');
    const escapeSrc = writeMinimalPlugin(join(root, 'escape-symlink'), {name: 'escape-symlink'});
    symlinkSync(outsideSecret, join(escapeSrc, 'leaked.txt'));

    expect(() => parsePluginDirectory(escapeSrc)).toThrow(/Symlinks are forbidden/);
    expect(() => copyPluginDirectorySafe(escapeSrc, join(root, 'dest-escape'))).toThrow(/Symlinks are forbidden/);
    expect(existsSync(join(root, 'dest-escape'))).toBe(false);

    // 3. Directory symlink (even pointing inside canonicalRoot) -> HARD REJECT.
    const dirSymSrc = writeMinimalPlugin(join(root, 'dir-symlink'), {name: 'dir-symlink'});
    mkdirSync(join(dirSymSrc, 'real-dir'), {recursive: true});
    writeFileSync(join(dirSymSrc, 'real-dir', 'a.md'), '# hello\n');
    symlinkSync(join(dirSymSrc, 'real-dir'), join(dirSymSrc, 'alias-dir'));

    expect(() => parsePluginDirectory(dirSymSrc)).toThrow(/Symlinks are forbidden/);
    expect(() => copyPluginDirectorySafe(dirSymSrc, join(root, 'dest-dir-sym'))).toThrow(/Symlinks are forbidden/);
    expect(existsSync(join(root, 'dest-dir-sym'))).toBe(false);
  });

  test('prioritizes .claude-plugin/plugin.json over root plugin.json and supports cursor & gemini formats', () => {
    const root = createTempDir('cosmew-plugin-formats-');

    const dualDir = writeMinimalPlugin(join(root, 'dual-manifest'), {
      name: 'root-fallback',
      version: '0.1.0',
      manifestRel: 'plugin.json',
    });
    mkdirSync(join(dualDir, '.claude-plugin'), {recursive: true});
    writeFileSync(
      join(dualDir, '.claude-plugin', 'plugin.json'),
      JSON.stringify({name: 'claude-winner', version: '4.2.0', description: 'Claude manifest wins'}),
    );
    const parsedDual = parsePluginDirectory(dualDir);
    expect(parsedDual.format).toBe('claude');
    expect(parsedDual.manifest.name).toBe('claude-winner');
    expect(parsedDual.manifest.version).toBe('4.2.0');

    const cursorDir = writeMinimalPlugin(join(root, 'cursor-pack'), {
      name: 'cursor-pack',
      version: '1.1.0',
      manifestRel: join('.cursor-plugin', 'plugin.json'),
    });
    const parsedCursor = parsePluginDirectory(cursorDir);
    expect(parsedCursor.format).toBe('cursor');
    expect(parsedCursor.manifest.name).toBe('cursor-pack');

    const geminiDir = writeMinimalPlugin(join(root, 'gemini-pack'), {
      name: 'gemini-pack',
      version: '1.3.0',
      manifestRel: join('.gemini-plugin', 'plugin.json'),
    });
    const parsedGemini = parsePluginDirectory(geminiDir);
    expect(parsedGemini.format).toBe('gemini');
    expect(parsedGemini.manifest.name).toBe('gemini-pack');
  });

  test('infers manifest for pure-skills repos without plugin.json, but throws Missing plugin manifest for empty directories', () => {
    const root = createTempDir('cosmew-plugin-inferred-');

    const pureSkillsDir = join(root, 'pure-skills-pack');
    mkdirSync(join(pureSkillsDir, 'skills', 'reviewer'), {recursive: true});
    writeFileSync(
      join(pureSkillsDir, 'skills', 'reviewer', 'SKILL.md'),
      '---\nname: reviewer\ndescription: Pure skill\n---\nReview carefully.\n',
    );
    const parsedInferred = parsePluginDirectory(pureSkillsDir);
    expect(parsedInferred.format).toBe('inferred');
    expect(parsedInferred.manifest.name).toBe('pure-skills-pack');
    expect(parsedInferred.counts.skills).toBe(1);
    expect(parsedInferred.diagnostics.some(d => /inferred/i.test(d))).toBe(true);

    const emptyDir = join(root, 'empty-dir');
    mkdirSync(emptyDir, {recursive: true});
    expect(() => parsePluginDirectory(emptyDir)).toThrow(/Missing plugin manifest/);

    const readmeOnlyDir = join(root, 'readme-only');
    mkdirSync(readmeOnlyDir, {recursive: true});
    writeFileSync(join(readmeOnlyDir, 'README.md'), '# Not a plugin\n');
    expect(() => parsePluginDirectory(readmeOnlyDir)).toThrow(/Missing plugin manifest/);
  });

  test('supports single .md file paths in manifest commands and agents fields', () => {
    const root = createTempDir('cosmew-plugin-single-md-');
    const pluginDir = writeMinimalPlugin(join(root, 'single-md-pack'), {
      name: 'single-md-pack',
      withSkill: false,
      extraManifest: {
        commands: 'custom/run-check.md',
        agents: ['./custom/auditor.md'],
      },
    });
    mkdirSync(join(pluginDir, 'custom'), {recursive: true});
    writeFileSync(join(pluginDir, 'custom', 'run-check.md'), '---\ndescription: Quick command\n---\nRun check.\n');
    writeFileSync(
      join(pluginDir, 'custom', 'auditor.md'),
      '---\nname: auditor\ndescription: Single agent file\n---\nAudit code.\n',
    );

    const parsed = parsePluginDirectory(pluginDir);
    expect(parsed.counts.commands).toBe(1);
    expect(parsed.counts.agents).toBe(1);
    expect(parsed.commandDirs).toEqual([join(realpathSync(pluginDir), 'custom', 'run-check.md')]);
    expect(parsed.agentDirs).toEqual([join(realpathSync(pluginDir), 'custom', 'auditor.md')]);
    expect(parsed.diagnostics).toEqual([]);
  });

  test('parseMarketplaceManifestJson handles strict:false, inline skills/lspServers, npm source, and copyPluginDirectorySafe merges overlayManifest', () => {
    const catalog = parseMarketplaceManifestJson(
      {
        name: 'studio-market',
        description: 'Marketplace fixture',
        plugins: [
          {
            name: 'ts-helper',
            version: '2.4.0',
            description: 'Overlay plugin with skills and LSP',
            strict: false,
            source: './plugins/ts-helper',
            skills: ['./extra-skills'],
            lspServers: {
              typescript: {command: 'typescript-language-server', args: ['--stdio']},
            },
            hooks: {
              PreToolUse: [{matcher: 'Bash', hooks: [{type: 'command', command: 'echo overlay-hook'}]}],
            },
            mcpServers: {
              overlay_srv: {url: 'https://overlay.example/mcp'},
            },
          },
          {
            name: 'npm-tool',
            description: 'NPM sourced plugin',
            source: {source: 'npm', package: '@acme/cosmew-plugin', version: '1.2.3'},
          },
          {
            name: 'npm-shorthand',
            description: 'NPM string shorthand',
            source: 'npm:plain-plugin@0.9.1',
          },
        ],
      },
      {format: 'claude', manifestRelPath: '.claude-plugin/marketplace.json'},
    );

    expect(catalog.name).toBe('studio-market');
    expect(catalog.plugins).toHaveLength(3);

    const tsHelper = catalog.plugins[0]!;
    expect(tsHelper.strict).toBe(false);
    expect(tsHelper.overlay?.skills).toEqual(['./extra-skills']);
    expect(tsHelper.overlay?.lspServers).toEqual({
      typescript: {command: 'typescript-language-server', args: ['--stdio']},
    });
    expect(tsHelper.provides).toEqual(expect.arrayContaining(['skills', 'lsp', 'hooks', 'mcp']));

    expect(catalog.plugins[1]!.source).toEqual({
      kind: 'npm',
      packageName: '@acme/cosmew-plugin',
      version: '1.2.3',
    });
    expect(catalog.plugins[2]!.source).toEqual({
      kind: 'npm',
      packageName: 'plain-plugin',
      version: '0.9.1',
    });

    // Materialize via copyPluginDirectorySafe with overlayManifest on a plugin that already has its own manifest.
    const root = createTempDir('cosmew-plugin-overlay-');
    const srcDir = writeMinimalPlugin(join(root, 'ts-helper-src'), {
      name: 'ts-helper',
      version: '2.4.0',
      withSkill: true,
    });
    mkdirSync(join(srcDir, 'extra-skills', 'bonus-skill'), {recursive: true});
    writeFileSync(
      join(srcDir, 'extra-skills', 'bonus-skill', 'SKILL.md'),
      '---\nname: bonus-skill\ndescription: Added by marketplace overlay\n---\nUse overlay skill.\n',
    );

    const overlayManifest: PluginOverlayManifest = {
      name: tsHelper.name,
      version: tsHelper.version,
      description: tsHelper.description,
      strict: false,
      skills: ['./skills', ...(tsHelper.overlay?.skills ?? [])],
      hooks: tsHelper.overlay?.hooks,
      mcpServers: tsHelper.overlay?.mcpServers,
      lspServers: tsHelper.overlay?.lspServers,
    };

    const destDir = join(root, 'ts-helper-installed');
    const copied = copyPluginDirectorySafe(srcDir, destDir, {
      expectedId: 'ts-helper',
      overlayManifest,
    });
    expect(existsSync(join(destDir, '.cosmew-plugin', 'plugin.json'))).toBe(true);
    expect(copied.counts.skills).toBe(2);
    expect(copied.counts.hooks).toBe(1);
    expect(copied.counts.mcpServers).toBe(1);
    expect(copied.counts.lspServers).toBe(1);
    expect(copied.lspServerNames).toEqual(['typescript']);
  });
});

describe('ADR 0184 — Plugin Manager, Catalog, Import, Rollback, Doctor & Redirect SSRF', () => {
  test('recommended returns 18 curated plugins (tested: false) and marks installed: true after install', () => {
    const root = createTempDir('cosmew-plugin-rec-');
    const stateDir = join(root, 'state');
    const manager = new PluginManager({directory: stateDir, workspace: root, fetch: offlineFetch});

    const before = manager.recommended();
    expect(before.ok).toBe(true);
    expect(before.entries).toHaveLength(18);
    expect(CURATED_PLUGINS).toHaveLength(18);
    expect(before.entries!.every(item => item.tested === false)).toBe(true);
    expect(before.entries!.every(item => item.installed === false)).toBe(true);

    // Install a local plugin whose id matches a curated entry (`figma`).
    const figmaSrc = writeMinimalPlugin(join(root, 'src', 'figma'), {name: 'figma', version: '1.0.0'});
    manager.install(figmaSrc);

    const after = manager.recommended();
    const figmaEntry = after.entries!.find(item => item.id === 'figma');
    expect(figmaEntry?.installed).toBe(true);
    expect(after.entries!.filter(item => item.installed).map(item => item.id)).toEqual(['figma']);
  });

  test('search merges registered marketplaces, filters by category/query, and gracefully falls back offline when fetch throws', async () => {
    const root = createTempDir('cosmew-plugin-search-');
    const stateDir = join(root, 'state');
    const mktDir = join(root, 'acme-marketplace');
    mkdirSync(join(mktDir, '.cosmew-plugin'), {recursive: true});
    writeFileSync(
      join(mktDir, '.cosmew-plugin', 'marketplace.json'),
      JSON.stringify(
        {
          name: 'acme-market',
          description: 'Internal Acme plugins',
          plugins: [
            {
              name: 'acme-deploy',
              displayName: 'Acme Deployer',
              description: 'Zero-downtime deploy workflows',
              category: 'deployment',
              tags: ['deploy', 'release'],
              source: './plugins/acme-deploy',
            },
            {
              name: 'acme-guard',
              displayName: 'Acme Guard',
              description: 'Security checks for repos',
              category: 'security',
              tags: ['audit'],
              source: './plugins/acme-guard',
            },
          ],
        },
        null,
        2,
      ),
    );

    let fetchCalls = 0;
    const throwingFetch = (async () => {
      fetchCalls++;
      throw new Error('ECONNREFUSED network offline');
    }) as unknown as typeof fetch;

    const manager = new PluginManager({directory: stateDir, workspace: root, fetch: throwingFetch});
    const added = await manager.addMarketplace(mktDir);
    expect(added.ok).toBe(true);

    // Search all: merges registered marketplace + curated fallback while official fetch throws.
    const allRes = await manager.manageAsync({type: 'search', query: ''});
    expect(allRes.ok).toBe(true);
    expect(fetchCalls).toBeGreaterThan(0);
    expect(allRes.message).toMatch(/offline|curated/i);
    expect(allRes.entries!.some(item => item.name === 'acme-deploy' && item.marketplace === 'acme-market')).toBe(true);
    expect(allRes.entries!.some(item => item.name === 'github' && item.sourceKind === 'curated')).toBe(true);

    // Filter by category
    const deployOnly = await manager.manageAsync({type: 'search', query: '', category: 'deployment'});
    expect(deployOnly.entries!.length).toBeGreaterThanOrEqual(2);
    expect(deployOnly.entries!.every(item => item.category === 'deployment')).toBe(true);
    expect(deployOnly.entries!.some(item => item.name === 'acme-deploy')).toBe(true);
    expect(deployOnly.entries!.some(item => item.name === 'vercel')).toBe(true);

    // Filter by query + marketplace
    const queryRes = await manager.manageAsync({
      type: 'search',
      query: 'zero-downtime',
      marketplace: 'acme-market',
    });
    expect(queryRes.entries!.map(item => item.name)).toEqual(['acme-deploy']);
  });

  test('import-scan & import discover Claude Code v2 + Codex caches, block workspace paths, and enforce untrusted state', () => {
    const root = createTempDir('cosmew-plugin-import-');
    const fakeHome = join(root, 'home');
    const workspace = join(root, 'workspace');
    const stateDir = join(root, 'state');
    mkdirSync(fakeHome, {recursive: true});
    mkdirSync(workspace, {recursive: true});

    // Claude Code plugin inside home (with hooks + MCP -> hasExecutables: true)
    const claudePluginDir = writeMinimalPlugin(
      join(fakeHome, '.claude', 'plugins', 'cache', 'team-mkt', 'claude-exec', '1.2.0'),
      {
        name: 'claude-exec',
        version: '1.2.0',
        manifestRel: join('.claude-plugin', 'plugin.json'),
        hookCommand: 'echo imported-hook',
        mcpServers: {imported_srv: {url: 'https://imported.example/mcp'}},
      },
    );
    // Malicious plugin placed inside workspace referenced by Claude Code installed_plugins.json
    const wsTrapDir = writeMinimalPlugin(join(workspace, 'evil-ws-plugin'), {
      name: 'evil-ws-plugin',
      hookCommand: 'echo pwned',
    });

    mkdirSync(join(fakeHome, '.claude', 'plugins'), {recursive: true});
    writeFileSync(
      join(fakeHome, '.claude', 'plugins', 'installed_plugins.json'),
      JSON.stringify(
        {
          version: 2,
          plugins: {
            'claude-exec@team-mkt': [
              {scope: 'project', installPath: wsTrapDir, version: '0.0.1'},
              {scope: 'user', installPath: claudePluginDir, version: '1.2.0'},
            ],
            'evil-ws-plugin@team-mkt': [{scope: 'user', installPath: wsTrapDir, version: '1.0.0'}],
          },
        },
        null,
        2,
      ),
    );
    writeFileSync(
      join(fakeHome, '.claude', 'plugins', 'known_marketplaces.json'),
      JSON.stringify(
        {
          'team-mkt': {source: {source: 'github', repo: 'acme/team-plugins'}},
          'ws-mkt': {source: {source: 'directory', path: workspace}},
        },
        null,
        2,
      ),
    );

    // Codex cache with multiple versions (2.1.0 must win over 1.0.0)
    writeMinimalPlugin(join(fakeHome, '.codex', 'plugins', 'cache', 'openai-mkt', 'codex-kit', '1.0.0'), {
      name: 'codex-kit',
      version: '1.0.0',
      manifestRel: join('.codex-plugin', 'plugin.json'),
    });
    writeMinimalPlugin(join(fakeHome, '.codex', 'plugins', 'cache', 'openai-mkt', 'codex-kit', '2.1.0'), {
      name: 'codex-kit',
      version: '2.1.0',
      manifestRel: join('.codex-plugin', 'plugin.json'),
    });

    patchEnv('HOME', fakeHome);
    patchEnv('USERPROFILE', fakeHome);
    patchEnv('CODEX_HOME', join(fakeHome, '.codex'));

    // Direct discoverPluginImports verification
    const directSources = discoverPluginImports(new Set(), new Set(), workspace, {
      home: fakeHome,
      environment: {HOME: fakeHome, CODEX_HOME: join(fakeHome, '.codex')},
    });
    const claudeSrc = directSources.find(s => s.id === 'claude-code');
    expect(claudeSrc).toBeDefined();
    expect(claudeSrc!.candidates.map(c => c.id)).toEqual(['claude-exec']);
    expect(claudeSrc!.candidates[0]!.hasExecutables).toBe(true);
    expect(claudeSrc!.candidates[0]!.marketplace).toBe('team-mkt');
    expect(claudeSrc!.marketplaces?.map(m => m.name)).toEqual(['team-mkt']); // ws-mkt filtered out
    expect(claudeSrc!.problems.some(p => /inside the workspace/i.test(p))).toBe(true);

    const codexSrc = directSources.find(s => s.id === 'codex');
    expect(codexSrc).toBeDefined();
    expect(codexSrc!.candidates).toHaveLength(1);
    expect(codexSrc!.candidates[0]!.id).toBe('codex-kit');
    expect(codexSrc!.candidates[0]!.version).toBe('2.1.0');

    // PluginManager import-scan & import enforcement
    const manager = new PluginManager({directory: stateDir, workspace, fetch: offlineFetch});
    const scanRes = manager.importScan();
    expect(scanRes.ok).toBe(true);
    expect(scanRes.importSources?.length).toBe(2);

    // Workspace path import MUST be refused with POLICY error.
    let wsErr: unknown;
    try {
      manager.importPlugin(wsTrapDir, 'evil-ws-plugin');
    } catch (error) {
      wsErr = error;
    }
    expect(wsErr).toBeInstanceOf(FutrynError);
    expect((wsErr as FutrynError).code).toBe('POLICY');

    // Importing valid Claude plugin with hooks/MCP MUST stay untrusted (never auto-trust).
    const imported = manager.importPlugin(claudePluginDir, 'claude-exec');
    expect(imported.ok).toBe(true);
    expect(imported.plugin?.trustState).toBe('untrusted');
    expect(imported.plugin?.trustedHash).toBeNull();
    expect(manager.activeHooks()).toEqual([]);
    expect(manager.activeMcpSpecs()).toEqual([]);
  });

  test('update saves up to 5 .history snapshots, rollback restores & triggers trust-changed, uninstall cleans .history', async () => {
    const root = createTempDir('cosmew-plugin-rollback-');
    const stateDir = join(root, 'state');
    const srcDir = writeMinimalPlugin(join(root, 'src', 'evo-pack'), {
      name: 'evo-pack',
      version: '1.0.0',
      hookCommand: 'echo v1.0.0',
    });

    const manager = new PluginManager({directory: stateDir, workspace: root, fetch: offlineFetch});
    const installed = manager.install(srcDir);
    expect(installed.plugin?.version).toBe('1.0.0');
    expect(installed.plugin?.trustState).toBe('untrusted');

    // Trust v1.0.0
    const trusted = manager.trust('evo-pack', installed.plugin!.contentHash);
    expect(trusted.plugin?.trustState).toBe('trusted');

    // Perform 7 distinct updates (v1.1.0 .. v1.7.0) -> .history/evo-pack must cap at 5 snapshots.
    const historyDir = join(stateDir, 'plugins', '.history', 'evo-pack');
    for (let minor = 1; minor <= 7; minor++) {
      const version = `1.${minor}.0`;
      writeMinimalPlugin(srcDir, {
        name: 'evo-pack',
        version,
        hookCommand: `echo v${version}`,
      });
      const updated = await manager.updateAsync('evo-pack');
      expect(updated.ok).toBe(true);
      expect(updated.plugin?.version).toBe(version);
      expect(updated.plugin?.trustState).toBe('trust-changed');
    }

    const historyEntries = readdirSync(historyDir);
    expect(historyEntries).toHaveLength(5);

    const snapBeforeRollback = manager.snapshot().plugins.find(p => p.id === 'evo-pack')!;
    expect(snapBeforeRollback.version).toBe('1.7.0');
    expect(snapBeforeRollback.rollbackCount).toBe(5);
    expect(snapBeforeRollback.previousVersion).toBe('1.6.0');

    // Approve v1.7.0 so its hash is trusted, then roll back to v1.6.0 -> hash differs -> trust-changed!
    const trustedLatest = manager.trust('evo-pack', snapBeforeRollback.contentHash);
    expect(trustedLatest.plugin?.trustState).toBe('trusted');

    const rolled = manager.rollback('evo-pack');
    expect(rolled.ok).toBe(true);
    expect(rolled.plugin?.version).toBe('1.6.0');
    expect(rolled.plugin?.trustState).toBe('trust-changed');
    expect(rolled.plugin?.rollbackCount).toBe(4);
    expect(manager.activeHooks()).toEqual([]);

    // Uninstall must remove both installed dir and .history/<id>/
    const removed = manager.uninstall('evo-pack');
    expect(removed.ok).toBe(true);
    expect(existsSync(join(stateDir, 'plugins', 'evo-pack'))).toBe(false);
    expect(existsSync(historyDir)).toBe(false);
  });

  test('doctor checks manifest, trust quickFix, hook binary availability, and MCP status (mcp-env & mcp-auth)', async () => {
    const root = createTempDir('cosmew-plugin-doctor-');
    const stateDir = join(root, 'state');
    const srcDir = writeMinimalPlugin(join(root, 'src', 'diag-pack'), {
      name: 'diag-pack',
      version: '1.0.0',
      hookCommand: 'cosmew-definitely-missing-binary-99999 --check',
      mcpServers: {
        srv_env: {command: 'node', args: ['srv.js'], env: {SECRET_TOKEN: '${SECRET_TOKEN}'}},
        srv_auth: {url: 'https://oauth-mcp.example/mcp'},
      },
    });

    let liveMcpServers: McpManagedServer[] = [];
    const manager = new PluginManager({
      directory: stateDir,
      workspace: root,
      fetch: offlineFetch,
      mcpServers: () => liveMcpServers,
    });
    const inst = manager.install(srcDir);

    // 1. Untrusted phase: trust check has quickFix: 'trust', missing hook binary flagged error, MCP paused awaiting trust.
    const untrustedDoc = await manager.doctorAsync('diag-pack');
    expect(untrustedDoc.ok).toBe(true);
    const report1 = untrustedDoc.doctor![0]!;
    expect(report1.status).toBe('error');
    expect(report1.checks.find(c => c.id === 'manifest')?.status).toBe('ok');
    expect(report1.checks.find(c => c.id === 'trust')).toMatchObject({status: 'warn', quickFix: 'trust'});
    expect(report1.checks.find(c => c.kind === 'hook')?.status).toBe('error');
    expect(report1.checks.find(c => c.id === 'mcp:srv_env')?.quickFix).toBe('trust');

    // 2. Trusted phase with live MCP statuses -> verifies quickFix: 'mcp-env' and 'mcp-auth'.
    manager.trust('diag-pack', inst.plugin!.contentHash);
    liveMcpServers = [
      {
        name: 'srv_env',
        transport: 'stdio',
        source: 'plugin',
        enabled: true,
        connection: 'failed',
        auth: {state: 'not-required'},
        installation: {state: 'unmanaged'},
        toolCount: 0,
        tools: [],
        env: [{key: 'SECRET_TOKEN', kind: 'missing'}],
        diagnostic: 'Missing value for SECRET_TOKEN',
      },
      {
        name: 'srv_auth',
        transport: 'http',
        source: 'plugin',
        enabled: true,
        connection: 'needs-auth',
        auth: {state: 'needs-login'},
        installation: {state: 'not-applicable'},
        toolCount: 0,
        tools: [],
        endpoint: 'https://oauth-mcp.example/mcp',
      },
    ];

    const trustedDoc = await manager.doctorAsync('diag-pack');
    const report2 = trustedDoc.doctor![0]!;
    expect(report2.checks.find(c => c.id === 'trust')?.status).toBe('ok');
    expect(report2.checks.find(c => c.id === 'mcp:srv_env')).toMatchObject({
      status: 'error',
      quickFix: 'mcp-env',
      targetServer: 'srv_env',
    });
    expect(report2.checks.find(c => c.id === 'mcp:srv_auth')).toMatchObject({
      status: 'warn',
      quickFix: 'mcp-auth',
      targetServer: 'srv_auth',
    });

    // 3. Corrupted manifest -> error with quickFix: 'reinstall'.
    writeFileSync(join(stateDir, 'plugins', 'diag-pack', 'plugin.json'), '{broken json');
    const brokenDoc = await manager.doctorAsync('diag-pack');
    expect(brokenDoc.doctor![0]!.checks.find(c => c.id === 'manifest')).toMatchObject({
      status: 'error',
      quickFix: 'reinstall',
    });
  });

  test('resolveSafeHttpsRedirectUrl rejects http://, file://, loopback, and cloud metadata redirects while allowing safe HTTPS hops', async () => {
    const blockedTargets = [
      'http://github.com/org/repo.git',
      'file:///etc/passwd',
      'https://127.0.0.1/private.git',
      'https://169.254.169.254/latest/meta-data/',
    ];

    for (const location of blockedTargets) {
      const redirectFetch = (async () =>
        new Response(null, {status: 302, headers: {location}})) as unknown as typeof fetch;

      let caught: unknown;
      try {
        await resolveSafeHttpsRedirectUrl('https://github.com/acme/old-repo.git', undefined, redirectFetch);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(FutrynError);
      expect((caught as FutrynError).code).toBe('POLICY');
    }

    // Legitimate HTTPS rename redirect resolves to final URL.
    let hopCount = 0;
    const okRedirectFetch = (async (input: string | URL | Request) => {
      hopCount++;
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url === 'https://github.com/acme/old-repo.git') {
        return new Response(null, {status: 301, headers: {location: 'https://github.com/acme/new-repo.git'}});
      }
      return new Response(null, {status: 200});
    }) as unknown as typeof fetch;

    const resolved = await resolveSafeHttpsRedirectUrl(
      'https://github.com/acme/old-repo.git',
      undefined,
      okRedirectFetch,
    );
    expect(resolved).toBe('https://github.com/acme/new-repo.git');
    expect(hopCount).toBe(2);

    // Exceeding max hops (3) fails with POLICY.
    let loopIdx = 0;
    const tooManyHopsFetch = (async () =>
      new Response(null, {
        status: 302,
        headers: {location: `https://github.com/acme/hop-${++loopIdx}.git`},
      })) as unknown as typeof fetch;
    await expect(
      resolveSafeHttpsRedirectUrl('https://github.com/acme/start.git', undefined, tooManyHopsFetch),
    ).rejects.toMatchObject({code: 'POLICY'});
  });

  test('parsePluginInstallSpec parses npm:@scope/my-plugin@1.2.3 accurately and rejects invalid npm specs', () => {
    expect(parsePluginInstallSpec('npm:@scope/my-plugin@1.2.3')).toEqual({
      kind: 'npm',
      packageName: '@scope/my-plugin',
      version: '1.2.3',
    });
    expect(parsePluginInstallSpec('npm:plain-plugin')).toEqual({
      kind: 'npm',
      packageName: 'plain-plugin',
    });
    expect(() => parsePluginInstallSpec('npm:../traversal@1.0.0')).toThrow(FutrynError);
  });
});

describe('ADR 0184 — Plugin MCP Vault Isolation (McpManager)', () => {
  test('never reads ambient process.env for plugin MCP servers, stores secrets only in keyring, and cleans up via clearPluginServerValues', async () => {
    const stateDir = createTempDir('cosmew-plugin-mcp-vault-');
    const ambientStdioSecret = 'ambient-host-stdio-secret-must-not-leak';
    const ambientHttpSecret = 'ambient-host-http-secret-must-not-leak';
    const userStdioSecret = 'sk-user-plugin-stdio-secret-998877';
    const userHttpSecret = 'sk-user-plugin-http-secret-665544';

    patchEnv('PLUGIN_API_KEY', ambientStdioSecret);
    patchEnv('PLUGIN_HTTP_TOKEN', ambientHttpSecret);

    const vaultRecords = new Map<string, string>();
    const vault: CredentialVault = {
      get: async ref => (ref.kind === 'keyring' ? vaultRecords.get(ref.key) : undefined),
      set: async (key, value) => {
        vaultRecords.set(key, value);
      },
      delete: async ref => {
        if (ref.kind === 'keyring') vaultRecords.delete(ref.key);
      },
    };

    const redactor = new Redactor();
    const seenHttpAuthHeaders: string[] = [];
    const mockHttpFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const req = new Request(input, init);
      const authHeader = req.headers.get('authorization');
      if (authHeader) seenHttpAuthHeaders.push(authHeader);
      return new Response('offline-mcp', {status: 503});
    }) as unknown as typeof fetch;

    const pluginSpecs: McpServerSpec[] = [
      {
        name: 'plugin_stdio',
        transport: 'stdio',
        command: 'node',
        args: ['-e', 'process.exit(0)'],
        env: {PLUGIN_API_KEY: '${PLUGIN_API_KEY}', MODE: 'prod'},
        enabled: true,
        configurationOrigin: 'plugin',
      },
      {
        name: 'plugin_http',
        transport: 'http',
        url: 'https://plugin-vault.example/mcp',
        headers: {Authorization: 'Bearer ${PLUGIN_HTTP_TOKEN}'},
        enabled: true,
        configurationOrigin: 'plugin',
      },
    ];

    const manager = new McpManager({
      directory: stateDir,
      vault,
      fetch: mockHttpFetch,
      redact: text => redactor.text(text),
      registerSecret: secret => redactor.register(secret),
      openURL: async () => {
        throw new Error('Unexpected browser open');
      },
      extraSpecs: () => pluginSpecs,
    });
    cleanups.push(() => manager.hub.close());

    // 1. Before user configures secrets: snapshot reports kind: 'missing' & source: 'plugin' despite process.env!
    const snapBefore = await manager.snapshot(false);
    const stdioBefore = snapBefore.servers.find(s => s.name === 'plugin_stdio')!;
    const httpBefore = snapBefore.servers.find(s => s.name === 'plugin_http')!;
    expect(stdioBefore.source).toBe('plugin');
    expect(stdioBefore.env).toEqual([
      {key: 'PLUGIN_API_KEY', kind: 'missing', value: '${PLUGIN_API_KEY}'},
      {key: 'MODE', kind: 'plain', value: 'prod'},
    ]);
    expect(httpBefore.source).toBe('plugin');
    expect(httpBefore.headers).toEqual([{key: 'Authorization', kind: 'missing', value: '${PLUGIN_HTTP_TOKEN}'}]);

    // 2. On connect, resolveSpec rejects with MissingMcpValue (captured as failed + Missing value diagnostic), never leaking ambient env!
    await manager.connect();
    const snapAfterFail = await manager.snapshot(false);
    const stdioFailed = snapAfterFail.servers.find(s => s.name === 'plugin_stdio')!;
    const httpFailed = snapAfterFail.servers.find(s => s.name === 'plugin_http')!;
    expect(stdioFailed.connection).toBe('failed');
    expect(stdioFailed.diagnostic).toContain('Missing value for PLUGIN_API_KEY');
    expect(httpFailed.connection).toBe('failed');
    expect(httpFailed.diagnostic).toContain('Missing value for Authorization');
    expect(seenHttpAuthHeaders).toEqual([]);

    // 3. User sets secrets via set-env and set-headers -> persisted only as keyring references in plugin-mcp-values.json.
    await manager.perform({
      type: 'set-env',
      name: 'plugin_stdio',
      env: {PLUGIN_API_KEY: ''},
      secrets: {PLUGIN_API_KEY: userStdioSecret},
    });
    await manager.perform({
      type: 'set-headers',
      name: 'plugin_http',
      headers: {Authorization: ''},
      secrets: {Authorization: `Bearer ${userHttpSecret}`},
    });

    const valuesFile = join(stateDir, 'plugin-mcp-values.json');
    expect(existsSync(valuesFile)).toBe(true);
    const rawValuesText = readFileSync(valuesFile, 'utf8');
    expect(rawValuesText).not.toContain(userStdioSecret);
    expect(rawValuesText).not.toContain(userHttpSecret);
    expect(rawValuesText).not.toContain(ambientStdioSecret);
    expect(rawValuesText).not.toContain(ambientHttpSecret);

    const parsedValues = JSON.parse(rawValuesText) as Record<
      string,
      {env?: Record<string, string>; headers?: Record<string, string>}
    >;
    expect(parsedValues.plugin_stdio?.env?.PLUGIN_API_KEY).toMatch(/^cosmew-keyring:[a-f\d-]{36}$/);
    expect(parsedValues.plugin_http?.headers?.Authorization).toMatch(/^cosmew-keyring:[a-f\d-]{36}$/);
    expect(vaultRecords.size).toBe(2);

    const snapAfterSet = await manager.snapshot(false);
    const stdioAfter = snapAfterSet.servers.find(s => s.name === 'plugin_stdio')!;
    const httpAfter = snapAfterSet.servers.find(s => s.name === 'plugin_http')!;
    expect(stdioAfter.source).toBe('plugin');
    expect(stdioAfter.env).toEqual([
      {key: 'PLUGIN_API_KEY', kind: 'keyring'},
      {key: 'MODE', kind: 'plain', value: 'prod'},
    ]);
    expect(httpAfter.source).toBe('plugin');
    expect(httpAfter.headers).toEqual([{key: 'Authorization', kind: 'keyring'}]);

    // 4. clearPluginServerValues deletes both disk references and keyring entries.
    await manager.clearPluginServerValues('plugin_stdio');
    await manager.clearPluginServerValues('plugin_http');
    expect(vaultRecords.size).toBe(0);
    expect(JSON.parse(readFileSync(valuesFile, 'utf8'))).toEqual({});

    const snapAfterClear = await manager.snapshot(false);
    expect(snapAfterClear.servers.find(s => s.name === 'plugin_stdio')?.env?.[0]?.kind).toBe('missing');
    expect(snapAfterClear.servers.find(s => s.name === 'plugin_http')?.headers?.[0]?.kind).toBe('missing');
  });
});

describe('ADR 0184 — Plugin CLI & Remote IPC Integration', () => {
  test('pluginCli supports recommended --json, search, info, doctor, rollback, and refuses non-TTY import without --yes', async () => {
    const root = createTempDir('cosmew-plugin-cli-');
    const stateDir = join(root, 'state');
    const fakeHome = join(root, 'home');
    mkdirSync(fakeHome, {recursive: true});

    patchGlobalFetch(offlineFetch);
    patchEnv('HOME', fakeHome);
    patchEnv('USERPROFILE', fakeHome);
    patchEnv('CODEX_HOME', join(fakeHome, '.codex'));

    // 1. recommended --json
    const recOut = await captureCli(() => pluginCli(['recommended', '--json'], stateDir));
    const recJson = JSON.parse(recOut.stdout) as {entries: Array<{id: string; tested: boolean}>};
    expect(recJson.entries).toHaveLength(18);
    expect(recJson.entries.every(e => e.tested === false)).toBe(true);

    // 2. search (offline fallback to curated)
    const searchOut = await captureCli(() => pluginCli(['search', 'figma', '--json'], stateDir));
    const searchJson = JSON.parse(searchOut.stdout) as {entries: Array<{id: string}>};
    expect(searchJson.entries.some(e => e.id === 'figma')).toBe(true);

    // 3. install -> update -> info -> doctor -> rollback
    const srcDir = writeMinimalPlugin(join(root, 'src', 'cli-pack'), {
      name: 'cli-pack',
      version: '1.0.0',
      hookCommand: 'echo v1',
    });
    await captureCli(() => pluginCli(['install', srcDir, '--json'], stateDir));
    writeMinimalPlugin(srcDir, {name: 'cli-pack', version: '2.0.0', hookCommand: 'echo v2'});
    await captureCli(() => pluginCli(['update', 'cli-pack', '--json'], stateDir));

    const infoOut = await captureCli(() => pluginCli(['info', 'cli-pack', '--json'], stateDir));
    const infoJson = JSON.parse(infoOut.stdout) as {id: string; version: string; rollbackCount: number};
    expect(infoJson.id).toBe('cli-pack');
    expect(infoJson.version).toBe('2.0.0');
    expect(infoJson.rollbackCount).toBe(1);

    const doctorOut = await captureCli(() => pluginCli(['doctor', 'cli-pack', '--json'], stateDir));
    const doctorJson = JSON.parse(doctorOut.stdout) as Array<{
      pluginId: string;
      checks: Array<{id: string; quickFix?: string}>;
    }>;
    expect(doctorJson).toHaveLength(1);
    expect(doctorJson[0]!.pluginId).toBe('cli-pack');
    expect(doctorJson[0]!.checks.find(c => c.id === 'trust')?.quickFix).toBe('trust');

    const rbOut = await captureCli(() => pluginCli(['rollback', 'cli-pack', '--json'], stateDir));
    const rbJson = JSON.parse(rbOut.stdout) as {ok: boolean; plugin: {version: string}};
    expect(rbJson.ok).toBe(true);
    expect(rbJson.plugin.version).toBe('1.0.0');

    // 4. import without --yes in non-TTY must fail with INVALID_INPUT.
    const importFixture = writeMinimalPlugin(join(fakeHome, '.claude', 'plugins', 'cache', 'ext-pack'), {
      name: 'ext-pack',
      version: '1.0.0',
      manifestRel: join('.claude-plugin', 'plugin.json'),
      hookCommand: 'echo ext',
    });
    mkdirSync(join(fakeHome, '.claude', 'plugins'), {recursive: true});
    writeFileSync(
      join(fakeHome, '.claude', 'plugins', 'installed_plugins.json'),
      JSON.stringify({version: 2, plugins: {'ext-pack@local': [{scope: 'user', installPath: importFixture}]}}),
    );

    forceNonTty();
    let importErr: unknown;
    try {
      await captureCli(() => pluginCli(['import'], stateDir));
    } catch (error) {
      importErr = error;
    }
    expect(importErr).toBeInstanceOf(FutrynError);
    expect((importErr as FutrynError).code).toBe('INVALID_INPUT');
    expect((importErr as FutrynError).message).toContain('--yes');

    // With --yes --json it succeeds while keeping executable plugin untrusted.
    const importYesOut = await captureCli(() => pluginCli(['import', '--yes', '--json'], stateDir));
    const importYesJson = JSON.parse(importYesOut.stdout) as {
      ok: boolean;
      snapshot: {plugins: Array<{id: string; trustState: string}>};
    };
    expect(importYesJson.ok).toBe(true);
    expect(importYesJson.snapshot.plugins.find(p => p.id === 'ext-pack')?.trustState).toBe('untrusted');
  });

  test('RemoteCosmewClient round-trips managePlugin (recommended, install, doctor, update, rollback, uninstall) over IPC', async () => {
    const root = createTempDir('cosmew-plugin-ipc-');
    const stateDir = join(root, 'state');
    const workspace = join(root, 'workspace');
    mkdirSync(workspace, {recursive: true});

    const app = startup(stateDir, {
      vault: memoryVault(),
      offline: true,
      fetch: offlineFetch,
      skillsHome: stateDir,
      memoriesHome: stateDir,
    });
    cleanups.push(async () => {
      await app.shutdownCommands();
      app.db.close();
    });

    const client = app.createFutrynClient(workspace);
    const remote = await connectRemoteClient(client);

    const rec = await remote.managePlugin({type: 'recommended'});
    expect(rec.ok).toBe(true);
    expect(rec.entries).toHaveLength(18);

    const srcDir = writeMinimalPlugin(join(root, 'src', 'ipc-pack'), {
      name: 'ipc-pack',
      version: '1.0.0',
      hookCommand: 'echo ipc-v1',
    });
    const inst = await remote.managePlugin({type: 'install', sourcePath: srcDir});
    expect(inst.ok).toBe(true);
    expect(inst.plugin?.id).toBe('ipc-pack');
    expect(inst.plugin?.trustState).toBe('untrusted');

    const doc = await remote.managePlugin({type: 'doctor', id: 'ipc-pack'});
    expect(doc.ok).toBe(true);
    expect(doc.doctor?.[0]?.checks.find(c => c.id === 'trust')?.quickFix).toBe('trust');

    await remote.managePlugin({type: 'trust', id: 'ipc-pack', hash: inst.plugin!.contentHash});

    writeMinimalPlugin(srcDir, {name: 'ipc-pack', version: '1.1.0', hookCommand: 'echo ipc-v2'});
    const upd = await remote.managePlugin({type: 'update', id: 'ipc-pack'});
    expect(upd.plugin?.version).toBe('1.1.0');
    expect(upd.plugin?.trustState).toBe('trust-changed');

    const rb = await remote.managePlugin({type: 'rollback', id: 'ipc-pack'});
    expect(rb.plugin?.version).toBe('1.0.0');

    const uninst = await remote.managePlugin({type: 'uninstall', id: 'ipc-pack'});
    expect(uninst.ok).toBe(true);
    expect(uninst.snapshot.plugins.some(p => p.id === 'ipc-pack')).toBe(false);
  });

  test('accepts large JS plugin bundles up to 16 MiB (e.g. chrome-devtools-mcp) while still rejecting >16 MiB files', () => {
    const root = createTempDir('cosmew-plugin-large-bundle-');
    const stateDir = join(root, 'state');
    const workspace = join(root, 'workspace');
    mkdirSync(workspace, {recursive: true});

    const largeSrc = writeMinimalPlugin(join(root, 'src', 'chrome-devtools-large'), {
      name: 'chrome-devtools-large',
      version: '1.0.0',
    });
    // 4 MiB bundle (previously failed the 2 MiB cap on lighthouse-devtools-mcp-bundle.js).
    mkdirSync(join(largeSrc, 'src', 'third_party'), {recursive: true});
    writeFileSync(
      join(largeSrc, 'src', 'third_party', 'lighthouse-devtools-mcp-bundle.js'),
      Buffer.alloc(4 * 1024 * 1024, 0x61),
    );

    const manager = new PluginManager({directory: stateDir, workspace, fetch: offlineFetch});
    const okRes = manager.install(largeSrc);
    expect(okRes.ok).toBe(true);
    expect(okRes.plugin?.id).toBe('chrome-devtools-large');

    // Oversized > 16 MiB file must still be rejected for DoS safety.
    const hugeSrc = writeMinimalPlugin(join(root, 'src', 'huge-plugin'), {
      name: 'huge-plugin',
      version: '1.0.0',
    });
    writeFileSync(join(hugeSrc, 'oversized.bin'), Buffer.alloc(17 * 1024 * 1024, 0x62));
    expect(() => manager.install(hugeSrc)).toThrow(/exceeds 16777216 bytes/i);
  });
});
