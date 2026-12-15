import {lstatSync, realpathSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {FutrynError, type PermissionSettingsScope, type SettingsStore} from '@cosmew/contracts';
import {
  describeLoosening,
  emptySettingsFile,
  parseSettings,
  parseStandaloneHooksFile,
  settingsHash,
  type SettingsFile,
} from '@cosmew/security';
import {adoptLegacyStateDirectory} from '../shared/paths';
import {
  assertWritableRegularFileIfExists,
  createCosmewError,
  isFileIgnoredDiagnostic,
  isStrictChildOfCanonicalRoot,
  readSettingsFileText,
  writeSettingsFileAtomically,
} from './settings-io';

const MAX_TRUSTED_HASHES = 50;

export interface LoadedSettingsFile {
  scope: PermissionSettingsScope;
  path: string;
  exists: boolean;
  text: string;
  hash: string;
  file: SettingsFile;
  diagnostics: string[];
}

export interface SettingsFileLoaderOptions {
  workspace: string;
  stateDirectory: string;
  store: SettingsStore;
  onInvalidate: () => void;
}

/**
 * Low-level settings/hooks file loader: parent-directory symlink/escape validation, mtime/inode
 * read caching, SHA-256 repository trust state, and atomic read-modify-write persistence.
 */
export class SettingsFileLoader {
  readonly paths: Record<PermissionSettingsScope, string>;
  readonly hooksPaths: {user: string; project: string};
  private readonly cache = new Map<string, {key: string; loaded: LoadedSettingsFile}>();
  /** Content approved for this session only (`session` answer); never persisted. */
  private readonly sessionTrusted = new Set<string>();
  private readonly dirCheckCache = new Map<
    string,
    {key: string; result: {ok: true; dirKey: string} | {ok: false; reason: string}}
  >();

  constructor(private readonly options: SettingsFileLoaderOptions) {
    const projectDirectory = adoptLegacyStateDirectory(options.workspace);
    this.paths = {
      user: join(options.stateDirectory, 'settings.json'),
      project: join(projectDirectory, 'settings.json'),
      local: join(projectDirectory, 'settings.local.json'),
    };
    this.hooksPaths = {
      user: join(options.stateDirectory, 'hooks.json'),
      project: join(projectDirectory, 'hooks.json'),
    };
  }

  pathOf(scope: PermissionSettingsScope): string {
    return this.paths[scope];
  }

  cacheKeyOf(path: string): string {
    return this.cache.get(path)?.key ?? 'missing';
  }

  validateSettingsParentDirectory(
    scope: PermissionSettingsScope,
    filePath: string,
  ): {ok: true; dirKey: string} | {ok: false; reason: string} {
    if (scope === 'user') return {ok: true, dirKey: 'user'};
    const dir = dirname(filePath);
    let dirStat: ReturnType<typeof lstatSync> | undefined;
    try {
      dirStat = lstatSync(dir);
    } catch {
      this.dirCheckCache.delete(dir);
      return {ok: true, dirKey: 'dir-missing'};
    }
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      this.dirCheckCache.delete(dir);
      return {ok: false, reason: 'project .cosmew must be a regular directory, not a link; ignored'};
    }
    const workspacePath = resolve(this.options.workspace);
    let wsKey = 'missing';
    try {
      const wsStat = lstatSync(workspacePath);
      wsKey = `${wsStat.dev}:${wsStat.ino}:${wsStat.isSymbolicLink() ? 1 : 0}`;
    } catch {
      /* workspace may be synthetic in tests */
    }
    const cacheKey = `${wsKey}|${dirStat.dev}:${dirStat.ino}:${dirStat.mtimeMs}`;
    const cached = this.dirCheckCache.get(dir);
    if (cached && cached.key === cacheKey) return cached.result;

    let canonicalWorkspace = workspacePath;
    try {
      canonicalWorkspace = realpathSync.native(canonicalWorkspace);
    } catch {
      /* workspace may be synthetic in tests */
    }
    let canonicalDir: string;
    try {
      canonicalDir = realpathSync.native(dir);
    } catch {
      const result = {ok: false as const, reason: 'project .cosmew could not be resolved; ignored'};
      this.dirCheckCache.set(dir, {key: cacheKey, result});
      return result;
    }
    if (!isStrictChildOfCanonicalRoot(canonicalDir, canonicalWorkspace)) {
      const result = {ok: false as const, reason: 'project .cosmew resolves outside the workspace; ignored'};
      this.dirCheckCache.set(dir, {key: cacheKey, result});
      return result;
    }
    const result = {ok: true as const, dirKey: `${dirStat.ino}:${dirStat.mtimeMs}`};
    this.dirCheckCache.set(dir, {key: cacheKey, result});
    return result;
  }

  settingsPaths(): Readonly<Record<PermissionSettingsScope, string>> {
    const projectCheck = this.validateSettingsParentDirectory('project', this.paths.project);
    if (!projectCheck.ok) {
      return {user: this.paths.user, project: '', local: ''};
    }
    return {...this.paths};
  }

  load(scope: PermissionSettingsScope): LoadedSettingsFile {
    return this.loadWithParser(scope, this.paths[scope], text => {
      const parsed = parseSettings(text);
      return {file: parsed.settings, diagnostics: parsed.diagnostics};
    });
  }

  loadHooks(scope: 'user' | 'project'): LoadedSettingsFile {
    return this.loadWithParser(scope, this.hooksPaths[scope], text => {
      const parsed = parseStandaloneHooksFile(text);
      const file = emptySettingsFile();
      file.hooks = parsed.hooks;
      return {file, diagnostics: parsed.diagnostics};
    });
  }

  private loadWithParser(
    scope: PermissionSettingsScope,
    path: string,
    parser: (text: string) => {file: SettingsFile; diagnostics: string[]},
  ): LoadedSettingsFile {
    const dirCheck = this.validateSettingsParentDirectory(scope, path);
    if (!dirCheck.ok) {
      const unsafeKey = `unsafe-dir:${dirCheck.reason}`;
      const cached = this.cache.get(path);
      if (cached && cached.key === unsafeKey) return cached.loaded;
      const loaded: LoadedSettingsFile = {
        scope,
        path,
        exists: false,
        text: '',
        hash: settingsHash(''),
        file: emptySettingsFile(),
        diagnostics: [dirCheck.reason],
      };
      this.cache.set(path, {key: unsafeKey, loaded});
      return loaded;
    }
    let key = `${dirCheck.dirKey}|missing`;
    let stat;
    try {
      stat = lstatSync(path);
      key = `${dirCheck.dirKey}|${stat.mtimeMs}:${stat.size}:${stat.ino}`;
    } catch {
      /* no file */
    }
    const cached = this.cache.get(path);
    if (cached && cached.key === key) return cached.loaded;
    const loaded = this.readWithParser(scope, path, stat, parser);
    this.cache.set(path, {key, loaded});
    return loaded;
  }

  private readWithParser(
    scope: PermissionSettingsScope,
    path: string,
    stat: ReturnType<typeof lstatSync> | undefined,
    parser: (text: string) => {file: SettingsFile; diagnostics: string[]},
  ): LoadedSettingsFile {
    const read = readSettingsFileText(scope, path, stat);
    if (!read.ok) {
      return {
        scope,
        path,
        exists: stat !== undefined,
        text: '',
        hash: settingsHash(''),
        file: emptySettingsFile(),
        diagnostics: read.diagnostic ? [read.diagnostic] : [],
      };
    }
    const parsed = parser(read.text);
    return {
      scope,
      path,
      exists: true,
      text: read.text,
      hash: settingsHash(read.text),
      file: parsed.file,
      diagnostics: parsed.diagnostics,
    };
  }

  private trustedHashes(path: string): string[] {
    return this.options.store.read().trustedProjectSettings?.[path] ?? [];
  }

  isPersistentlyTrusted(loaded: LoadedSettingsFile): boolean {
    if (loaded.scope === 'user') return true;
    // A missing, empty or purely tightening file has nothing to approve; it is trusted by construction.
    return (
      !loaded.exists ||
      describeLoosening(loaded.file).length === 0 ||
      this.trustedHashes(loaded.path).includes(loaded.hash)
    );
  }

  isSessionTrusted(loaded: LoadedSettingsFile): boolean {
    return loaded.scope !== 'user' && this.sessionTrusted.has(`${loaded.path}\0${loaded.hash}`);
  }

  isTrusted(loaded: LoadedSettingsFile): boolean {
    return this.isPersistentlyTrusted(loaded) || this.isSessionTrusted(loaded);
  }

  trust(path: string, hash: string, persist: boolean): void {
    const scope = (['project', 'local'] as const).find(name => this.paths[name] === path);
    const isProjectHooks = this.hooksPaths.project === path;
    if (!scope && !isProjectHooks) throw new FutrynError('INVALID_INPUT');
    const dirCheck = this.validateSettingsParentDirectory(isProjectHooks ? 'project' : scope!, path);
    if (!dirCheck.ok) throw createCosmewError('POLICY', dirCheck.reason);
    // The approval is for the content the user saw; a file changed since then stays untrusted.
    const currentHash = isProjectHooks ? this.loadHooks('project').hash : this.load(scope!).hash;
    if (currentHash !== hash) throw new FutrynError('POLICY');
    this.options.onInvalidate();
    if (!persist) {
      this.sessionTrusted.add(`${path}\0${hash}`);
      return;
    }
    this.options.store.update(settings => {
      const all = (settings.trustedProjectSettings ??= {});
      all[path] = [...(all[path] ?? []).filter(entry => entry !== hash), hash].slice(-MAX_TRUSTED_HASHES);
    });
  }

  /** Read-modify-write one JSON settings/hooks file atomically while preserving unrelated keys. */
  private mutateFile(
    path: string,
    scope: PermissionSettingsScope,
    before: LoadedSettingsFile,
    change: (raw: Record<string, unknown>) => void,
    options?: {preserveTrust?: boolean},
  ): void {
    const assertParentDir = () => {
      const check = this.validateSettingsParentDirectory(scope, path);
      if (!check.ok) throw createCosmewError('POLICY', check.reason);
    };
    assertParentDir();
    assertWritableRegularFileIfExists(path);
    let raw: Record<string, unknown> = {};
    if (before.exists) {
      if (before.diagnostics.some(isFileIgnoredDiagnostic)) throw new FutrynError('INVALID_INPUT');
      try {
        const parsed: unknown = before.text.trim() ? JSON.parse(before.text) : {};
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('shape');
        raw = parsed as Record<string, unknown>;
      } catch {
        throw new FutrynError('INVALID_INPUT');
      }
    }
    const preserveTrust = options?.preserveTrust ?? true;
    const wasPersistentlyTrusted = this.isPersistentlyTrusted(before);
    const wasSessionTrusted = !wasPersistentlyTrusted && this.isSessionTrusted(before);
    change(raw);
    const text = JSON.stringify(raw, null, 2) + '\n';
    writeSettingsFileAtomically(path, text, assertParentDir);
    this.cache.delete(path);
    this.options.onInvalidate();
    // Preserve the existing trust scope only when `preserveTrust` is true: never silently promote
    // session-only trust into persistent trust, never auto-trust previously unapproved loosening
    // entries, and NEVER auto-trust newly written repository hooks (`preserveTrust: false`).
    if (scope !== 'user' && preserveTrust) {
      if (wasPersistentlyTrusted) this.trust(path, settingsHash(text), true);
      else if (wasSessionTrusted) this.trust(path, settingsHash(text), false);
    }
  }

  /** Read-modify-write one settings file, keeping every key this program does not own. */
  mutate(
    scope: PermissionSettingsScope,
    change: (raw: Record<string, unknown>) => void,
    options?: {preserveTrust?: boolean},
  ): void {
    this.mutateFile(this.paths[scope], scope, this.load(scope), change, options);
  }

  /** Read-modify-write one standalone `hooks.json` file (`user` or `project`). */
  mutateHooksFile(
    scope: 'user' | 'project',
    change: (raw: Record<string, unknown>) => void,
    options?: {preserveTrust?: boolean},
  ): void {
    this.mutateFile(this.hooksPaths[scope], scope, this.loadHooks(scope), change, options);
  }
}
