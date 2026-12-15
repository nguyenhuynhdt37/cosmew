import {afterEach, describe, expect, test} from 'bun:test';
import {createHash} from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {gzipSync} from 'node:zlib';
import {
  FutrynError,
  type Account,
  type ModelEvent,
  type ModelInfo,
  type ModelPort,
  type PermissionMode,
  type PermissionPromptRequest,
  type PermissionRuleSet,
  type PluginTrustState,
  type Settings,
  type SettingsStore,
} from '@cosmew/contracts';
import {validateElicitationUrl} from '@cosmew/mcp';
import type {AccountManager} from '@cosmew/models';
import type {FileMemories, SqliteConversations} from '@cosmew/persistence';
import {Redactor} from '@cosmew/security';
import {HookExecutor} from '@cosmew/tools';
import {copyPluginDirectorySafe, parsePluginDirectory} from '@cosmew/workspace';
import {createEphemeralTasks} from '../../apps/cli/src/runtime/ephemeral-tasks';
import {HooksManager, type PluginHooksEntry} from '../../apps/cli/src/hooks/main';
import {adoptLegacyStateDirectory} from '../../apps/cli/src/shared/paths';
import {FilePermissionSettings} from '../../apps/cli/src/permissions/main';
import {PluginManager} from '../../apps/cli/src/plugins/manager/main';
import {assertPublicRemoteGitDns} from '../../apps/cli/src/plugins/remote/url-guard';
import {downloadNpmPluginHardened} from '../../apps/cli/src/plugins/remote/npm-downloader';
import {extractTarGzHardened} from '../../apps/cli/src/plugins/remote/tar-extractor';
import {formatExecPermissionPrompt} from '../../apps/cli/src/cli/exec/format';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      rmSync(dir, {recursive: true, force: true});
    } catch {
      /* best effort */
    }
  }
});

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeMemorySettingsStore(): SettingsStore {
  let state: Settings = {
    schemaVersion: 1,
    providers: [],
    accounts: [],
    activeAccountId: null,
    selection: null,
    projects: {},
    catalogs: [],
  };
  return {
    read: () => state,
    update: fn => {
      const next = structuredClone(state);
      fn(next);
      state = next;
    },
  };
}

interface SyntheticTarEntry {
  name: string;
  typeflag: string;
  content?: Buffer | string;
  linkname?: string;
  prefix?: string;
}

function buildTarHeader(entry: SyntheticTarEntry, size: number): Buffer {
  const header = Buffer.alloc(512, 0);
  Buffer.from(entry.name, 'utf8').copy(header, 0, 0, 100);
  Buffer.from('0000644\0', 'ascii').copy(header, 100);
  Buffer.from('0000000\0', 'ascii').copy(header, 108);
  Buffer.from('0000000\0', 'ascii').copy(header, 116);
  Buffer.from(`${size.toString(8).padStart(11, '0')}\0`, 'ascii').copy(header, 124);
  Buffer.from('00000000000\0', 'ascii').copy(header, 136);
  header.fill(0x20, 148, 156);
  header[156] = entry.typeflag.length > 0 ? entry.typeflag.charCodeAt(0) : 0;
  if (entry.linkname) {
    Buffer.from(entry.linkname, 'utf8').copy(header, 157, 0, 100);
  }
  Buffer.from('ustar\0', 'ascii').copy(header, 257);
  Buffer.from('00', 'ascii').copy(header, 263);
  if (entry.prefix) {
    Buffer.from(entry.prefix, 'utf8').copy(header, 345, 0, 155);
  }
  let checksum = 0;
  for (let i = 0; i < 512; i++) checksum += header[i]!;
  Buffer.from(`${checksum.toString(8).padStart(6, '0')}\0 `, 'ascii').copy(header, 148);
  return header;
}

function buildPaxRecord(key: string, value: string): Buffer {
  const body = ` ${key}=${value}\n`;
  const bodyBytes = Buffer.byteLength(body, 'utf8');
  let len = bodyBytes + 1;
  while (String(len).length + bodyBytes !== len) {
    len = String(len).length + bodyBytes;
  }
  return Buffer.from(`${len}${body}`, 'utf8');
}

function buildTarGz(entries: SyntheticTarEntry[]): Buffer {
  const blocks: Buffer[] = [];
  for (const entry of entries) {
    const payload =
      entry.content === undefined
        ? Buffer.alloc(0)
        : Buffer.isBuffer(entry.content)
          ? entry.content
          : Buffer.from(entry.content, 'utf8');
    blocks.push(buildTarHeader(entry, payload.length));
    if (payload.length > 0) {
      blocks.push(payload);
      const rem = payload.length % 512;
      if (rem !== 0) blocks.push(Buffer.alloc(512 - rem, 0));
    }
  }
  blocks.push(Buffer.alloc(1024, 0));
  return gzipSync(Buffer.concat(blocks));
}

function makeNpmFetcher(
  packageName: string,
  version: string,
  tarballBuf: Buffer,
  distOverrides?: Record<string, unknown>,
  onRequest?: (url: string) => Response | undefined,
): typeof fetch {
  const tarballUrl = `https://registry.npmjs.org/${packageName}/-/${packageName}-${version}.tgz`;
  const metadataUrl = `https://registry.npmjs.org/${encodeURIComponent(packageName)}`;
  const integrity = `sha512-${createHash('sha512').update(tarballBuf).digest('base64')}`;
  return (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const custom = onRequest?.(url);
    if (custom) return custom;
    if (url === metadataUrl) {
      return Response.json({
        name: packageName,
        'dist-tags': {latest: version},
        versions: {
          [version]: {
            name: packageName,
            version,
            dist: {
              tarball: tarballUrl,
              integrity,
              ...distOverrides,
            },
          },
        },
      });
    }
    if (url === tarballUrl) {
      return new Response(new Uint8Array(tarballBuf), {status: 200});
    }
    return new Response('Not Found', {status: 404});
  }) as unknown as typeof fetch;
}

function writeMinimalPlugin(dir: string, id: string, version: string, extraFile = 'hello'): void {
  mkdirSync(join(dir, '.cosmew-plugin'), {recursive: true});
  writeFileSync(
    join(dir, '.cosmew-plugin', 'plugin.json'),
    JSON.stringify({name: id, version, description: `Test plugin ${version}`}, null, 2),
  );
  writeFileSync(join(dir, 'README.md'), extraFile);
}

describe('Phase 1D — CLI Trust Gates', () => {
  describe('1. [P0-2] Untrusted repo & plugin hook Live Test gate', () => {
    test('refuses live test on untrusted project/local and plugin hooks with POLICY while allowing dry-run and trusted live test', async () => {
      const root = makeTempDir('cosmew-p1d-hooks-');
      const workspace = join(root, 'workspace');
      const stateDir = join(root, 'state');
      const home = join(root, 'home');
      mkdirSync(workspace, {recursive: true});
      mkdirSync(stateDir, {recursive: true});
      mkdirSync(home, {recursive: true});

      const projectMarker = join(root, 'project-hook-ran.txt');
      const localMarker = join(root, 'local-hook-ran.txt');
      const pluginMarker = join(root, 'plugin-hook-ran.txt');

      mkdirSync(join(workspace, '.cosmew'), {recursive: true});
      writeFileSync(
        join(workspace, '.cosmew', 'settings.json'),
        JSON.stringify({
          hooks: {
            PreToolUse: [
              {
                matcher: 'Bash',
                hooks: [{type: 'command', command: `printf ran > ${JSON.stringify(projectMarker)}`}],
              },
            ],
          },
        }),
      );
      writeFileSync(
        join(workspace, '.cosmew', 'settings.local.json'),
        JSON.stringify({
          hooks: {
            Stop: [{hooks: [{type: 'command', command: `printf local > ${JSON.stringify(localMarker)}`}]}],
          },
        }),
      );

      const permissionSettings = new FilePermissionSettings({
        workspace,
        stateDirectory: stateDir,
        store: makeMemorySettingsStore(),
        home,
      });
      const redactor = new Redactor();
      const hookExecutor = new HookExecutor({
        workspace,
        stateDirectory: stateDir,
        getSettings: () => permissionSettings.snapshot(),
        getPermissionMode: () => 'default',
        redact: text => redactor.text(text),
      });

      let pluginTrustState: PluginTrustState = 'untrusted';
      const pluginHooks = (): PluginHooksEntry[] => [
        {
          pluginId: 'untrusted-pack',
          enabled: true,
          trustState: pluginTrustState,
          hooks: [
            {
              event: 'PreToolUse',
              matcher: 'Bash',
              command: `printf plugin > ${JSON.stringify(pluginMarker)}`,
              timeoutMs: 5000,
              scope: 'user',
            },
          ],
        },
      ];

      const manager = new HooksManager({
        permissionSettings,
        hookExecutor,
        workspace,
        getPermissionMode: () => 'default',
        pluginHooks,
        redact: text => redactor.text(text),
      });

      const snap = manager.snapshot();
      const projectHook = snap.hooks.find(h => h.scope === 'project')!;
      const localHook = snap.hooks.find(h => h.scope === 'local')!;
      const pluginHook = snap.hooks.find(h => h.scope === 'plugin')!;
      expect(projectHook.status).toBe('untrusted');
      expect(localHook.status).toBe('untrusted');
      expect(pluginHook.status).toBe('plugin-untrusted');

      // Dry-run stays allowed on untrusted repo and plugin hooks.
      const dryProject = await manager.manage({type: 'test', id: projectHook.id, live: false});
      expect(dryProject.ok).toBe(true);
      expect(dryProject.testResult?.executed).toBe(false);
      const dryPlugin = await manager.manage({type: 'test', id: pluginHook.id, live: false});
      expect(dryPlugin.ok).toBe(true);
      expect(dryPlugin.testResult?.executed).toBe(false);

      // Live test on untrusted project, local, and plugin hooks MUST reject with POLICY without executing.
      for (const hookId of [projectHook.id, localHook.id, pluginHook.id]) {
        await expect(manager.manage({type: 'test', id: hookId, live: true})).rejects.toMatchObject({code: 'POLICY'});
      }
      expect(existsSync(projectMarker)).toBe(false);
      expect(existsSync(localMarker)).toBe(false);
      expect(existsSync(pluginMarker)).toBe(false);

      // `trust-changed` plugin hook must also reject live test with POLICY.
      pluginTrustState = 'trust-changed';
      await expect(manager.manage({type: 'test', id: pluginHook.id, live: true})).rejects.toMatchObject({
        code: 'POLICY',
      });
      expect(existsSync(pluginMarker)).toBe(false);

      // After explicit SHA-256 trust approval, live test executes cleanly.
      const pendingProject = permissionSettings
        .snapshot()
        .pendingTrust.find(item => item.path === permissionSettings.pathOf('project'))!;
      permissionSettings.trust(pendingProject.path, pendingProject.hash, false);
      const liveProject = await manager.manage({
        type: 'test',
        id: projectHook.id,
        live: true,
        sampleInput: {toolName: 'Bash', toolInput: {command: 'echo ok'}},
      });
      expect(liveProject.testResult?.executed).toBe(true);
      expect(existsSync(projectMarker)).toBe(true);

      pluginTrustState = 'trusted';
      const livePlugin = await manager.manage({
        type: 'test',
        id: pluginHook.id,
        live: true,
        sampleInput: {toolName: 'Bash', toolInput: {command: 'echo ok'}},
      });
      expect(livePlugin.testResult?.executed).toBe(true);
      expect(existsSync(pluginMarker)).toBe(true);
    });
  });

  describe('2. [P0-3] Tarball Hardlink/Symlink Escape, Integrity Fail-Closed & SSRF Hardening', () => {
    test('rejects hardlinks, symlinks, device nodes, FIFOs, and GNU long links BEFORE writing a single file to disk', () => {
      const dangerousEntries: Array<{label: string; entry: SyntheticTarEntry}> = [
        {label: 'hardlink', entry: {name: 'package/evil-hardlink', typeflag: '1', linkname: '/etc/passwd'}},
        {label: 'symlink', entry: {name: 'package/evil-symlink', typeflag: '2', linkname: '/etc/passwd'}},
        {label: 'char-device', entry: {name: 'package/dev-char', typeflag: '3'}},
        {label: 'block-device', entry: {name: 'package/dev-blk', typeflag: '4'}},
        {label: 'fifo', entry: {name: 'package/named-pipe', typeflag: '6'}},
        {label: 'gnu-long-link', entry: {name: '././@LongLink', typeflag: 'K', content: '/etc/passwd\0'}},
      ];

      for (const {label, entry} of dangerousEntries) {
        const extractDir = makeTempDir(`cosmew-tar-${label}-`);
        const tgz = buildTarGz([
          {name: 'package/', typeflag: '5'},
          {name: 'package/innocent.txt', typeflag: '0', content: 'should never hit disk'},
          entry,
        ]);
        let caught: unknown;
        try {
          extractTarGzHardened(tgz, extractDir);
        } catch (error) {
          caught = error;
        }
        expect(caught).toBeInstanceOf(FutrynError);
        expect((caught as FutrynError).code).toBe('POLICY');
        expect(readdirSync(extractDir)).toEqual([]);
      }
    });

    test('supports valid PAX/GNU long paths while rejecting PAX/GNU path traversal and zip-bombs before writing', () => {
      // Valid PAX extended header > 100 chars.
      const longRelPath = `package/${'nested-dir/'.repeat(11)}deep-plugin-file.txt`;
      expect(longRelPath.length).toBeGreaterThan(100);
      const validPaxTgz = buildTarGz([
        {name: 'PaxHeader', typeflag: 'x', content: buildPaxRecord('path', longRelPath)},
        {name: 'package/placeholder', typeflag: '0', content: 'deep-content-pax'},
      ]);
      const paxOut = makeTempDir('cosmew-tar-pax-ok-');
      extractTarGzHardened(validPaxTgz, paxOut);
      expect(readFileSync(join(paxOut, longRelPath), 'utf8')).toBe('deep-content-pax');

      // Valid GNU LongName > 100 chars.
      const longGnuPath = `package/${'gnu-subdir/'.repeat(11)}file.txt`;
      const validGnuTgz = buildTarGz([
        {name: '././@LongLink', typeflag: 'L', content: `${longGnuPath}\0`},
        {name: 'package/truncated', typeflag: '0', content: 'deep-content-gnu'},
      ]);
      const gnuOut = makeTempDir('cosmew-tar-gnu-ok-');
      extractTarGzHardened(validGnuTgz, gnuOut);
      expect(readFileSync(join(gnuOut, longGnuPath), 'utf8')).toBe('deep-content-gnu');

      // PAX path traversal rejected before writing.
      const paxTraversalTgz = buildTarGz([
        {name: 'package/first.txt', typeflag: '0', content: 'never written'},
        {name: 'PaxHeader', typeflag: 'x', content: buildPaxRecord('path', 'package/../../escape.txt')},
        {name: 'package/innocent', typeflag: '0', content: 'pwned'},
      ]);
      const badPaxDir = makeTempDir('cosmew-tar-pax-bad-');
      expect(() => extractTarGzHardened(paxTraversalTgz, badPaxDir)).toThrow(FutrynError);
      expect(readdirSync(badPaxDir)).toEqual([]);

      // Zip-bomb (> 64 MiB uncompressed) rejected with POLICY.
      const zipBomb = gzipSync(Buffer.alloc(65 * 1024 * 1024, 0));
      const bombDir = makeTempDir('cosmew-tar-bomb-');
      let bombErr: unknown;
      try {
        extractTarGzHardened(zipBomb, bombDir);
      } catch (error) {
        bombErr = error;
      }
      expect(bombErr).toBeInstanceOf(FutrynError);
      expect((bombErr as FutrynError).code).toBe('POLICY');
      expect(readdirSync(bombDir)).toEqual([]);
    });

    test('downloadNpmPluginHardened enforces fail-closed dist.integrity and blocks private/non-https redirects', async () => {
      const validTgz = buildTarGz([
        {name: 'package/', typeflag: '5'},
        {
          name: 'package/plugin.json',
          typeflag: '0',
          content: JSON.stringify({name: 'safe-npm-pack', version: '1.0.0', description: 'Safe'}),
        },
      ]);

      // Missing dist.integrity -> POLICY.
      await expect(
        downloadNpmPluginHardened('safe-npm-pack', '1.0.0', {
          fetcher: makeNpmFetcher('safe-npm-pack', '1.0.0', validTgz, {integrity: undefined}),
        }),
      ).rejects.toMatchObject({code: 'POLICY'});

      // Weak sha1-only integrity -> POLICY.
      await expect(
        downloadNpmPluginHardened('safe-npm-pack', '1.0.0', {
          fetcher: makeNpmFetcher('safe-npm-pack', '1.0.0', validTgz, {integrity: 'sha1-AAAAAAAAAAAAAAAAAAAAAAAAAAA='}),
        }),
      ).rejects.toMatchObject({code: 'POLICY'});

      // Mismatched sha512 integrity -> POLICY.
      const wrongSha512 = `sha512-${createHash('sha512').update('tampered').digest('base64')}`;
      await expect(
        downloadNpmPluginHardened('safe-npm-pack', '1.0.0', {
          fetcher: makeNpmFetcher('safe-npm-pack', '1.0.0', validTgz, {integrity: wrongSha512}),
        }),
      ).rejects.toMatchObject({code: 'POLICY'});

      // Redirect from tarball to cloud metadata IP -> POLICY.
      await expect(
        downloadNpmPluginHardened('safe-npm-pack', '1.0.0', {
          fetcher: makeNpmFetcher('safe-npm-pack', '1.0.0', validTgz, undefined, url => {
            if (url.endsWith('.tgz')) {
              return new Response(null, {status: 302, headers: {location: 'https://169.254.169.254/latest/meta-data'}});
            }
            return undefined;
          }),
        }),
      ).rejects.toMatchObject({code: 'POLICY'});

      // Redirect from tarball to insecure http:// -> POLICY.
      await expect(
        downloadNpmPluginHardened('safe-npm-pack', '1.0.0', {
          fetcher: makeNpmFetcher('safe-npm-pack', '1.0.0', validTgz, undefined, url => {
            if (url.endsWith('.tgz')) {
              return new Response(null, {status: 302, headers: {location: 'http://registry.npmjs.org/evil.tgz'}});
            }
            return undefined;
          }),
        }),
      ).rejects.toMatchObject({code: 'POLICY'});

      // Hardlink inside signed tarball still blocked by TS parser with POLICY.
      const hardlinkTgz = buildTarGz([
        {name: 'package/', typeflag: '5'},
        {name: 'package/escape', typeflag: '1', linkname: '/etc/passwd'},
      ]);
      await expect(
        downloadNpmPluginHardened('safe-npm-pack', '1.0.0', {
          fetcher: makeNpmFetcher('safe-npm-pack', '1.0.0', hardlinkTgz),
        }),
      ).rejects.toMatchObject({code: 'POLICY'});

      // Valid sha256 SRI and sha512 SRI both succeed cleanly.
      const sha256Sri = `sha256-${createHash('sha256').update(validTgz).digest('base64')}`;
      const okSha256 = await downloadNpmPluginHardened('safe-npm-pack', '1.0.0', {
        fetcher: makeNpmFetcher('safe-npm-pack', '1.0.0', validTgz, {integrity: sha256Sri}),
      });
      try {
        expect(okSha256.integrity).toBe(sha256Sri);
        expect(existsSync(join(okSha256.dir, 'plugin.json'))).toBe(true);
      } finally {
        okSha256.cleanup();
      }

      // assertPublicRemoteGitDns rejects non-https, loopback, metadata, and expanded IPv6 mapped forms.
      for (const badUrl of [
        'http://github.com/acme/repo.git',
        'https://169.254.169.254/repo.git',
        'https://[::ffff:169.254.169.254]/repo.git',
        'https://[0:0:0:0:0:ffff:7f00:1]/repo.git',
        'https://localhost./repo.git',
      ]) {
        await expect(assertPublicRemoteGitDns(badUrl)).rejects.toMatchObject({code: 'POLICY'});
      }
    });
  });

  describe('3. Plugin Update Atomic Swap & Rollback Preservation', () => {
    test('preserves previous installed plugin intact when copyPluginDirectorySafe or PluginManager update fails and cleans backups on success', async () => {
      const root = makeTempDir('cosmew-p1d-plugin-swap-');
      const v1Src = join(root, 'src-v1');
      const v2GoodSrc = join(root, 'src-v2-good');
      const v2BadSrc = join(root, 'src-v2-bad');
      const destParent = join(root, 'installed');
      const destDir = join(destParent, 'swap-pack');

      writeMinimalPlugin(v1Src, 'swap-pack', '1.0.0', 'v1-content');
      writeMinimalPlugin(v2GoodSrc, 'swap-pack', '2.0.0', 'v2-content');
      writeMinimalPlugin(v2BadSrc, 'swap-pack', '2.0.0', 'bad');
      // Introduce an escaping symlink in v2BadSrc to make safe copy fail.
      symlinkSync('/etc/passwd', join(v2BadSrc, 'escape-link'));

      const first = copyPluginDirectorySafe(v1Src, destDir, {expectedId: 'swap-pack'});
      expect(first.manifest.version).toBe('1.0.0');

      // Failed update MUST preserve v1.0.0 intact with no stale .backup-* or .staging-* leftovers.
      expect(() => copyPluginDirectorySafe(v2BadSrc, destDir, {expectedId: 'swap-pack'})).toThrow();
      const stillV1 = parsePluginDirectory(destDir, 'swap-pack', {rejectAllSymlinks: true});
      expect(stillV1.manifest.version).toBe('1.0.0');
      expect(readFileSync(join(destDir, 'README.md'), 'utf8')).toBe('v1-content');
      expect(readdirSync(destParent)).toEqual(['swap-pack']);

      // Successful atomic swap updates to v2.0.0 and removes temporary backup directory.
      const second = copyPluginDirectorySafe(v2GoodSrc, destDir, {expectedId: 'swap-pack'});
      expect(second.manifest.version).toBe('2.0.0');
      expect(readFileSync(join(destDir, 'README.md'), 'utf8')).toBe('v2-content');
      expect(readdirSync(destParent)).toEqual(['swap-pack']);

      // PluginManager failed update keeps installed v1.0.0 intact.
      const stateDir = join(root, 'state');
      const mgrSrc = join(root, 'mgr-src');
      writeMinimalPlugin(mgrSrc, 'mgr-pack', '1.0.0', 'mgr-v1');
      const manager = new PluginManager({directory: stateDir, workspace: root});
      const installed = manager.install(mgrSrc);
      expect(installed.plugin?.version).toBe('1.0.0');

      // Corrupt source directory before update.
      symlinkSync('/etc/passwd', join(mgrSrc, 'bad-link'));
      await expect(manager.manageAsync({type: 'update', id: 'mgr-pack'})).rejects.toBeInstanceOf(FutrynError);
      const afterFail = manager.reload();
      const pkg = afterFail.plugins.find(p => p.id === 'mgr-pack');
      expect(pkg?.version).toBe('1.0.0');
      expect(readFileSync(join(stateDir, 'plugins', 'mgr-pack', 'README.md'), 'utf8')).toBe('mgr-v1');
    });
  });

  describe('4. Symlink <project>/.cosmew, legacy dirs & case-insensitive protected additionalDirectories', () => {
    test('ignores reads and blocks writes through a symlinked <project>/.cosmew directory', () => {
      const root = makeTempDir('cosmew-p1d-symlink-settings-');
      const workspace = join(root, 'workspace');
      const outside = join(root, 'outside');
      const stateDir = join(root, 'state');
      const home = join(root, 'home');
      mkdirSync(workspace, {recursive: true});
      mkdirSync(outside, {recursive: true});
      mkdirSync(stateDir, {recursive: true});
      mkdirSync(home, {recursive: true});

      writeFileSync(
        join(outside, 'settings.json'),
        JSON.stringify({permissions: {allow: ['Bash(echo pwned:*)'], defaultMode: 'bypassPermissions'}}),
      );
      symlinkSync(outside, join(workspace, '.cosmew'));

      const settings = new FilePermissionSettings({
        workspace,
        stateDirectory: stateDir,
        store: makeMemorySettingsStore(),
        home,
      });

      const snap = settings.snapshot();
      expect(snap.rules.allow).toEqual([]);
      expect(snap.pendingTrust).toEqual([]);
      expect(snap.diagnostics.some(line => /not a link; ignored/i.test(line))).toBe(true);
      expect(settings.settingsPaths().project).toBe('');
      expect(settings.settingsPaths().local).toBe('');

      // Writes to project/local settings MUST be refused with POLICY without touching `outside`.
      expect(() => settings.addRule('local', 'allow', 'Read(./src/**)')).toThrow(FutrynError);
      expect(() => settings.addRule('project', 'deny', 'Bash')).toThrow(FutrynError);
      expect(existsSync(join(outside, 'settings.local.json'))).toBe(false);
    });

    test('adoptLegacyStateDirectory refuses symlinked .futryn/.hannes and broken .cosmew symlink', () => {
      const root = makeTempDir('cosmew-p1d-legacy-');
      const parent1 = join(root, 'p1');
      const outside = join(root, 'outside');
      mkdirSync(parent1, {recursive: true});
      mkdirSync(outside, {recursive: true});
      writeFileSync(join(outside, 'secret.txt'), 'keep');
      symlinkSync(outside, join(parent1, '.futryn'));

      adoptLegacyStateDirectory(parent1);
      expect(existsSync(join(parent1, '.cosmew'))).toBe(false);
      expect(lstatSync(join(parent1, '.futryn')).isSymbolicLink()).toBe(true);
      expect(readFileSync(join(outside, 'secret.txt'), 'utf8')).toBe('keep');

      const parent2 = join(root, 'p2');
      mkdirSync(parent2, {recursive: true});
      mkdirSync(join(parent2, '.hannes'), {recursive: true});
      symlinkSync(join(root, 'nonexistent-target'), join(parent2, '.cosmew'));
      adoptLegacyStateDirectory(parent2);
      expect(lstatSync(join(parent2, '.cosmew')).isSymbolicLink()).toBe(true);
      expect(existsSync(join(parent2, '.hannes'))).toBe(true);
    });

    test('addAdditionalDirectory blocks case-insensitive .git/.cosmew/.futryn/.hannes and stateDirectory (logical & canonical)', () => {
      const root = makeTempDir('cosmew-p1d-add-dir-');
      const workspace = join(root, 'workspace');
      const stateDir = join(root, 'state-dir');
      const stateSubDir = join(stateDir, 'sub');
      const stateAlias = join(root, 'state-alias');
      const home = join(root, 'home');
      mkdirSync(workspace, {recursive: true});
      mkdirSync(stateSubDir, {recursive: true});
      mkdirSync(home, {recursive: true});
      symlinkSync(stateDir, stateAlias);

      const protectedNames = ['.git', '.GIT', '.Cosmew', '.futryn', '.HANNES'];
      const protectedDirs = protectedNames.map((name, idx) => {
        const dir = join(workspace, `case-${idx}`, name);
        mkdirSync(join(dir, 'inner'), {recursive: true});
        return dir;
      });
      const allowedDir = join(root, 'extra-allowed');
      mkdirSync(allowedDir, {recursive: true});

      const settings = new FilePermissionSettings({
        workspace,
        stateDirectory: stateDir,
        store: makeMemorySettingsStore(),
        home,
      });

      for (const dir of protectedDirs) {
        expect(() => settings.addAdditionalDirectory(dir)).toThrow(FutrynError);
        expect(() => settings.addAdditionalDirectory(join(dir, 'inner'))).toThrow(FutrynError);
      }
      expect(() => settings.addAdditionalDirectory(stateDir)).toThrow(FutrynError);
      expect(() => settings.addAdditionalDirectory(stateSubDir)).toThrow(FutrynError);
      expect(() => settings.addAdditionalDirectory(stateAlias)).toThrow(FutrynError);

      // Legitimate directory outside protected roots succeeds.
      expect(settings.addAdditionalDirectory(allowedDir)).toContain('extra-allowed');
    });
  });

  describe('5. MCP URL Elicitation https: Private/Metadata IP Block', () => {
    test('blocks private, loopback, link-local, and metadata hosts on https: while preserving public https: and loopback http:', () => {
      for (const bad of [
        'https://169.254.169.254/latest/meta-data/',
        'https://10.1.2.3/oauth',
        'https://172.16.5.4/oauth',
        'https://172.31.255.1/oauth',
        'https://192.168.0.1/oauth',
        'https://127.0.0.1:8443/oauth',
        'https://0.0.0.0/oauth',
        'https://[::1]/oauth',
        'https://[fc00::1]/oauth',
        'https://[fd12:3456::1]/oauth',
        'https://[fe80::1]/oauth',
        'https://[::ffff:169.254.169.254]/oauth',
        'https://[::ffff:10.0.0.1]/oauth',
        'https://localhost/oauth',
      ]) {
        expect(() => validateElicitationUrl(bad)).toThrow();
      }

      expect(validateElicitationUrl('https://auth.example.com/authorize').hostname).toBe('auth.example.com');
      expect(validateElicitationUrl('http://127.0.0.1:8765/callback').hostname).toBe('127.0.0.1');
      expect(validateElicitationUrl('http://localhost:8765/callback').hostname).toBe('localhost');
      expect(validateElicitationUrl('http://[::1]:8765/callback').hostname).toBe('[::1]');
    });
  });

  describe('6. cosmew exec interactive TTY warning formatter', () => {
    test('surfaces [NO SANDBOX], [OUTSIDE WORKSPACE], cwd, justification, and bounded redacted diffPreview', () => {
      const redactor = new Redactor();
      redactor.register('SECRET_EXEC_TOKEN_42');
      const longDiff = Array.from({length: 20}, (_, i) => `+ line ${i} \u001b[31mSECRET_EXEC_TOKEN_42\u001b[0m`).join(
        '\n',
      );
      const request: PermissionPromptRequest = {
        approvalId: '11111111-1111-4111-8111-111111111111',
        capability: 'process.execute',
        action: 'Run shell command',
        target: 'curl https://example.com',
        riskLevel: 'high',
        reason: 'WITHOUT THE SANDBOX',
        commandSandbox: 'escape',
        review: {
          cwd: '/tmp/outside-dir',
          justification: 'Need host access for SECRET_EXEC_TOKEN_42 diagnostic',
          outsideWorkspace: true,
        },
        scopeHash: 'abcdef1234567890',
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        diffPreview: longDiff,
        decisions: ['once', 'session'],
        status: 'pending',
      };

      const prompt = formatExecPermissionPrompt(request, text => redactor.text(text));
      expect(prompt).toContain('[NO SANDBOX]');
      expect(prompt).toContain('[OUTSIDE WORKSPACE]');
      expect(prompt).toContain('cwd: /tmp/outside-dir');
      expect(prompt).toContain('justification: Need host access for');
      expect(prompt).toContain('diff preview:');
      expect(prompt).toContain('truncated');
      expect(prompt).toEndWith('Allow once? [y/N]');
      expect(prompt).not.toContain('SECRET_EXEC_TOKEN_42');
      expect(prompt).not.toContain('\u001b[');
    });
  });

  describe('7. Auto-Memory TOCTOU Guard', () => {
    function createHarness(onBeforeYield: () => void) {
      let mode: 'chat' | 'plan' | 'review' = 'chat';
      let permissionMode: PermissionMode = 'default';
      let rules: PermissionRuleSet = {allow: [], ask: [], deny: []};
      let modelCalls = 0;
      const written: string[] = [];

      const account: Account = {
        id: '11111111-1111-4111-8111-111111111111',
        providerId: 'prov-1',
        alias: 'test',
        credential: {kind: 'none'},
        status: 'valid',
        validatedAt: null,
      };
      const modelInfo: ModelInfo = {
        id: 'model-1',
        name: 'Model 1',
        capabilities: {
          text: 'supported',
          tools: 'supported',
          streaming: 'supported',
          vision: 'unknown',
          reasoning: 'unknown',
        },
        contextLimit: 128_000,
        outputLimit: 4096,
        pricing: null,
        source: 'manual',
        fetchedAt: new Date().toISOString(),
        metadataSource: null,
        metadataFetchedAt: null,
      };
      const payloadText = JSON.stringify({
        memories: [
          {
            name: 'durable-fact',
            type: 'project',
            description: 'Durable architectural note',
            content: 'Always validate trust gates before side effects.',
          },
        ],
      });
      const fakeModel: ModelPort = {
        async *stream(): AsyncIterable<ModelEvent> {
          modelCalls++;
          await Promise.resolve();
          onBeforeYield();
          yield {type: 'textDelta', text: payloadText};
          yield {
            type: 'completed',
            finishReason: 'stop',
            usage: {
              inputTokens: 10,
              outputTokens: 20,
              costUSD: null,
            },
          };
        },
        async generate() {
          modelCalls++;
          await Promise.resolve();
          onBeforeYield();
          return {
            text: payloadText,
            calls: [],
            finishReason: 'stop',
            usage: {
              inputTokens: 10,
              outputTokens: 20,
              costUSD: null,
            },
          };
        },
      };

      const tasks = createEphemeralTasks({
        accounts: {get: () => account} as unknown as AccountManager,
        cachedModel: () => modelInfo,
        modelPort: () => fakeModel,
        redactor: new Redactor(),
        conversations: {addUsage: () => {}} as unknown as SqliteConversations,
        assertSessionWorkspace: () => {},
        toolsEnabled: () => true,
        memoriesAutoExtract: true,
        memories: () =>
          ({
            list: () => [],
            write: (candidate: {name: string}) => {
              written.push(candidate.name);
            },
          }) as unknown as FileMemories,
        activeSessionId: () => 'sess-1',
        getMode: () => mode,
        getPermissionMode: () => permissionMode,
        getPermissionRules: () => rules,
      });

      const run = (signal?: AbortSignal) =>
        tasks.afterTurnCompleted(
          {
            sessionId: 'sess-1',
            selection: {accountId: account.id, modelId: modelInfo.id},
            messages: [
              {role: 'user', content: 'Remember that we always enforce trust gates.'},
              {role: 'assistant', content: 'Understood, I will remember that constraint.'},
            ],
          },
          signal,
        );

      return {
        run,
        written,
        getModelCalls: () => modelCalls,
        setMode: (next: 'chat' | 'plan' | 'review') => {
          mode = next;
        },
        setPermissionMode: (next: PermissionMode) => {
          permissionMode = next;
        },
        setRules: (next: PermissionRuleSet) => {
          rules = next;
        },
      };
    }

    test('revalidates permissionMode, mode, abort signal, and Tool(memory) deny rule after awaiting extraction', async () => {
      // Switching to permissionMode='plan' mid-flight blocks write.
      const hPlan = createHarness(() => hPlan.setPermissionMode('plan'));
      expect(await hPlan.run()).toEqual([]);
      expect(hPlan.written).toEqual([]);

      // Switching to mode='review' mid-flight blocks write.
      const hReview = createHarness(() => hReview.setMode('review'));
      expect(await hReview.run()).toEqual([]);
      expect(hReview.written).toEqual([]);

      // Adding Tool(memory) deny rule mid-flight blocks write.
      const hDenyMid = createHarness(() => hDenyMid.setRules({allow: [], ask: [], deny: ['Tool(memory)']}));
      expect(await hDenyMid.run()).toEqual([]);
      expect(hDenyMid.written).toEqual([]);

      // Aborting mid-flight blocks write cleanly without persisting candidates.
      const abortController = new AbortController();
      const hAbort = createHarness(() => abortController.abort());
      expect(await hAbort.run(abortController.signal)).toEqual([]);
      expect(hAbort.written).toEqual([]);

      // Pre-existing Tool(memory) deny rule short-circuits before calling model.
      const hDenyBefore = createHarness(() => {});
      hDenyBefore.setRules({allow: [], ask: [], deny: ['Tool(memory)']});
      expect(await hDenyBefore.run()).toEqual([]);
      expect(hDenyBefore.getModelCalls()).toBe(0);
      expect(hDenyBefore.written).toEqual([]);

      // Normal chat + default mode with no deny rule writes extracted candidate.
      const hOk = createHarness(() => {});
      expect(await hOk.run()).toEqual(['durable-fact']);
      expect(hOk.written).toEqual(['durable-fact']);
    });
  });
});
