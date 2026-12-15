import {createHash} from 'node:crypto';
import {
  DOMAIN_PATTERN,
  HOOK_EVENTS,
  describeHookFlags,
  permissionModeSchema,
  permissionRuleSchema,
} from '@cosmew/contracts';
import {parseHooksRecord} from './hook-parser';
import {emptySettingsFile, isRecord, type SettingsFile} from './types';

/** Content hash that identifies the exact text of a settings file. */
export const settingsHash = (text: string): string => createHash('sha256').update(text).digest('hex');

/** Lenient read: invalid fields are dropped with a diagnostic; invalid JSON gives an empty file. */
export function parseSettings(text: string): {
  settings: SettingsFile;
  diagnostics: string[];
  raw: Record<string, unknown>;
} {
  const settings = emptySettingsFile();
  const diagnostics: string[] = [];
  let raw: unknown;
  try {
    raw = text.trim() ? JSON.parse(text) : {};
  } catch {
    return {settings, raw: {}, diagnostics: ['not valid JSON; the file is ignored']};
  }
  if (!isRecord(raw)) return {settings, raw: {}, diagnostics: ['the top level must be an object; the file is ignored']};
  const strings = (value: unknown, label: string, accept: (item: string) => string | null): string[] => {
    if (value === undefined) return [];
    if (!Array.isArray(value)) {
      diagnostics.push(`${label} must be an array of strings`);
      return [];
    }
    const out: string[] = [];
    for (const item of value) {
      const accepted = typeof item === 'string' ? accept(item.trim()) : null;
      if (accepted === null) diagnostics.push(`${label}: ignored invalid entry ${JSON.stringify(item).slice(0, 80)}`);
      else if (!out.includes(accepted)) out.push(accepted);
    }
    return out.slice(0, 200);
  };
  const rule = (item: string) => {
    const parsed = permissionRuleSchema.safeParse(item);
    return parsed.success ? parsed.data : null;
  };
  const permissions = raw.permissions;
  if (permissions !== undefined) {
    if (!isRecord(permissions)) diagnostics.push('permissions must be an object');
    else {
      settings.permissions.allow = strings(permissions.allow, 'permissions.allow', rule);
      settings.permissions.ask = strings(permissions.ask, 'permissions.ask', rule);
      settings.permissions.deny = strings(permissions.deny, 'permissions.deny', rule);
      settings.permissions.additionalDirectories = strings(
        permissions.additionalDirectories,
        'permissions.additionalDirectories',
        item => (item && !/[\u0000-\u001f]/.test(item) ? item : null),
      );
      if (permissions.defaultMode !== undefined) {
        const mode = permissionModeSchema.safeParse(permissions.defaultMode);
        if (mode.success) settings.permissions.defaultMode = mode.data;
        else diagnostics.push('permissions.defaultMode must be default, acceptEdits, plan or bypassPermissions');
      }
    }
  }
  const sandbox = raw.sandbox;
  if (sandbox !== undefined) {
    if (!isRecord(sandbox)) diagnostics.push('sandbox must be an object');
    else {
      for (const key of ['enabled', 'autoAllowBashIfSandboxed', 'allowUnsandboxedCommands'] as const) {
        const value = sandbox[key];
        if (value === undefined) continue;
        if (typeof value === 'boolean') settings.sandbox[key] = value;
        else diagnostics.push(`sandbox.${key} must be true or false`);
      }
      settings.sandbox.excludedCommands = strings(sandbox.excludedCommands, 'sandbox.excludedCommands', item =>
        item && item.length <= 200 && !/[\u0000-\u001f]/.test(item) ? item : null,
      );
      const network = sandbox.network;
      if (network !== undefined) {
        if (!isRecord(network)) diagnostics.push('sandbox.network must be an object');
        else
          settings.sandbox.allowedDomains = strings(network.allowedDomains, 'sandbox.network.allowedDomains', item => {
            const domain = item.toLowerCase();
            return DOMAIN_PATTERN.test(domain) ? domain : null;
          });
      }
    }
  }
  const hooksRaw = raw.hooks;
  if (hooksRaw !== undefined) {
    if (!isRecord(hooksRaw)) diagnostics.push('hooks must be an object');
    else settings.hooks = parseHooksRecord(hooksRaw, diagnostics, 'hooks');
  }
  return {settings, diagnostics, raw};
}

/** What a file would grant beyond tightening, in words for the trust prompt. Empty = nothing to approve. */
export function describeLoosening(file: SettingsFile): string[] {
  const lines: string[] = [];
  for (const rule of file.permissions.allow) lines.push(`allow rule: ${rule}`);
  const mode = file.permissions.defaultMode;
  if (mode === 'acceptEdits' || mode === 'bypassPermissions') lines.push(`defaultMode: ${mode}`);
  for (const dir of file.permissions.additionalDirectories) lines.push(`additional directory: ${dir}`);
  if (file.sandbox.enabled === false) lines.push('sandbox.enabled: false (commands run without the OS sandbox)');
  if (file.sandbox.autoAllowBashIfSandboxed === true) lines.push('sandbox.autoAllowBashIfSandboxed: true');
  if (file.sandbox.allowUnsandboxedCommands === true) lines.push('sandbox.allowUnsandboxedCommands: true');
  for (const command of file.sandbox.excludedCommands) lines.push(`excluded from the sandbox: ${command}`);
  for (const domain of file.sandbox.allowedDomains) lines.push(`network domain: ${domain}`);
  for (const event of HOOK_EVENTS) {
    for (const entry of file.hooks[event] ?? []) {
      for (const hook of entry.hooks) {
        const target = entry.matcher ? `, matcher: ${entry.matcher}` : '';
        const flags = describeHookFlags(hook);
        if (hook.type === 'http') {
          const headerNames = hook.headers ? Object.keys(hook.headers) : [];
          if (headerNames.length) {
            const listed =
              headerNames.length <= 4
                ? headerNames.join('|')
                : `${headerNames.slice(0, 4).join('|')}+${headerNames.length - 4}`;
            flags.push(`headers: ${listed}`);
          }
        }
        if (hook.enabled === false) flags.push('disabled');
        const flagSuffix = flags.length ? `, ${flags.join(', ')}` : '';
        const rawLabel =
          hook.type === 'mcp_tool'
            ? `${hook.server}/${hook.tool}`
            : hook.type === 'http'
              ? hook.url
              : hook.type === 'prompt' || hook.type === 'agent'
                ? hook.prompt.replace(/\s+/g, ' ').trim()
                : hook.command;
        const preview = rawLabel.length > 120 ? rawLabel.slice(0, 117) + '...' : rawLabel;
        lines.push(`hook (${event}${target}${flagSuffix}): ${preview}`);
      }
    }
  }
  return lines;
}
