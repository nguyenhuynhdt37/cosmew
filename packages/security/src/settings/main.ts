import {realpathSync} from 'node:fs';
import {isAbsolute, posix, resolve} from 'node:path';
import {HOOK_EVENTS, hookDefinitionToConfigured, permissionRuleSchema, type PermissionMode} from '@cosmew/contracts';
import type {EffectiveSettings, SettingsLayer, SettingsScope} from './types';

const PRECEDENCE: Record<SettingsScope, number> = {cli: 3, local: 2, project: 1, user: 0};
const MODE_STRICTNESS: Record<PermissionMode, number> = {
  bypassPermissions: 0,
  acceptEdits: 1,
  default: 2,
  plan: 3,
};
const unique = (items: string[]) => [...new Set(items)];

/** Gộp các tầng cấu hình: luôn áp dụng deny/ask, mọi mục nới lỏng chỉ lấy từ tầng tin cậy. */
export function mergeSettings(layers: readonly SettingsLayer[], home: string): EffectiveSettings {
  const ordered = [...layers].sort((a, b) => PRECEDENCE[b.scope] - PRECEDENCE[a.scope]);
  const trusted = ordered.filter(layer => layer.trusted);
  const first = <T>(
    pick: (layer: SettingsLayer) => T | undefined,
    tightening: (value: T) => boolean,
  ): T | undefined => {
    for (const layer of ordered) {
      const value = pick(layer);
      if (value !== undefined && (layer.trusted || tightening(value))) return value;
    }
    return undefined;
  };
  const expand = (layer: SettingsLayer, dir: string) =>
    dir === '~' || dir.startsWith('~/')
      ? resolve(home, dir.slice(2))
      : isAbsolute(dir)
        ? resolve(dir)
        : resolve(layer.baseDir, dir);
  let defaultMode: PermissionMode | undefined;
  let untrustedFloor = 0;
  for (const layer of ordered) {
    const mode = layer.file.permissions.defaultMode;
    if (!mode) continue;
    if (layer.trusted) {
      if (!defaultMode || MODE_STRICTNESS[mode] > MODE_STRICTNESS[defaultMode]) defaultMode = mode;
      break;
    }
    if ((mode === 'default' || mode === 'plan') && MODE_STRICTNESS[mode] > untrustedFloor) {
      untrustedFloor = MODE_STRICTNESS[mode];
      defaultMode = mode;
    }
  }
  return {
    rules: {
      allow: unique(trusted.flatMap(layer => layer.file.permissions.allow)).slice(0, 400),
      ask: unique(ordered.flatMap(layer => layer.file.permissions.ask)).slice(0, 400),
      deny: unique(ordered.flatMap(layer => layer.file.permissions.deny)).slice(0, 400),
    },
    ...(defaultMode ? {defaultMode} : {}),
    additionalDirectories: unique(
      trusted.flatMap(layer => layer.file.permissions.additionalDirectories.map(dir => expand(layer, dir))),
    ),
    sandbox: {
      enabled:
        first(
          layer => layer.file.sandbox.enabled,
          value => value === true,
        ) ?? false,
      autoAllowBashIfSandboxed:
        first(
          layer => layer.file.sandbox.autoAllowBashIfSandboxed,
          value => value === false,
        ) ?? false,
      excludedCommands: unique(trusted.flatMap(layer => layer.file.sandbox.excludedCommands)),
      allowUnsandboxedCommands:
        first(
          layer => layer.file.sandbox.allowUnsandboxedCommands,
          value => value === false,
        ) ?? true,
      allowedDomains: unique(trusted.flatMap(layer => layer.file.sandbox.allowedDomains)),
    },
    hooks: [...trusted]
      .reverse()
      .filter((layer): layer is SettingsLayer & {scope: 'user' | 'project' | 'local'} => layer.scope !== 'cli')
      .flatMap(layer =>
        HOOK_EVENTS.flatMap(event =>
          (layer.file.hooks[event] ?? []).flatMap(entry =>
            entry.hooks.map(hook => hookDefinitionToConfigured(layer.scope, event, entry.matcher, hook)),
          ),
        ),
      ),
  };
}

/**
 * Tách giá trị `--allowedTools` / `--disallowedTools` (ngăn cách bằng dấu phẩy hoặc khoảng trắng như Claude Code)
 * thành các rule, giữ nguyên cụm `Bash(git log:*)`. Mục không hợp lệ được trả về riêng.
 */
export function splitRuleList(values: readonly string[]): {rules: string[]; invalid: string[]} {
  const rules: string[] = [];
  const invalid: string[] = [];
  for (const value of values) {
    let depth = 0;
    let current = '';
    const flush = () => {
      const item = current.trim();
      current = '';
      if (!item) return;
      const parsed = permissionRuleSchema.safeParse(item);
      if (parsed.success) rules.push(parsed.data);
      else invalid.push(item);
    };
    for (const ch of value) {
      if (ch === '(') depth++;
      if (ch === ')') depth = Math.max(0, depth - 1);
      if (depth === 0 && (ch === ',' || /\s/.test(ch))) flush();
      else current += ch;
    }
    flush();
  }
  return {rules, invalid};
}

function canonicalVariants(base: string): string[] {
  const cleaned = posix.normalize(base.replace(/\\/g, '/')).replace(/\/+$/, '') || '/';
  const variants = [cleaned];
  try {
    const real = realpathSync.native(base).replace(/\\/g, '/').replace(/\/+$/, '') || '/';
    if (!variants.includes(real)) variants.push(real);
  } catch {
    /* đường dẫn chưa tồn tại trong unit test giữ nguyên gốc logic */
  }
  return variants;
}

function normalizeAbsoluteGlob(raw: string): string {
  const normalized = posix.normalize(raw.replace(/\\/g, '/'));
  return normalized.length > 1 ? normalized.replace(/\/+$/, '') : normalized;
}

/** Các mẫu glob đường dẫn tuyệt đối mà OS sandbox phải ẩn hoặc bảo vệ, rút từ rule `Read(...)`/`Edit(...)`. */
export function sandboxPathGlobs(
  rules: readonly string[],
  tool: 'Read' | 'Edit',
  workspace: string,
  home: string,
): string[] {
  let workspaces: string[] | undefined;
  let homes: string[] | undefined;
  const out = new Set<string>();
  for (const rule of rules) {
    const match = /^(Read|Edit)\((.+)\)$/.exec(rule);
    if (!match || match[1] !== tool) continue;
    const pattern = match[2]!.trim();
    if (pattern.startsWith('//')) {
      out.add(normalizeAbsoluteGlob(pattern.slice(1)));
    } else if (pattern === '~' || pattern.startsWith('~/')) {
      const tail = pattern.slice(1);
      homes ??= canonicalVariants(home);
      for (const h of homes) out.add(normalizeAbsoluteGlob(h + tail));
    } else if (pattern.startsWith('/')) {
      workspaces ??= canonicalVariants(workspace);
      for (const ws of workspaces) out.add(normalizeAbsoluteGlob(ws + pattern));
    } else {
      const rel = pattern.replace(/^\.\//, '');
      workspaces ??= canonicalVariants(workspace);
      for (const ws of workspaces) out.add(normalizeAbsoluteGlob(ws + '/' + rel));
    }
  }
  return [...out];
}
