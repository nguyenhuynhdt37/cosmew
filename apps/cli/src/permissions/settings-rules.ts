import {realpathSync, statSync} from 'node:fs';
import {isAbsolute, resolve, sep} from 'node:path';
import {
  DOMAIN_PATTERN,
  FutrynError,
  permissionRuleSchema,
  type PermissionRuleEffect,
  type PermissionRuleSet,
  type PermissionSettingsScope,
  type SandboxSettingsPatch,
  type SettingsStore,
} from '@cosmew/contracts';
import {parseSettings} from '@cosmew/security';
import type {SettingsFileLoader} from './settings-loader';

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

/** Ghi nhận trước khi hiển thị để lần khởi động thành công sau không lặp lại thông báo nâng cấp. */
export function recordSandboxDefaultsNotice(loader: SettingsFileLoader): string | undefined {
  const loaded = loader.load('user');
  if (loaded.diagnostics.length) return undefined;
  const raw = parseSettings(loaded.text).raw;
  if (Object.hasOwn(raw, 'sandbox') || raw.sandboxDefaultsNoticeVersion === 1) return undefined;
  try {
    loader.mutate('user', value => {
      value.sandboxDefaultsNoticeVersion = 1;
    });
  } catch {
    return undefined; // Không báo đã ghi nhận thông báo một lần khi thao tác lưu thất bại.
  }
  return 'Sandbox is now off by default; shell commands use regular permissions. Run /sandbox to turn it on.';
}

export function addPermissionRule(
  loader: SettingsFileLoader,
  scope: PermissionSettingsScope,
  effect: PermissionRuleEffect,
  rule: string,
): void {
  const parsed = permissionRuleSchema.safeParse(rule);
  if (!parsed.success) throw new FutrynError('INVALID_INPUT');
  loader.mutate(scope, raw => {
    const permissions = ensureObject(raw, 'permissions');
    for (const key of ['allow', 'ask', 'deny'] as const) {
      const list = ensureList(permissions, key).filter(entry => entry !== parsed.data);
      permissions[key] = key === effect ? [...list, parsed.data] : list;
    }
    if ((permissions[effect] as string[]).length > 200) throw new FutrynError('POLICY');
  });
}

export function removePermissionRule(
  loader: SettingsFileLoader,
  scope: PermissionSettingsScope,
  effect: PermissionRuleEffect,
  rule: string,
): void {
  if (!loader.load(scope).exists) return;
  loader.mutate(scope, raw => {
    const permissions = ensureObject(raw, 'permissions');
    permissions[effect] = ensureList(permissions, effect).filter(entry => entry !== rule);
  });
}

export function updateSandboxSettings(loader: SettingsFileLoader, patch: SandboxSettingsPatch): void {
  loader.mutate('user', raw => {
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

export function addAllowedSandboxDomain(
  loader: SettingsFileLoader,
  scope: PermissionSettingsScope,
  domain: string,
): void {
  const name = domain.toLowerCase();
  if (!DOMAIN_PATTERN.test(name)) throw new FutrynError('INVALID_INPUT');
  loader.mutate(scope, raw => {
    const network = ensureObject(ensureObject(raw, 'sandbox'), 'network');
    const list = ensureList(network, 'allowedDomains');
    if (!list.includes(name)) list.push(name);
    network.allowedDomains = list;
  });
}

export function addWorkingAdditionalDirectory(
  loader: SettingsFileLoader,
  context: {
    workspace: string;
    stateDirectory: string;
    home: string;
    sessionAdditionalDirectories: string[];
    onInvalidate: () => void;
  },
  directory: string,
  options: {persist?: boolean} = {},
): string {
  const trimmed = directory.trim();
  if (!trimmed || trimmed.length > 1000 || /[\u0000-\u001f]/.test(trimmed)) throw new FutrynError('INVALID_INPUT');
  const expanded =
    trimmed === '~' || trimmed.startsWith('~/')
      ? resolve(context.home, trimmed.slice(2))
      : isAbsolute(trimmed)
        ? resolve(trimmed)
        : resolve(context.workspace, trimmed);
  let canonical: string;
  try {
    canonical = realpathSync.native(expanded);
    if (!statSync(canonical).isDirectory()) throw new FutrynError('INVALID_INPUT');
  } catch (error) {
    if (error instanceof FutrynError) throw error;
    throw new FutrynError('NOT_FOUND');
  }
  // Bất biến bảo mật: không bao giờ cho thêm `.git`, `.cosmew`, `.futryn`, `.hannes` (không phân biệt hoa thường)
  // hoặc thư mục state của chính Cosmew (dạng logic hay chuẩn hóa) làm thư mục làm việc.
  if (hasProtectedDirectorySegment(expanded) || hasProtectedDirectorySegment(canonical)) {
    throw new FutrynError('POLICY');
  }
  const logicalStateRoot = resolve(context.stateDirectory);
  let canonicalStateRoot = logicalStateRoot;
  try {
    canonicalStateRoot = realpathSync.native(logicalStateRoot);
  } catch {
    /* thư mục state có thể chưa tồn tại trong test giả lập */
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
    loader.mutate('local', raw => {
      const permissions = ensureObject(raw, 'permissions');
      const list = ensureList(permissions, 'additionalDirectories');
      if (!list.includes(canonical)) list.push(canonical);
      if (list.length > 200) throw new FutrynError('POLICY');
      permissions.additionalDirectories = list;
    });
  }
  if (!context.sessionAdditionalDirectories.includes(canonical)) {
    context.sessionAdditionalDirectories.push(canonical);
    context.onInvalidate();
  }
  return canonical;
}

/**
 * Các rule lưu theo mô hình cũ (theo workspace, trong kho settings riêng của Cosmew) được chuyển vào
 * tệp settings local của dự án để không mất dữ liệu. Rule `Network(...)`/`Unsandboxed(...)`
 * không có bản tương ứng ở Claude Code: dạng deny/ask chuyển thành `Bash(...)`, còn dạng allow
 * sẽ được báo cáo và bỏ qua (proxy sandbox và `dangerouslyDisableSandbox` luôn hỏi).
 */
export function migrateLegacyPermissionRules(
  loader: SettingsFileLoader,
  context: {
    workspace: string;
    store: SettingsStore;
    mode: boolean | 'overlay' | undefined;
  },
): {legacyOverlay?: PermissionRuleSet; migration: string[]} {
  let legacy: PermissionRuleSet | undefined;
  try {
    legacy = context.store.read().projectPermissionRules?.[context.workspace];
  } catch {
    return {migration: []};
  }
  if (!legacy || (!legacy.allow.length && !legacy.ask.length && !legacy.deny.length)) {
    return {migration: []};
  }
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
  if (context.mode === 'overlay') {
    return {legacyOverlay: converted, migration: notes};
  }
  try {
    loader.mutate('local', raw => {
      const permissions = ensureObject(raw, 'permissions');
      for (const effect of ['allow', 'ask', 'deny'] as const) {
        const list = ensureList(permissions, effect);
        for (const rule of converted[effect]) if (!list.includes(rule)) list.push(rule);
        permissions[effect] = list;
      }
    });
    context.store.update(settings => {
      if (settings.projectPermissionRules) delete settings.projectPermissionRules[context.workspace];
    });
    return {
      migration: [
        `moved ${legacy.allow.length + legacy.ask.length + legacy.deny.length} saved permission rule(s) to ${loader.paths.local}`,
        ...notes,
      ],
    };
  } catch {
    // Giữ nguyên kho cũ không đụng vào; các rule vẫn áp dụng như lớp phủ người dùng đáng tin cậy (không bao giờ mất).
    return {
      legacyOverlay: converted,
      migration: ['could not move saved permission rules to the local settings file; they stay in effect'],
    };
  }
}
