import {randomUUID} from 'node:crypto';
import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, isAbsolute, join, relative, resolve, sep} from 'node:path';
import {
  DOMAIN_PATTERN,
  FutrynError,
  HOOK_EVENTS,
  PERMISSION_SETTINGS_SCOPES,
  normalizeHookEventName,
  normalizeHookMatcherEntry,
  parseHookHandlerDefinition,
  permissionRuleSchema,
  type ErrorCode,
  type HookConfigChangeSource,
  type HookEventName,
  type HookHandlerDefinition,
  type PendingSettingsTrust,
  type PermissionMode,
  type PermissionRuleEffect,
  type PermissionRuleSet,
  type PermissionSettingsFileInfo,
  type PermissionSettingsPort,
  type PermissionSettingsScope,
  type PermissionSettingsSnapshot,
  type SandboxSettingsPatch,
  type SettingsStore,
  type StoredSettingsHookEntry,
} from '@cosmew/contracts';
import type {SandboxConfig} from '@cosmew/tools';
import {
  countSettingsHooks,
  describeLoosening,
  emptySettingsFile,
  mergeSettings,
  parseSettings,
  parseStandaloneHooksFile,
  sandboxPathGlobs,
  settingsHash,
  type SettingsFile,
  type SettingsLayer,
} from '@cosmew/security';
import {adoptLegacyStateDirectory} from './paths';

/**
 * The Claude Code style settings files (ADR 0061), owned by the composition root:
 * `<state directory>/settings.json` (user), `<project>/.cosmew/settings.json` and
 * `<project>/.cosmew/settings.local.json`. A project `.futryn` or `.hannes` directory is renamed to
 * `.cosmew` once when `.cosmew` is absent. Precedence local > project > user; deny and ask rules of
 * every file apply, but a repository file (project/local) can loosen anything only after the user
 * approved its exact content (hash). Reads are cached by mtime/size so `status()` stays cheap.
 */

const MAX_BYTES = 64 * 1024;
const MAX_TRUSTED_HASHES = 50;
const MAX_HOOKS_PER_FILE = 50;
const MAX_HOOK_MATCHER_CHARS = 128;
const PROTECTED_DIRECTORY_SEGMENTS = new Set(['.git', '.cosmew', '.futryn', '.hannes']);

function hasProtectedDirectorySegment(target: string): boolean {
  return target.split(/[\\/]+/).some(segment => PROTECTED_DIRECTORY_SEGMENTS.has(segment.toLowerCase()));
}

function isSameOrUnderDirectory(candidate: string, root: string): boolean {
  const normalize = (value: string) => {
    const cleaned = value.replace(/[\\/]+$/, '');
    return process.platform === 'darwin' || process.platform === 'win32' ? cleaned.toLowerCase() : cleaned;
  };
  const left = normalize(candidate);
  const right = normalize(root);
  return left === right || left.startsWith(right + sep) || left.startsWith(right + '/');
}

function isStrictChildOfCanonicalRoot(canonicalCandidate: string, canonicalRoot: string): boolean {
  const rel = relative(canonicalRoot, canonicalCandidate);
  return Boolean(rel) && !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep) && !rel.startsWith('../');
}

type HookSourceKind = 'settings' | 'hooks';

interface ParsedHookLocatorId {
  scope: PermissionSettingsScope;
  sourceKind: HookSourceKind;
  event: HookEventName;
  matcherIndex: number;
  handlerIndex: number;
}

function createCosmewError(code: ErrorCode, message: string): FutrynError {
  const error = new FutrynError(code);
  error.message = message;
  return error;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFileIgnoredDiagnostic(line: string): boolean {
  return /; (?:the file is )?ignored$/.test(line);
}

function formatHookLocatorId(
  scope: PermissionSettingsScope,
  sourceKind: HookSourceKind,
  event: HookEventName,
  matcherIndex: number,
  handlerIndex: number,
): string {
  return `${scope}:${sourceKind}:${event}:${matcherIndex}:${handlerIndex}`;
}

function parseHookLocatorId(id: string): ParsedHookLocatorId | undefined {
  if (typeof id !== 'string') return undefined;
  const parts = id.split(':');
  if (parts.length !== 5) return undefined;
  const [scopeRaw, sourceKindRaw, eventRaw, matcherIdxRaw, handlerIdxRaw] = parts as [
    string,
    string,
    string,
    string,
    string,
  ];
  if (!(PERMISSION_SETTINGS_SCOPES as readonly string[]).includes(scopeRaw)) return undefined;
  if (sourceKindRaw !== 'settings' && sourceKindRaw !== 'hooks') return undefined;
  if (sourceKindRaw === 'hooks' && scopeRaw === 'local') return undefined;
  if (!(HOOK_EVENTS as readonly string[]).includes(eventRaw)) return undefined;
  if (!/^\d+$/.test(matcherIdxRaw) || !/^\d+$/.test(handlerIdxRaw)) return undefined;
  const matcherIndex = Number(matcherIdxRaw);
  const handlerIndex = Number(handlerIdxRaw);
  if (!Number.isSafeInteger(matcherIndex) || !Number.isSafeInteger(handlerIndex)) return undefined;
  return {
    scope: scopeRaw as PermissionSettingsScope,
    sourceKind: sourceKindRaw,
    event: eventRaw as HookEventName,
    matcherIndex,
    handlerIndex,
  };
}

function validateHookScope(scope: unknown): PermissionSettingsScope {
  if (typeof scope !== 'string' || !(PERMISSION_SETTINGS_SCOPES as readonly string[]).includes(scope)) {
    throw createCosmewError('INVALID_INPUT', `Unsupported hook settings scope "${String(scope)}".`);
  }
  return scope as PermissionSettingsScope;
}

function validateHookEvent(event: unknown): HookEventName {
  if (typeof event !== 'string' || !(HOOK_EVENTS as readonly string[]).includes(event)) {
    throw createCosmewError('INVALID_INPUT', `Unsupported hook event "${String(event)}".`);
  }
  return event as HookEventName;
}

function validateHookMatcher(matcher: unknown): string | undefined {
  if (matcher === undefined) return undefined;
  if (typeof matcher !== 'string') {
    throw createCosmewError('INVALID_INPUT', 'Hook matcher must be a string.');
  }
  if (/[\u0000-\u001f\u007f]/.test(matcher)) {
    throw createCosmewError('INVALID_INPUT', 'Hook matcher must not contain control characters.');
  }
  const trimmed = matcher.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > MAX_HOOK_MATCHER_CHARS) {
    throw createCosmewError('INVALID_INPUT', `Hook matcher must be at most ${MAX_HOOK_MATCHER_CHARS} characters.`);
  }
  return trimmed;
}

function validateHookDefinition(
  scope: PermissionSettingsScope,
  event: HookEventName,
  definition: unknown,
  matcher: string | undefined,
): HookHandlerDefinition {
  const diagnostics: string[] = [];
  const parsed = parseHookHandlerDefinition(
    definition,
    {
      event,
      scope,
      matcher,
      maxCommandChars: 2000,
      timeoutMode: 'reject',
      labelPrefix: `hooks.${event}`,
    },
    diagnostics,
  );
  if (!parsed) {
    throw createCosmewError('INVALID_INPUT', diagnostics[0] ?? 'Invalid hook handler definition.');
  }
  return parsed.definition;
}

function getHooksTable(
  raw: Record<string, unknown>,
  sourceKind: HookSourceKind,
  createIfMissing: boolean,
): Record<string, unknown> | undefined {
  if (sourceKind === 'settings') {
    if (raw.hooks === undefined) {
      return createIfMissing ? ((raw.hooks = {}) as Record<string, unknown>) : undefined;
    }
    if (!isPlainRecord(raw.hooks)) {
      if (createIfMissing) throw createCosmewError('INVALID_INPUT', 'Settings field "hooks" must be an object.');
      return undefined;
    }
    return raw.hooks;
  }
  if (raw.hooks !== undefined) {
    if (!isPlainRecord(raw.hooks)) {
      if (createIfMissing)
        throw createCosmewError('INVALID_INPUT', 'Standalone hooks field "hooks" must be an object.');
      return undefined;
    }
    return raw.hooks;
  }
  return raw;
}

function collectRawEventArrays(
  hooksTable: Record<string, unknown>,
  targetEvent: HookEventName,
  ignoreSchemaKey: boolean,
): Array<{key: string; list: unknown[]}> {
  const matched: Array<{key: string; list: unknown[]}> = [];
  for (const [key, value] of Object.entries(hooksTable)) {
    if (ignoreSchemaKey && key === '$schema' && typeof value === 'string') continue;
    if (normalizeHookEventName(key) === targetEvent && Array.isArray(value)) {
      matched.push({key, list: value});
    }
  }
  return matched;
}

function locateRawMatcherEntry(
  hooksTable: Record<string, unknown>,
  targetEvent: HookEventName,
  matcherIndex: number,
  ignoreSchemaKey: boolean,
): {key: string; list: unknown[]; localIndex: number} | undefined {
  let offset = 0;
  for (const item of collectRawEventArrays(hooksTable, targetEvent, ignoreSchemaKey)) {
    if (matcherIndex < offset + item.list.length) {
      return {key: item.key, list: item.list, localIndex: matcherIndex - offset};
    }
    offset += item.list.length;
  }
  return undefined;
}

function computeRawMatcherIndex(
  hooksTable: Record<string, unknown>,
  targetEvent: HookEventName,
  targetKey: string,
  localIndex: number,
  ignoreSchemaKey: boolean,
): number {
  let offset = 0;
  for (const item of collectRawEventArrays(hooksTable, targetEvent, ignoreSchemaKey)) {
    if (item.key === targetKey) return offset + localIndex;
    offset += item.list.length;
  }
  return localIndex;
}

function countRawHooksInTable(hooksTable: Record<string, unknown>, ignoreSchemaKey: boolean): number {
  let total = 0;
  for (const [key, value] of Object.entries(hooksTable)) {
    if (ignoreSchemaKey && key === '$schema' && typeof value === 'string') continue;
    if (!normalizeHookEventName(key) || !Array.isArray(value)) continue;
    for (const rawEntry of value) {
      const normalized = normalizeHookMatcherEntry(rawEntry);
      if (!normalized) continue;
      total += normalized.hooks.length;
    }
  }
  return total;
}

function extractCanonicalMatcher(rawEntry: Record<string, unknown>): {valid: boolean; matcher?: string} {
  if (rawEntry.matcher === undefined) return {valid: true};
  if (
    typeof rawEntry.matcher !== 'string' ||
    rawEntry.matcher.length > 200 ||
    /[\u0000-\u001f]/.test(rawEntry.matcher)
  ) {
    return {valid: false};
  }
  const trimmed = rawEntry.matcher.trim();
  return {valid: true, ...(trimmed ? {matcher: trimmed} : {})};
}

function insertHookIntoTable(
  hooksTable: Record<string, unknown>,
  event: HookEventName,
  definition: HookHandlerDefinition,
  matcher: string | undefined,
  ignoreSchemaKey: boolean,
): {matcherIndex: number; handlerIndex: number} {
  if (countRawHooksInTable(hooksTable, ignoreSchemaKey) >= MAX_HOOKS_PER_FILE) {
    throw createCosmewError('POLICY', `Cannot add more than ${MAX_HOOKS_PER_FILE} hooks to a single settings file.`);
  }
  if (hooksTable[event] === undefined) {
    hooksTable[event] = [];
  } else if (!Array.isArray(hooksTable[event])) {
    throw createCosmewError('INVALID_INPUT', `hooks.${event} must be an array.`);
  }
  const entries = hooksTable[event] as unknown[];
  for (let localIndex = 0; localIndex < entries.length; localIndex++) {
    const rawEntry = entries[localIndex];
    if (!isPlainRecord(rawEntry) || !Array.isArray(rawEntry.hooks)) continue;
    const existing = extractCanonicalMatcher(rawEntry);
    if (!existing.valid) continue;
    if (existing.matcher === matcher) {
      rawEntry.hooks.push(definition);
      return {
        matcherIndex: computeRawMatcherIndex(hooksTable, event, event, localIndex, ignoreSchemaKey),
        handlerIndex: rawEntry.hooks.length - 1,
      };
    }
  }
  entries.push({...(matcher ? {matcher} : {}), hooks: [definition]});
  return {
    matcherIndex: computeRawMatcherIndex(hooksTable, event, event, entries.length - 1, ignoreSchemaKey),
    handlerIndex: 0,
  };
}

function removeHookFromTable(
  hooksTable: Record<string, unknown>,
  rawRoot: Record<string, unknown>,
  sourceKind: HookSourceKind,
  event: HookEventName,
  matcherIndex: number,
  handlerIndex: number,
  ignoreSchemaKey: boolean,
): boolean {
  const located = locateRawMatcherEntry(hooksTable, event, matcherIndex, ignoreSchemaKey);
  if (!located) return false;
  const rawEntry = located.list[located.localIndex];
  if (isPlainRecord(rawEntry) && Array.isArray(rawEntry.hooks)) {
    if (handlerIndex < 0 || handlerIndex >= rawEntry.hooks.length) return false;
    rawEntry.hooks.splice(handlerIndex, 1);
    if (rawEntry.hooks.length === 0) {
      located.list.splice(located.localIndex, 1);
    }
  } else if (handlerIndex === 0 && normalizeHookMatcherEntry(rawEntry)) {
    located.list.splice(located.localIndex, 1);
  } else {
    return false;
  }
  if (located.list.length === 0) {
    delete hooksTable[located.key];
  }
  if (sourceKind === 'settings' && Object.keys(hooksTable).length === 0) {
    delete rawRoot.hooks;
  }
  return true;
}

function projectSettingsDirectory(workspace: string): string {
  return adoptLegacyStateDirectory(workspace);
}

export interface FilePermissionSettingsOptions {
  /** Canonical working directory (project root). */
  workspace: string;
  /** Cosmew state directory; holds the user `settings.json`. */
  stateDirectory: string;
  store: SettingsStore;
  home?: string;
  /** ACP keeps legacy rules as a trusted overlay. Startup notice inspection skips them entirely. */
  migrateLegacyRules?: boolean | 'overlay';
  /** `--allowedTools` / `--disallowedTools` of this launch: a trusted, unstored overlay. */
  launch?: {allow?: readonly string[]; ask?: readonly string[]; deny?: readonly string[]};
  /** Invoked when a settings file's content hash or repository trust state changes after startup. */
  onConfigChange?: (change: {source: HookConfigChangeSource; filePath: string}) => void;
}

interface Loaded {
  scope: PermissionSettingsScope;
  path: string;
  exists: boolean;
  text: string;
  hash: string;
  file: SettingsFile;
  diagnostics: string[];
}

const SCOPE_NAMES: Record<PermissionSettingsScope, string> = {user: 'user', project: 'project', local: 'local'};

export class FilePermissionSettings implements PermissionSettingsPort {
  private readonly home: string;
  private readonly paths: Record<PermissionSettingsScope, string>;
  private readonly hooksPaths: {user: string; project: string};
  private readonly cache = new Map<string, {key: string; loaded: Loaded}>();
  private snapshotCache?: {key: string; value: PermissionSettingsSnapshot};
  private observedFileStates?: Record<string, string>;
  /** Content approved for this session only (`session` answer); never persisted. */
  private readonly sessionTrusted = new Set<string>();
  /** Directories explicitly added via `/add-dir` for this session. */
  private readonly sessionAdditionalDirectories: string[] = [];
  /** Notes about the legacy-rule migration, shown once as diagnostics. */
  private migration: string[] = [];

  constructor(private readonly options: FilePermissionSettingsOptions) {
    this.home = options.home ?? homedir();
    const projectDirectory = projectSettingsDirectory(options.workspace);
    this.paths = {
      user: join(options.stateDirectory, 'settings.json'),
      project: join(projectDirectory, 'settings.json'),
      local: join(projectDirectory, 'settings.local.json'),
    };
    this.hooksPaths = {
      user: join(options.stateDirectory, 'hooks.json'),
      project: join(projectDirectory, 'hooks.json'),
    };
    if (options.migrateLegacyRules !== false) this.migrateLegacyRules();
  }

  /** Record before displaying, so successful startup never repeats the upgrade notice. */
  defaultsNotice(): string | undefined {
    const loaded = this.load('user');
    if (loaded.diagnostics.length) return undefined;
    const raw = parseSettings(loaded.text).raw;
    if (Object.hasOwn(raw, 'sandbox') || raw.sandboxDefaultsNoticeVersion === 1) return undefined;
    try {
      this.mutate('user', value => {
        value.sandboxDefaultsNoticeVersion = 1;
      });
    } catch {
      return undefined; // Do not claim a one-time notice was recorded when persistence failed.
    }
    return 'Sandbox is now off by default; shell commands use regular permissions. Run /sandbox to turn it on.';
  }

  pathOf(scope: PermissionSettingsScope): string {
    return this.paths[scope];
  }

  private readonly dirCheckCache = new Map<
    string,
    {key: string; result: {ok: true; dirKey: string} | {ok: false; reason: string}}
  >();

  private validateSettingsParentDirectory(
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

  private load(scope: PermissionSettingsScope): Loaded {
    return this.loadWithParser(scope, this.paths[scope], text => {
      const parsed = parseSettings(text);
      return {file: parsed.settings, diagnostics: parsed.diagnostics};
    });
  }

  private loadHooks(scope: 'user' | 'project'): Loaded {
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
  ): Loaded {
    const dirCheck = this.validateSettingsParentDirectory(scope, path);
    if (!dirCheck.ok) {
      const unsafeKey = `unsafe-dir:${dirCheck.reason}`;
      const cached = this.cache.get(path);
      if (cached && cached.key === unsafeKey) return cached.loaded;
      const loaded: Loaded = {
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
  ): Loaded {
    const empty = (diagnostic?: string): Loaded => ({
      scope,
      path,
      exists: stat !== undefined,
      text: '',
      hash: settingsHash(''),
      file: emptySettingsFile(),
      diagnostics: diagnostic ? [diagnostic] : [],
    });
    if (!stat) return empty();
    if (stat.isSymbolicLink() || !stat.isFile()) return empty('must be a regular file, not a link; ignored');
    if (stat.size > MAX_BYTES) return empty('is larger than 64 KiB; ignored');
    if (scope === 'user' && process.getuid && stat.uid !== process.getuid())
      return empty('is owned by another user; ignored');
    let text: string;
    try {
      const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
      const fd = openSync(path, flags);
      try {
        const fdStat = fstatSync(fd);
        if (!fdStat.isFile()) return empty('must be a regular file, not a link; ignored');
        if (fdStat.size > MAX_BYTES) return empty('is larger than 64 KiB; ignored');
        if (scope === 'user' && process.getuid && fdStat.uid !== process.getuid()) {
          return empty('is owned by another user; ignored');
        }
        text = readFileSync(fd, 'utf8');
      } finally {
        closeSync(fd);
      }
    } catch (error) {
      const code = error && typeof error === 'object' ? (error as {code?: string}).code : undefined;
      if (code === 'ELOOP') return empty('must be a regular file, not a link; ignored');
      return empty('could not be read; ignored');
    }
    if (Buffer.byteLength(text, 'utf8') > MAX_BYTES) return empty('is larger than 64 KiB; ignored');
    const parsed = parser(text);
    return {
      scope,
      path,
      exists: true,
      text,
      hash: settingsHash(text),
      file: parsed.file,
      diagnostics: parsed.diagnostics,
    };
  }

  private trustedHashes(path: string): string[] {
    return this.options.store.read().trustedProjectSettings?.[path] ?? [];
  }

  private isPersistentlyTrusted(loaded: Loaded): boolean {
    if (loaded.scope === 'user') return true;
    // A missing, empty or purely tightening file has nothing to approve; it is trusted by construction.
    return (
      !loaded.exists ||
      describeLoosening(loaded.file).length === 0 ||
      this.trustedHashes(loaded.path).includes(loaded.hash)
    );
  }

  private isSessionTrusted(loaded: Loaded): boolean {
    return loaded.scope !== 'user' && this.sessionTrusted.has(`${loaded.path}\0${loaded.hash}`);
  }

  private isTrusted(loaded: Loaded): boolean {
    return this.isPersistentlyTrusted(loaded) || this.isSessionTrusted(loaded);
  }

  snapshot(): PermissionSettingsSnapshot {
    const loaded = (['user', 'project', 'local'] as const).map(scope => this.load(scope));
    const loadedHooks = (['user', 'project'] as const).map(scope => this.loadHooks(scope));
    const trustFlags = loaded.map(item => this.isTrusted(item));
    const hooksTrustFlags = loadedHooks.map(item => this.isTrusted(item));
    const snapshotKey = [
      ...loaded.map(
        (item, index) => `${this.cache.get(item.path)?.key ?? 'missing'}:${item.hash}:${trustFlags[index] ? '1' : '0'}`,
      ),
      ...loadedHooks.map(
        (item, index) =>
          `${this.cache.get(item.path)?.key ?? 'missing'}:${item.hash}:${hooksTrustFlags[index] ? '1' : '0'}`,
      ),
      this.sessionAdditionalDirectories.join('\0'),
      String(this.migration.length),
    ].join('|');
    if (this.snapshotCache && this.snapshotCache.key === snapshotKey) return this.snapshotCache.value;
    const layers: SettingsLayer[] = [
      ...(loadedHooks[0]!.exists
        ? [
            {
              scope: 'user' as const,
              file: loadedHooks[0]!.file,
              trusted: true,
              baseDir: this.home,
            },
          ]
        : []),
      {
        scope: 'user' as const,
        file: loaded[0]!.file,
        trusted: trustFlags[0]!,
        baseDir: this.home,
      },
      ...(loadedHooks[1]!.exists
        ? [
            {
              scope: 'project' as const,
              file: loadedHooks[1]!.file,
              trusted: hooksTrustFlags[1]!,
              baseDir: this.options.workspace,
            },
          ]
        : []),
      {
        scope: 'project' as const,
        file: loaded[1]!.file,
        trusted: trustFlags[1]!,
        baseDir: this.options.workspace,
      },
      {
        scope: 'local' as const,
        file: loaded[2]!.file,
        trusted: trustFlags[2]!,
        baseDir: this.options.workspace,
      },
    ];
    const launch = this.options.launch;
    if (launch || this.legacyOverlay) {
      const file = emptySettingsFile();
      file.permissions.allow = [...(launch?.allow ?? []), ...(this.legacyOverlay?.allow ?? [])];
      file.permissions.ask = [...(launch?.ask ?? []), ...(this.legacyOverlay?.ask ?? [])];
      file.permissions.deny = [...(launch?.deny ?? []), ...(this.legacyOverlay?.deny ?? [])];
      layers.push({scope: 'cli', file, trusted: true, baseDir: this.options.workspace});
    }
    const merged = mergeSettings(layers, this.home);
    const pendingTrust: PendingSettingsTrust[] = [];
    let untrustedHooksCount = 0;
    const files: PermissionSettingsFileInfo[] = loaded.map((item, index) => {
      const trusted = trustFlags[index]!;
      if (!trusted && item.scope !== 'user') {
        untrustedHooksCount += countSettingsHooks(item.file);
        pendingTrust.push({
          scope: item.scope,
          path: item.path,
          hash: item.hash,
          grants: describeLoosening(item.file),
        });
      }
      return {
        scope: item.scope,
        path: item.path,
        exists: item.exists,
        trusted,
        rules: {
          allow: [...item.file.permissions.allow],
          ask: [...item.file.permissions.ask],
          deny: [...item.file.permissions.deny],
        },
        ...(item.file.permissions.defaultMode ? {defaultMode: item.file.permissions.defaultMode} : {}),
        allowedDomains: [...item.file.sandbox.allowedDomains],
        diagnostics: item.diagnostics,
      };
    });
    const projectHooks = loadedHooks[1]!;
    if (projectHooks.exists && !hooksTrustFlags[1]!) {
      const grants = describeLoosening(projectHooks.file);
      if (grants.length > 0) {
        untrustedHooksCount += countSettingsHooks(projectHooks.file);
        pendingTrust.push({
          scope: 'project',
          path: projectHooks.path,
          hash: projectHooks.hash,
          grants,
        });
      }
    }
    const additionalDirectories = [...new Set([...merged.additionalDirectories, ...this.sessionAdditionalDirectories])];
    const value: PermissionSettingsSnapshot = {
      rules: merged.rules,
      ...(merged.defaultMode ? {defaultMode: merged.defaultMode} : {}),
      additionalDirectories,
      sandbox: merged.sandbox,
      hooks: merged.hooks,
      untrustedHooksCount,
      files,
      pendingTrust,
      diagnostics: [
        ...loaded.flatMap(item => item.diagnostics.map(line => `${SCOPE_NAMES[item.scope]} settings: ${line}`)),
        ...loadedHooks.flatMap(item => item.diagnostics.map(line => `${SCOPE_NAMES[item.scope]} hooks: ${line}`)),
        ...this.migration,
      ],
    };
    this.snapshotCache = {key: snapshotKey, value};
    const nextStates: Record<string, string> = {
      user: `${loaded[0]!.exists ? loaded[0]!.hash : 'missing'}:${trustFlags[0] ? '1' : '0'}`,
      project: `${loaded[1]!.exists ? loaded[1]!.hash : 'missing'}:${trustFlags[1] ? '1' : '0'}`,
      local: `${loaded[2]!.exists ? loaded[2]!.hash : 'missing'}:${trustFlags[2] ? '1' : '0'}`,
      user_hooks: `${loadedHooks[0]!.exists ? loadedHooks[0]!.hash : 'missing'}:1`,
      project_hooks: `${loadedHooks[1]!.exists ? loadedHooks[1]!.hash : 'missing'}:${hooksTrustFlags[1] ? '1' : '0'}`,
    };
    const prevStates = this.observedFileStates;
    this.observedFileStates = nextStates;
    if (prevStates && this.options.onConfigChange) {
      const checks: Array<{key: string; source: HookConfigChangeSource; path: string}> = [
        {key: 'user', source: 'user_settings', path: loaded[0]!.path},
        {key: 'project', source: 'project_settings', path: loaded[1]!.path},
        {key: 'local', source: 'local_settings', path: loaded[2]!.path},
        {key: 'user_hooks', source: 'user_settings', path: loadedHooks[0]!.path},
        {key: 'project_hooks', source: 'project_settings', path: loadedHooks[1]!.path},
      ];
      for (const check of checks) {
        if (prevStates[check.key] !== nextStates[check.key]) {
          try {
            this.options.onConfigChange({
              source: check.source,
              filePath: check.path,
            });
          } catch {
            /* config-change observers must never disrupt settings loading */
          }
        }
      }
    }
    return value;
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
    this.snapshotCache = undefined;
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
    before: Loaded,
    change: (raw: Record<string, unknown>) => void,
    options?: {preserveTrust?: boolean},
  ): void {
    const dirCheckBefore = this.validateSettingsParentDirectory(scope, path);
    if (!dirCheckBefore.ok) throw createCosmewError('POLICY', dirCheckBefore.reason);
    let existingStat: ReturnType<typeof lstatSync> | undefined;
    try {
      existingStat = lstatSync(path);
    } catch {
      existingStat = undefined;
    }
    if (existingStat) {
      if (existingStat.isSymbolicLink() || !existingStat.isFile()) {
        throw createCosmewError('POLICY', 'Settings file must be a regular file, not a link.');
      }
      if ((existingStat.mode & 0o222) === 0) throw new FutrynError('POLICY');
    }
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
    if (Buffer.byteLength(text, 'utf8') > MAX_BYTES) {
      throw createCosmewError('POLICY', 'Settings file would exceed the 64 KiB size limit.');
    }
    const dirCheckPreMkdir = this.validateSettingsParentDirectory(scope, path);
    if (!dirCheckPreMkdir.ok) throw createCosmewError('POLICY', dirCheckPreMkdir.reason);
    mkdirSync(dirname(path), {recursive: true, mode: 0o700});
    const dirCheckPostMkdir = this.validateSettingsParentDirectory(scope, path);
    if (!dirCheckPostMkdir.ok) throw createCosmewError('POLICY', dirCheckPostMkdir.reason);
    const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
    try {
      const tempFlags = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | (fsConstants.O_NOFOLLOW ?? 0);
      const fd = openSync(temporary, tempFlags, 0o600);
      try {
        writeFileSync(fd, text, 'utf8');
      } finally {
        closeSync(fd);
      }
      const dirCheckPreRename = this.validateSettingsParentDirectory(scope, path);
      if (!dirCheckPreRename.ok) throw createCosmewError('POLICY', dirCheckPreRename.reason);
      try {
        const preRenameTarget = lstatSync(path);
        if (preRenameTarget.isSymbolicLink() || !preRenameTarget.isFile()) {
          throw createCosmewError('POLICY', 'Settings file must be a regular file, not a link.');
        }
      } catch (err) {
        if (err instanceof FutrynError) throw err;
      }
      renameSync(temporary, path);
    } catch (error) {
      try {
        unlinkSync(temporary);
      } catch {
        /* ignore temp file cleanup failures */
      }
      throw error;
    }
    this.cache.delete(path);
    this.snapshotCache = undefined;
    // Preserve the existing trust scope only when `preserveTrust` is true: never silently promote
    // session-only trust into persistent trust, never auto-trust previously unapproved loosening
    // entries, and NEVER auto-trust newly written repository hooks (`preserveTrust: false`).
    if (scope !== 'user' && preserveTrust) {
      if (wasPersistentlyTrusted) this.trust(path, settingsHash(text), true);
      else if (wasSessionTrusted) this.trust(path, settingsHash(text), false);
    }
  }

  /** Read-modify-write one settings file, keeping every key this program does not own. */
  private mutate(
    scope: PermissionSettingsScope,
    change: (raw: Record<string, unknown>) => void,
    options?: {preserveTrust?: boolean},
  ): void {
    this.mutateFile(this.paths[scope], scope, this.load(scope), change, options);
  }

  /** Read-modify-write one standalone `hooks.json` file (`user` or `project`). */
  private mutateHooksFile(
    scope: 'user' | 'project',
    change: (raw: Record<string, unknown>) => void,
    options?: {preserveTrust?: boolean},
  ): void {
    this.mutateFile(this.hooksPaths[scope], scope, this.loadHooks(scope), change, options);
  }

  listHooks(): StoredSettingsHookEntry[] {
    const sources: Array<{scope: PermissionSettingsScope; sourceKind: HookSourceKind; loaded: Loaded}> = [
      {scope: 'user', sourceKind: 'hooks', loaded: this.loadHooks('user')},
      {scope: 'user', sourceKind: 'settings', loaded: this.load('user')},
      {scope: 'project', sourceKind: 'hooks', loaded: this.loadHooks('project')},
      {scope: 'project', sourceKind: 'settings', loaded: this.load('project')},
      {scope: 'local', sourceKind: 'settings', loaded: this.load('local')},
    ];
    const entries: StoredSettingsHookEntry[] = [];
    for (const {scope, sourceKind, loaded} of sources) {
      if (!loaded.exists || !loaded.text.trim() || loaded.diagnostics.some(isFileIgnoredDiagnostic)) continue;
      let raw: unknown;
      try {
        raw = JSON.parse(loaded.text);
      } catch {
        continue;
      }
      if (!isPlainRecord(raw)) continue;
      const hooksTable = getHooksTable(raw, sourceKind, false);
      if (!hooksTable) continue;
      const ignoreSchemaKey = sourceKind === 'hooks' && raw.hooks === undefined;
      const trusted = this.isTrusted(loaded);
      let totalHooks = 0;
      const eventMatcherOffsets = new Map<HookEventName, number>();
      for (const [rawEventName, entriesValue] of Object.entries(hooksTable)) {
        if (ignoreSchemaKey && rawEventName === '$schema' && typeof entriesValue === 'string') continue;
        const event = normalizeHookEventName(rawEventName);
        if (!event || !Array.isArray(entriesValue)) continue;
        const baseOffset = eventMatcherOffsets.get(event) ?? 0;
        eventMatcherOffsets.set(event, baseOffset + entriesValue.length);
        for (let localMatcherIndex = 0; localMatcherIndex < entriesValue.length; localMatcherIndex++) {
          const matcherIndex = baseOffset + localMatcherIndex;
          const normalizedEntry = normalizeHookMatcherEntry(entriesValue[localMatcherIndex]);
          if (!normalizedEntry) continue;
          let matcher: string | undefined;
          if (normalizedEntry.matcher !== undefined) {
            if (
              typeof normalizedEntry.matcher !== 'string' ||
              normalizedEntry.matcher.length > 200 ||
              /[\u0000-\u001f]/.test(normalizedEntry.matcher)
            ) {
              continue;
            }
            const trimmed = normalizedEntry.matcher.trim();
            if (trimmed) matcher = trimmed;
          }
          for (let handlerIndex = 0; handlerIndex < normalizedEntry.hooks.length; handlerIndex++) {
            if (totalHooks >= MAX_HOOKS_PER_FILE) break;
            const parsed = parseHookHandlerDefinition(
              normalizedEntry.hooks[handlerIndex],
              {
                event,
                scope,
                matcher,
                maxCommandChars: 2000,
                timeoutMode: 'reject',
                labelPrefix: `hooks.${event}`,
              },
              [],
            );
            if (!parsed) continue;
            entries.push({
              id: formatHookLocatorId(scope, sourceKind, event, matcherIndex, handlerIndex),
              scope,
              filePath: loaded.path,
              trusted,
              event,
              ...(matcher ? {matcher} : {}),
              matcherIndex,
              handlerIndex,
              definition: parsed.definition,
              configured: parsed.configured,
            });
            totalHooks++;
          }
        }
      }
    }
    return entries;
  }

  addHook(
    scope: PermissionSettingsScope,
    event: HookEventName,
    definition: HookHandlerDefinition,
    matcher?: string,
  ): StoredSettingsHookEntry {
    const validScope = validateHookScope(scope);
    const validEvent = validateHookEvent(event);
    const cleanMatcher = validateHookMatcher(matcher);
    const cleanDefinition = validateHookDefinition(validScope, validEvent, definition, cleanMatcher);
    let inserted: {matcherIndex: number; handlerIndex: number} | undefined;
    // Security invariant: writing a hook to repository settings (`project` / `local`) NEVER auto-trusts.
    this.mutate(
      validScope,
      raw => {
        const hooksTable = getHooksTable(raw, 'settings', true)!;
        inserted = insertHookIntoTable(hooksTable, validEvent, cleanDefinition, cleanMatcher, false);
      },
      {preserveTrust: validScope === 'user'},
    );
    const expectedId = formatHookLocatorId(
      validScope,
      'settings',
      validEvent,
      inserted!.matcherIndex,
      inserted!.handlerIndex,
    );
    const created = this.listHooks().find(entry => entry.id === expectedId);
    if (!created) {
      throw createCosmewError('STORAGE', 'Hook was saved but could not be reloaded from settings.');
    }
    return created;
  }

  updateHook(
    id: string,
    event: HookEventName,
    definition: HookHandlerDefinition,
    matcher?: string,
    targetScope?: PermissionSettingsScope,
  ): StoredSettingsHookEntry {
    const parsedId = parseHookLocatorId(id);
    if (!parsedId) {
      throw createCosmewError('INVALID_INPUT', `Invalid hook identifier "${id}".`);
    }
    const existing = this.listHooks().find(entry => entry.id === id);
    if (!existing) {
      throw createCosmewError('NOT_FOUND', `Hook "${id}" was not found.`);
    }
    const nextScope = targetScope !== undefined ? validateHookScope(targetScope) : existing.scope;
    const validEvent = validateHookEvent(event);
    const cleanMatcher = validateHookMatcher(matcher);
    const cleanDefinition = validateHookDefinition(nextScope, validEvent, definition, cleanMatcher);

    // Moving across scopes: add to target file first, then remove from source file (rollback if remove fails).
    if (nextScope !== existing.scope) {
      const added = this.addHook(nextScope, validEvent, cleanDefinition, cleanMatcher);
      try {
        const removed = this.removeHook(id);
        if (!removed) {
          throw createCosmewError('NOT_FOUND', `Hook "${id}" was not found.`);
        }
      } catch (error) {
        try {
          this.removeHook(added.id);
        } catch {
          /* best-effort rollback */
        }
        throw error;
      }
      return added;
    }

    const preserveTrust = nextScope === 'user';
    const mutateTarget = (change: (raw: Record<string, unknown>) => void) => {
      if (parsedId.sourceKind === 'hooks') {
        this.mutateHooksFile(parsedId.scope as 'user' | 'project', change, {preserveTrust});
      } else {
        this.mutate(parsedId.scope, change, {preserveTrust});
      }
    };

    // In-place update when scope, sourceKind, event, and matcher are unchanged.
    if (validEvent === existing.event && cleanMatcher === existing.matcher) {
      mutateTarget(raw => {
        const hooksTable = getHooksTable(raw, parsedId.sourceKind, false);
        if (!hooksTable) throw createCosmewError('NOT_FOUND', `Hook "${id}" was not found.`);
        const ignoreSchemaKey = parsedId.sourceKind === 'hooks' && raw.hooks === undefined;
        const located = locateRawMatcherEntry(hooksTable, parsedId.event, parsedId.matcherIndex, ignoreSchemaKey);
        if (!located) throw createCosmewError('NOT_FOUND', `Hook "${id}" was not found.`);
        const rawEntry = located.list[located.localIndex];
        if (isPlainRecord(rawEntry) && Array.isArray(rawEntry.hooks)) {
          if (parsedId.handlerIndex < 0 || parsedId.handlerIndex >= rawEntry.hooks.length) {
            throw createCosmewError('NOT_FOUND', `Hook "${id}" was not found.`);
          }
          rawEntry.hooks[parsedId.handlerIndex] = cleanDefinition;
        } else if (parsedId.handlerIndex === 0 && normalizeHookMatcherEntry(rawEntry)) {
          located.list[located.localIndex] = {
            ...(cleanMatcher ? {matcher: cleanMatcher} : {}),
            hooks: [cleanDefinition],
          };
        } else {
          throw createCosmewError('NOT_FOUND', `Hook "${id}" was not found.`);
        }
      });
      const updated = this.listHooks().find(entry => entry.id === id);
      if (!updated) {
        throw createCosmewError('STORAGE', 'Updated hook could not be reloaded from settings.');
      }
      return updated;
    }

    // Event or matcher changed within the same file: remove old and insert new in one atomic write.
    let inserted: {matcherIndex: number; handlerIndex: number} | undefined;
    mutateTarget(raw => {
      const hooksTable = getHooksTable(raw, parsedId.sourceKind, true)!;
      const ignoreSchemaKey = parsedId.sourceKind === 'hooks' && raw.hooks === undefined;
      const removed = removeHookFromTable(
        hooksTable,
        raw,
        parsedId.sourceKind,
        parsedId.event,
        parsedId.matcherIndex,
        parsedId.handlerIndex,
        ignoreSchemaKey,
      );
      if (!removed) {
        throw createCosmewError('NOT_FOUND', `Hook "${id}" was not found.`);
      }
      const targetTable = getHooksTable(raw, parsedId.sourceKind, true)!;
      inserted = insertHookIntoTable(targetTable, validEvent, cleanDefinition, cleanMatcher, ignoreSchemaKey);
    });
    const expectedId = formatHookLocatorId(
      parsedId.scope,
      parsedId.sourceKind,
      validEvent,
      inserted!.matcherIndex,
      inserted!.handlerIndex,
    );
    const updated = this.listHooks().find(entry => entry.id === expectedId);
    if (!updated) {
      throw createCosmewError('STORAGE', 'Updated hook could not be reloaded from settings.');
    }
    return updated;
  }

  removeHook(id: string): boolean {
    const parsedId = parseHookLocatorId(id);
    if (!parsedId) return false;
    const existing = this.listHooks().find(entry => entry.id === id);
    if (!existing) return false;
    let removed = false;
    const change = (raw: Record<string, unknown>) => {
      const hooksTable = getHooksTable(raw, parsedId.sourceKind, false);
      if (!hooksTable) return;
      const ignoreSchemaKey = parsedId.sourceKind === 'hooks' && raw.hooks === undefined;
      removed = removeHookFromTable(
        hooksTable,
        raw,
        parsedId.sourceKind,
        parsedId.event,
        parsedId.matcherIndex,
        parsedId.handlerIndex,
        ignoreSchemaKey,
      );
    };
    // Removing a hook strictly tightens permissions; preserve existing trust state.
    if (parsedId.sourceKind === 'hooks') {
      this.mutateHooksFile(parsedId.scope as 'user' | 'project', change, {preserveTrust: true});
    } else {
      this.mutate(parsedId.scope, change, {preserveTrust: true});
    }
    return removed;
  }

  setHookEnabled(id: string, enabled: boolean): StoredSettingsHookEntry {
    if (typeof enabled !== 'boolean') {
      throw createCosmewError('INVALID_INPUT', 'Hook enabled flag must be a boolean.');
    }
    const parsedId = parseHookLocatorId(id);
    if (!parsedId) {
      throw createCosmewError('INVALID_INPUT', `Invalid hook identifier "${id}".`);
    }
    const existing = this.listHooks().find(entry => entry.id === id);
    if (!existing) {
      throw createCosmewError('NOT_FOUND', `Hook "${id}" was not found.`);
    }
    // Disabling a hook tightens permissions (preserve trust); re-enabling a repo hook must never auto-trust.
    const preserveTrust = enabled ? parsedId.scope === 'user' : true;
    const change = (raw: Record<string, unknown>) => {
      const hooksTable = getHooksTable(raw, parsedId.sourceKind, false);
      if (!hooksTable) throw createCosmewError('NOT_FOUND', `Hook "${id}" was not found.`);
      const ignoreSchemaKey = parsedId.sourceKind === 'hooks' && raw.hooks === undefined;
      const located = locateRawMatcherEntry(hooksTable, parsedId.event, parsedId.matcherIndex, ignoreSchemaKey);
      if (!located) throw createCosmewError('NOT_FOUND', `Hook "${id}" was not found.`);
      const rawEntry = located.list[located.localIndex];
      if (isPlainRecord(rawEntry) && Array.isArray(rawEntry.hooks)) {
        const handler = rawEntry.hooks[parsedId.handlerIndex];
        if (!isPlainRecord(handler)) throw createCosmewError('NOT_FOUND', `Hook "${id}" was not found.`);
        if (enabled) delete handler.enabled;
        else handler.enabled = false;
      } else if (parsedId.handlerIndex === 0 && isPlainRecord(rawEntry) && normalizeHookMatcherEntry(rawEntry)) {
        if (enabled) delete rawEntry.enabled;
        else rawEntry.enabled = false;
      } else {
        throw createCosmewError('NOT_FOUND', `Hook "${id}" was not found.`);
      }
    };
    if (parsedId.sourceKind === 'hooks') {
      this.mutateHooksFile(parsedId.scope as 'user' | 'project', change, {preserveTrust});
    } else {
      this.mutate(parsedId.scope, change, {preserveTrust});
    }
    const updated = this.listHooks().find(entry => entry.id === id);
    if (!updated) {
      throw createCosmewError('STORAGE', 'Updated hook could not be reloaded from settings.');
    }
    return updated;
  }

  addRule(scope: PermissionSettingsScope, effect: PermissionRuleEffect, rule: string): void {
    const parsed = permissionRuleSchema.safeParse(rule);
    if (!parsed.success) throw new FutrynError('INVALID_INPUT');
    this.mutate(scope, raw => {
      const permissions = ensureObject(raw, 'permissions');
      for (const key of ['allow', 'ask', 'deny'] as const) {
        const list = ensureList(permissions, key).filter(entry => entry !== parsed.data);
        permissions[key] = key === effect ? [...list, parsed.data] : list;
      }
      if ((permissions[effect] as string[]).length > 200) throw new FutrynError('POLICY');
    });
  }

  removeRule(scope: PermissionSettingsScope, effect: PermissionRuleEffect, rule: string): void {
    if (!this.load(scope).exists) return;
    this.mutate(scope, raw => {
      const permissions = ensureObject(raw, 'permissions');
      permissions[effect] = ensureList(permissions, effect).filter(entry => entry !== rule);
    });
  }

  updateSandbox(patch: SandboxSettingsPatch): void {
    this.mutate('user', raw => {
      const sandbox = ensureObject(raw, 'sandbox');
      for (const key of ['enabled', 'autoAllowBashIfSandboxed', 'allowUnsandboxedCommands'] as const) {
        if (patch[key] !== undefined) {
          if (typeof patch[key] !== 'boolean') throw new FutrynError('INVALID_INPUT');
          sandbox[key] = patch[key];
        }
      }
      if (patch.excludeCommand !== undefined) {
        const pattern = patch.excludeCommand.trim();
        if (!pattern || pattern.length > 200 || /[\u0000-\u001f]/.test(pattern)) throw new FutrynError('INVALID_INPUT');
        const list = ensureList(sandbox, 'excludedCommands');
        if (!list.includes(pattern)) list.push(pattern);
        if (list.length > 200) throw new FutrynError('INVALID_INPUT');
        sandbox.excludedCommands = list;
      }
    });
  }

  addAllowedDomain(scope: PermissionSettingsScope, domain: string): void {
    const name = domain.toLowerCase();
    if (!DOMAIN_PATTERN.test(name)) throw new FutrynError('INVALID_INPUT');
    this.mutate(scope, raw => {
      const network = ensureObject(ensureObject(raw, 'sandbox'), 'network');
      const list = ensureList(network, 'allowedDomains');
      if (!list.includes(name)) list.push(name);
      network.allowedDomains = list;
    });
  }

  addAdditionalDirectory(directory: string, options: {persist?: boolean} = {}): string {
    const trimmed = directory.trim();
    if (!trimmed || trimmed.length > 1000 || /[\u0000-\u001f]/.test(trimmed)) throw new FutrynError('INVALID_INPUT');
    const expanded =
      trimmed === '~' || trimmed.startsWith('~/')
        ? resolve(this.home, trimmed.slice(2))
        : isAbsolute(trimmed)
          ? resolve(trimmed)
          : resolve(this.options.workspace, trimmed);
    let canonical: string;
    try {
      canonical = realpathSync.native(expanded);
      if (!statSync(canonical).isDirectory()) throw new FutrynError('INVALID_INPUT');
    } catch (error) {
      if (error instanceof FutrynError) throw error;
      throw new FutrynError('NOT_FOUND');
    }
    // Security invariant: never allow adding `.git`, `.cosmew`, `.futryn`, `.hannes` (case-insensitive)
    // or Cosmew's own state directory (logical or canonical) as a working directory.
    if (hasProtectedDirectorySegment(expanded) || hasProtectedDirectorySegment(canonical)) {
      throw new FutrynError('POLICY');
    }
    const logicalStateRoot = resolve(this.options.stateDirectory);
    let canonicalStateRoot = logicalStateRoot;
    try {
      canonicalStateRoot = realpathSync.native(logicalStateRoot);
    } catch {
      /* state dir may not exist in synthetic tests */
    }
    if (
      isSameOrUnderDirectory(expanded, logicalStateRoot) ||
      isSameOrUnderDirectory(expanded, canonicalStateRoot) ||
      isSameOrUnderDirectory(canonical, logicalStateRoot) ||
      isSameOrUnderDirectory(canonical, canonicalStateRoot)
    ) {
      throw new FutrynError('POLICY');
    }
    if (options.persist) {
      this.mutate('local', raw => {
        const permissions = ensureObject(raw, 'permissions');
        const list = ensureList(permissions, 'additionalDirectories');
        if (!list.includes(canonical)) list.push(canonical);
        if (list.length > 200) throw new FutrynError('POLICY');
        permissions.additionalDirectories = list;
      });
    }
    if (!this.sessionAdditionalDirectories.includes(canonical)) {
      this.sessionAdditionalDirectories.push(canonical);
      this.snapshotCache = undefined;
    }
    return canonical;
  }

  /**
   * Rules saved by the previous model (per-workspace, in Cosmew's own settings store) move into
   * this project's local settings file so nothing is lost. `Network(...)`/`Unsandboxed(...)` rules
   * have no Claude Code counterpart: deny/ask forms become `Bash(...)` rules, allow forms are
   * reported and dropped (the sandbox proxy and `dangerouslyDisableSandbox` always ask).
   */
  private migrateLegacyRules(): void {
    let legacy: PermissionRuleSet | undefined;
    try {
      legacy = this.options.store.read().projectPermissionRules?.[this.options.workspace];
    } catch {
      return;
    }
    if (!legacy || (!legacy.allow.length && !legacy.ask.length && !legacy.deny.length)) return;
    const notes: string[] = [];
    const converted: PermissionRuleSet = {allow: [], ask: [], deny: []};
    for (const effect of ['allow', 'ask', 'deny'] as const) {
      for (const rule of legacy[effect]) {
        const match = /^(Network|Unsandboxed)(\((.*)\))?$/.exec(rule);
        if (!match) {
          if (permissionRuleSchema.safeParse(rule).success) converted[effect].push(rule);
          else notes.push(`dropped invalid legacy rule ${rule.slice(0, 80)}`);
        } else if (effect === 'allow') {
          notes.push(`dropped legacy allow rule ${rule.slice(0, 80)} (no equivalent: it always asks now)`);
        } else converted[effect].push(match[3] === undefined ? 'Bash' : `Bash(${match[3]})`);
      }
    }
    if (this.options.migrateLegacyRules === 'overlay') {
      this.legacyOverlay = converted;
      this.migration = notes;
      return;
    }
    try {
      this.mutate('local', raw => {
        const permissions = ensureObject(raw, 'permissions');
        for (const effect of ['allow', 'ask', 'deny'] as const) {
          const list = ensureList(permissions, effect);
          for (const rule of converted[effect]) if (!list.includes(rule)) list.push(rule);
          permissions[effect] = list;
        }
      });
      this.options.store.update(settings => {
        if (settings.projectPermissionRules) delete settings.projectPermissionRules[this.options.workspace];
      });
      this.migration = [
        `moved ${legacy.allow.length + legacy.ask.length + legacy.deny.length} saved permission rule(s) to ${this.paths.local}`,
        ...notes,
      ];
    } catch {
      // Keep the old store untouched; the rules still apply as a trusted user overlay (never lost).
      this.migration = ['could not move saved permission rules to the local settings file; they stay in effect'];
      this.legacyOverlay = converted;
    }
  }

  private legacyOverlay: PermissionRuleSet | undefined;
}

function ensureObject(parent: Record<string, unknown>, key: string): Record<string, unknown> {
  const value = parent[key];
  if (value === undefined) return (parent[key] = {});
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new FutrynError('INVALID_INPUT');
  return value as Record<string, unknown>;
}

function ensureList(parent: Record<string, unknown>, key: string): string[] {
  const value = parent[key];
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) throw new FutrynError('INVALID_INPUT');
  return [...(value as string[])];
}

interface MemoizedSandboxPaths {
  additionalDirectories: string[];
  denyRead: string[];
  denyWrite: string[];
  hasReadRestrictions: boolean;
}

const SANDBOX_PATHS_CACHE = new WeakMap<PermissionSettingsSnapshot, Map<string, MemoizedSandboxPaths>>();

/**
 * The sandbox configuration the tool dispatcher reads for every call (ADR 0061), derived from the
 * merged settings, the session permission mode and the `Read`/`Edit` deny rules (which also fence
 * the commands' own file access). Path canonicalization (`realpathSync`) is memoized per settings
 * snapshot so unchanged settings never re-run filesystem resolution.
 */
export function sandboxConfigFromSettings(
  snapshot: PermissionSettingsSnapshot,
  mode: PermissionMode,
  workspace: string,
  home: string,
): SandboxConfig {
  let byRoots = SANDBOX_PATHS_CACHE.get(snapshot);
  if (!byRoots) {
    byRoots = new Map();
    SANDBOX_PATHS_CACHE.set(snapshot, byRoots);
  }
  const rootKey = `${workspace}\0${home}`;
  let paths = byRoots.get(rootKey);
  if (!paths) {
    paths = {
      // Seatbelt matches real paths: a directory that does not exist (yet) grants nothing.
      additionalDirectories: snapshot.additionalDirectories.flatMap(directory => {
        try {
          return [realpathSync.native(directory)];
        } catch {
          return [];
        }
      }),
      denyRead: sandboxPathGlobs(snapshot.rules.deny, 'Read', workspace, home),
      denyWrite: sandboxPathGlobs(snapshot.rules.deny, 'Edit', workspace, home),
      hasReadRestrictions: [...snapshot.rules.deny, ...snapshot.rules.ask].some(rule => /^Read(?:\(|$)/.test(rule)),
    };
    byRoots.set(rootKey, paths);
  }
  return {
    enabled: snapshot.sandbox.enabled,
    autoAllowBash: snapshot.sandbox.autoAllowBashIfSandboxed,
    excludedCommands: snapshot.sandbox.excludedCommands,
    allowUnsandboxed: snapshot.sandbox.allowUnsandboxedCommands,
    additionalDirectories: paths.additionalDirectories,
    network: true,
    permissionMode: mode,
    denyRead: paths.denyRead,
    denyWrite: paths.denyWrite,
    hasReadRestrictions: paths.hasReadRestrictions,
  };
}
