import {lstatSync} from 'node:fs';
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
  parseExistingSettingsObject,
  readSettingsFileText,
  resolveCanonicalParentDirectory,
  writeSettingsFileAtomically,
  type ParentDirValidationResult,
} from './settings-io';

const MAX_TRUSTED_HASHES = 50;

function emptyLoadedFile(
  scope: PermissionSettingsScope,
  path: string,
  exists: boolean,
  diagnostics: string[],
): LoadedSettingsFile {
  return {scope, path, exists, text: '', hash: settingsHash(''), file: emptySettingsFile(), diagnostics};
}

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
 * Bộ tải tệp settings/hooks tầng thấp: kiểm tra symlink/thoát thư mục cha, cache đọc theo mtime/inode,
 * trạng thái tin cậy SHA-256 của repository và lưu trữ đọc-sửa-ghi nguyên tử.
 */
export class SettingsFileLoader {
  readonly paths: Record<PermissionSettingsScope, string>;
  readonly hooksPaths: {user: string; project: string};
  private readonly cache = new Map<string, {key: string; loaded: LoadedSettingsFile}>();
  /** Nội dung chỉ được duyệt cho phiên này (lựa chọn `session`); không bao giờ lưu xuống đĩa. */
  private readonly sessionTrusted = new Set<string>();
  private readonly dirCheckCache = new Map<string, {key: string; result: ParentDirValidationResult}>();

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

  validateSettingsParentDirectory(scope: PermissionSettingsScope, filePath: string): ParentDirValidationResult {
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
      /* workspace có thể là thư mục giả lập trong test */
    }
    const cacheKey = `${wsKey}|${dirStat.dev}:${dirStat.ino}:${dirStat.mtimeMs}`;
    const cached = this.dirCheckCache.get(dir);
    if (cached && cached.key === cacheKey) return cached.result;
    const result = resolveCanonicalParentDirectory(this.options.workspace, dir, dirStat);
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
      const loaded = emptyLoadedFile(scope, path, false, [dirCheck.reason]);
      this.cache.set(path, {key: unsafeKey, loaded});
      return loaded;
    }
    let key = `${dirCheck.dirKey}|missing`;
    let stat;
    try {
      stat = lstatSync(path);
      key = `${dirCheck.dirKey}|${stat.mtimeMs}:${stat.size}:${stat.ino}`;
    } catch {
      /* không có tệp */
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
      return emptyLoadedFile(scope, path, stat !== undefined, read.diagnostic ? [read.diagnostic] : []);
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
    // Tệp không tồn tại, rỗng hoặc chỉ siết chặt quyền thì không cần duyệt; mặc nhiên được tin cậy.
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
    // Quyết định duyệt chỉ áp cho nội dung người dùng đã xem; tệp bị sửa sau đó sẽ không còn tin cậy.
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

  /** Đọc-sửa-ghi nguyên tử một tệp JSON settings/hooks trong khi giữ nguyên các khóa không liên quan. */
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
    const raw = parseExistingSettingsObject(before.exists, before.text, before.diagnostics);
    const preserveTrust = options?.preserveTrust ?? true;
    const wasPersistentlyTrusted = this.isPersistentlyTrusted(before);
    const wasSessionTrusted = !wasPersistentlyTrusted && this.isSessionTrusted(before);
    change(raw);
    const text = JSON.stringify(raw, null, 2) + '\n';
    writeSettingsFileAtomically(path, text, assertParentDir);
    this.cache.delete(path);
    this.options.onInvalidate();
    // Chỉ giữ phạm vi tin cậy hiện tại khi `preserveTrust` là true: không âm thầm nâng
    // tin cậy theo phiên thành tin cậy vĩnh viễn, không tự tin cậy các mục nới quyền chưa duyệt,
    // và KHÔNG BAO GIỜ tự tin cậy các hook repository mới ghi (`preserveTrust: false`).
    if (scope !== 'user' && preserveTrust) {
      if (wasPersistentlyTrusted) this.trust(path, settingsHash(text), true);
      else if (wasSessionTrusted) this.trust(path, settingsHash(text), false);
    }
  }

  /** Đọc-sửa-ghi một tệp settings, giữ lại mọi khóa mà chương trình này không sở hữu. */
  mutate(
    scope: PermissionSettingsScope,
    change: (raw: Record<string, unknown>) => void,
    options?: {preserveTrust?: boolean},
  ): void {
    this.mutateFile(this.paths[scope], scope, this.load(scope), change, options);
  }

  /** Đọc-sửa-ghi một tệp `hooks.json` độc lập (`user` hoặc `project`). */
  mutateHooksFile(
    scope: 'user' | 'project',
    change: (raw: Record<string, unknown>) => void,
    options?: {preserveTrust?: boolean},
  ): void {
    this.mutateFile(this.hooksPaths[scope], scope, this.loadHooks(scope), change, options);
  }
}
