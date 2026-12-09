import {createHash} from 'node:crypto';
import {realpathSync} from 'node:fs';
import {isAbsolute, posix, resolve} from 'node:path';
import {
  DOMAIN_PATTERN,
  HOOK_EVENTS,
  HOOK_EVENTS_WITH_MATCHERS,
  describeHookFlags,
  hookDefinitionToConfigured,
  normalizeHookEventName,
  normalizeHookMatcherEntry,
  parseHookHandlerDefinition,
  permissionModeSchema,
  permissionRuleSchema,
  type ConfiguredHook,
  type HookEventName,
  type HookHandlerDefinition,
  type HookMatcherEntry,
  type HooksConfig,
  type PermissionMode,
  type PermissionRuleSet,
} from '@cosmew/contracts';

/**
 * Claude Code style settings (ADR 0061): `~/.cosmew/settings.json` (user), `<project>/.cosmew/settings.json`
 * (project, shared) and `<project>/.cosmew/settings.local.json` (local). Precedence is local > project > user
 * (a `--permission-mode`/`--allowedTools` launch overlay is the highest). Pure: parsing, merging, trust
 * and the pieces of the sandbox derived from rules. File access belongs to the composition root.
 *
 * Cosmew addition: a file inside the repository is untrusted data. Until the user approved its exact
 * content (a hash), it can only TIGHTEN: deny and ask rules apply, but allow rules, a looser default
 * mode, a disabled sandbox, excluded commands, extra domains and extra directories are ignored.
 */

export type SettingsScope = 'user' | 'project' | 'local' | 'cli';
export const SETTINGS_SCOPES: readonly SettingsScope[] = ['user', 'project', 'local'];

export interface SettingsFile {
  permissions: {
    allow: string[];
    ask: string[];
    deny: string[];
    defaultMode?: PermissionMode;
    additionalDirectories: string[];
  };
  sandbox: {
    enabled?: boolean;
    autoAllowBashIfSandboxed?: boolean;
    excludedCommands: string[];
    allowUnsandboxedCommands?: boolean;
    allowedDomains: string[];
  };
  hooks: HooksConfig;
}

export const emptySettingsFile = (): SettingsFile => ({
  permissions: {allow: [], ask: [], deny: [], additionalDirectories: []},
  sandbox: {excludedCommands: [], allowedDomains: []},
  hooks: {},
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Parse a normalized `HooksConfig` object (supports aliases like `dsh` and shorthand matcher entries). */
export function parseHooksRecord(
  hooksRaw: Record<string, unknown>,
  diagnostics: string[],
  labelPrefix = 'hooks',
  ignoreSchemaKey = false,
): HooksConfig {
  const out: HooksConfig = {};
  let totalHooks = 0;
  const MAX_HOOKS_PER_FILE = 50;
  for (const [eventName, entriesValue] of Object.entries(hooksRaw)) {
    if (ignoreSchemaKey && eventName === '$schema' && typeof entriesValue === 'string') continue;
    const event = normalizeHookEventName(eventName);
    if (!event) {
      diagnostics.push(`${labelPrefix}.${eventName} is not a supported hook event`);
      continue;
    }
    if (!Array.isArray(entriesValue)) {
      diagnostics.push(`${labelPrefix}.${event} must be an array`);
      continue;
    }
    const parsedEntries: HookMatcherEntry[] = [];
    for (const rawEntry of entriesValue) {
      const entryValue = normalizeHookMatcherEntry(rawEntry);
      if (!entryValue) {
        diagnostics.push(`${labelPrefix}.${event}: ignored invalid matcher entry`);
        continue;
      }
      let matcher: string | undefined;
      if (entryValue.matcher !== undefined) {
        if (
          typeof entryValue.matcher !== 'string' ||
          entryValue.matcher.length > 200 ||
          /[\u0000-\u001f]/.test(entryValue.matcher)
        ) {
          diagnostics.push(`${labelPrefix}.${event}: ignored entry with invalid matcher`);
          continue;
        }
        const trimmed = entryValue.matcher.trim();
        if (trimmed) matcher = trimmed;
      }
      const parsedHooks: HookHandlerDefinition[] = [];
      for (const hookValue of entryValue.hooks) {
        if (totalHooks >= MAX_HOOKS_PER_FILE) {
          diagnostics.push(`${labelPrefix}: ignored entries beyond limit of ${MAX_HOOKS_PER_FILE}`);
          break;
        }
        const parsed = parseHookHandlerDefinition(
          hookValue,
          {
            event,
            scope: 'user',
            matcher,
            maxCommandChars: 2000,
            timeoutMode: 'reject',
            labelPrefix: `${labelPrefix}.${event}`,
          },
          diagnostics,
        );
        if (!parsed) continue;
        parsedHooks.push(parsed.definition);
        totalHooks++;
      }
      if (parsedHooks.length) {
        parsedEntries.push({...(matcher ? {matcher} : {}), hooks: parsedHooks});
      }
    }
    if (parsedEntries.length) {
      out[event] = [...(out[event] ?? []), ...parsedEntries];
    }
  }
  return out;
}

/**
 * Parses a standalone `hooks.json` file (Claude `{hooks: {...}}` or Codex / DeepSeek `dsh` root `{PreToolUse: [...]}`).
 */
export function parseStandaloneHooksFile(text: string): {
  hooks: HooksConfig;
  diagnostics: string[];
} {
  const diagnostics: string[] = [];
  if (!text.trim()) return {hooks: {}, diagnostics};
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return {hooks: {}, diagnostics: ['not valid JSON; the file is ignored']};
  }
  if (!isRecord(raw)) return {hooks: {}, diagnostics: ['the top level must be an object; the file is ignored']};
  if (raw.hooks !== undefined) {
    if (!isRecord(raw.hooks)) return {hooks: {}, diagnostics: ['hooks must be an object']};
    return {hooks: parseHooksRecord(raw.hooks, diagnostics, 'hooks'), diagnostics};
  }
  return {hooks: parseHooksRecord(raw, diagnostics, 'hooks', true), diagnostics};
}

const MAX_HOOK_SNIPPET_BYTES = 256 * 1024;
const MAX_SNIPPET_ENTRIES = 50;

export interface ParsedHookSnippetEntry {
  event: HookEventName;
  matcher?: string;
  definition: HookHandlerDefinition;
  configured: ConfiguredHook;
}

export interface ParsedHookSnippetResult {
  entries: ParsedHookSnippetEntry[];
  problems: string[];
}

function stripSnippetCodeFence(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith('```')) return trimmed;
  const match = /^```(?:jsonc?|json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i.exec(trimmed);
  return match ? match[1]!.trim() : trimmed;
}

function flattenHooksConfigEntries(hooks: HooksConfig): ParsedHookSnippetEntry[] {
  const entries: ParsedHookSnippetEntry[] = [];
  for (const event of HOOK_EVENTS) {
    for (const entry of hooks[event] ?? []) {
      for (const definition of entry.hooks) {
        entries.push({
          event,
          ...(entry.matcher ? {matcher: entry.matcher} : {}),
          definition,
          configured: hookDefinitionToConfigured('user', event, entry.matcher, definition),
        });
      }
    }
  }
  return entries;
}

function parseSingleEventHookObject(
  rawObj: Record<string, unknown>,
  problems: string[],
  labelPrefix: string,
): ParsedHookSnippetEntry[] {
  const rawEvent = rawObj.event;
  if (typeof rawEvent !== 'string' || !rawEvent.trim()) {
    problems.push(`${labelPrefix}.event must be a supported hook event name`);
    return [];
  }
  const event = normalizeHookEventName(rawEvent.trim());
  if (!event) {
    problems.push(`${labelPrefix}.event "${rawEvent}" is not a supported hook event`);
    return [];
  }
  const entryCandidate: Record<string, unknown> = {...rawObj};
  delete entryCandidate.event;
  const normalizedRawEntry =
    isRecord(entryCandidate.definition) && entryCandidate.hooks === undefined
      ? {
          ...(entryCandidate.matcher !== undefined ? {matcher: entryCandidate.matcher} : {}),
          hooks: [entryCandidate.definition],
        }
      : entryCandidate;
  const hooks = parseHooksRecord({[event]: [normalizedRawEntry]}, problems, labelPrefix);
  return flattenHooksConfigEntries(hooks);
}

/**
 * Parses a pasted JSON hook snippet in any common format:
 * - `{ "hooks": { "PreToolUse": [...] } }`
 * - `{ "PreToolUse": [...] }`
 * - a single hook object (or array of objects) carrying an `"event"` field.
 */
export function parseHooksSnippet(rawText: string): ParsedHookSnippetResult {
  if (typeof rawText !== 'string') {
    return {entries: [], problems: ['Hook snippet must be a string.']};
  }
  if (Buffer.byteLength(rawText, 'utf8') > MAX_HOOK_SNIPPET_BYTES) {
    return {entries: [], problems: ['Hook snippet exceeds 256 KiB size limit.']};
  }
  const stripped = stripSnippetCodeFence(rawText);
  if (!stripped) {
    return {entries: [], problems: ['Hook snippet is empty.']};
  }
  let raw: unknown;
  try {
    raw = JSON.parse(stripped);
  } catch {
    return {entries: [], problems: ['Snippet is not valid JSON.']};
  }
  const problems: string[] = [];
  if (Array.isArray(raw)) {
    const entries: ParsedHookSnippetEntry[] = [];
    for (let i = 0; i < raw.length; i++) {
      if (entries.length >= MAX_SNIPPET_ENTRIES) {
        problems.push(`snippet: ignored entries beyond limit of ${MAX_SNIPPET_ENTRIES}`);
        break;
      }
      const item = raw[i];
      if (!isRecord(item)) {
        problems.push(`snippet[${i}]: ignored non-object hook entry`);
        continue;
      }
      const parsed = parseSingleEventHookObject(item, problems, `snippet[${i}]`);
      for (const entry of parsed) {
        if (entries.length >= MAX_SNIPPET_ENTRIES) {
          problems.push(`snippet: ignored entries beyond limit of ${MAX_SNIPPET_ENTRIES}`);
          break;
        }
        entries.push(entry);
      }
    }
    return {entries, problems};
  }
  if (!isRecord(raw)) {
    return {entries: [], problems: ['Hook snippet must be a JSON object.']};
  }
  if (typeof raw.event === 'string') {
    return {entries: parseSingleEventHookObject(raw, problems, 'snippet'), problems};
  }
  if (raw.hooks !== undefined) {
    if (!isRecord(raw.hooks)) {
      return {entries: [], problems: ['hooks must be an object']};
    }
    const hooks = parseHooksRecord(raw.hooks, problems, 'hooks');
    return {entries: flattenHooksConfigEntries(hooks), problems};
  }
  const hooks = parseHooksRecord(raw, problems, 'hooks', true);
  return {entries: flattenHooksConfigEntries(hooks), problems};
}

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

/** Total configured command hooks in a parsed settings file. */
export function countSettingsHooks(file: SettingsFile): number {
  let count = 0;
  for (const event of HOOK_EVENTS) {
    for (const entry of file.hooks[event] ?? []) count += entry.hooks.length;
  }
  return count;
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

export interface SettingsLayer {
  scope: SettingsScope;
  file: SettingsFile;
  /** User-owned input (user settings, CLI flags) or a repository file the user approved by hash. */
  trusted: boolean;
  /** Directory relative `additionalDirectories` resolve against. */
  baseDir: string;
}

export interface EffectiveSettings {
  rules: PermissionRuleSet;
  defaultMode?: PermissionMode;
  /** Absolute directories whose files commands and edits may change besides the working directory. */
  additionalDirectories: string[];
  sandbox: {
    enabled: boolean;
    autoAllowBashIfSandboxed: boolean;
    excludedCommands: string[];
    allowUnsandboxedCommands: boolean;
    allowedDomains: string[];
  };
  /** Trusted lifecycle hooks merged in execution order (user -> project -> local). */
  hooks: ConfiguredHook[];
}

const PRECEDENCE: Record<SettingsScope, number> = {cli: 3, local: 2, project: 1, user: 0};
const MODE_STRICTNESS: Record<PermissionMode, number> = {
  bypassPermissions: 0,
  acceptEdits: 1,
  default: 2,
  plan: 3,
};
const unique = (items: string[]) => [...new Set(items)];

/** Merge layers: deny/ask always, everything that loosens only from trusted layers. */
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
 * Split a `--allowedTools` / `--disallowedTools` value (comma or space separated, as Claude Code)
 * into rules, keeping `Bash(git log:*)` together. Invalid entries are returned separately.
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

/** Linear-time glob match for `*` wildcards without dynamic regex backtracking. */
function matchWildcard(pattern: string, text: string): boolean {
  let p = 0;
  let t = 0;
  let star = -1;
  let backtrack = 0;
  while (t < text.length) {
    if (p < pattern.length && pattern[p] === '*') {
      star = p++;
      backtrack = t;
    } else if (p < pattern.length && pattern[p] === text[t]) {
      p++;
      t++;
    } else if (star !== -1) {
      p = star + 1;
      t = ++backtrack;
    } else {
      return false;
    }
  }
  while (p < pattern.length && pattern[p] === '*') p++;
  return p === pattern.length;
}

/** Does a command match one `sandbox.excludedCommands` entry (`git`, `docker:*`, `npm run *`)? */
export function matchesExcludedCommand(pattern: string, command: string): boolean {
  const text = command.trim();
  const head = pattern.endsWith(':*') ? pattern.slice(0, -2) : pattern;
  if (head.includes('*')) return matchWildcard(head, text);
  return text === head || text.startsWith(head + ' ');
}

const HOOK_TOOL_ALIASES: Readonly<Record<string, readonly string[]>> = {
  exec_command: ['exec_command', 'Bash'],
  write_stdin: ['write_stdin', 'Bash'],
  edit: ['edit', 'Edit'],
  write: ['write', 'Write'],
  apply_patch: ['apply_patch', 'Edit', 'Write'],
  read: ['read', 'Read'],
  grep: ['grep', 'Grep'],
  glob: ['glob', 'Glob'],
  web_fetch: ['web_fetch', 'WebFetch'],
  web_search: ['web_search', 'WebSearch'],
  agent: ['agent', 'Agent', 'Task'],
  skill: ['skill', 'Skill'],
};

/**
 * Expands `|` alternations including single-level `^(A|B)$` or `(A|B)` groups commonly written
 * in Claude Code / Codex hook matchers, without using dynamic `RegExp`.
 */
function expandMatcherBranches(matcher: string): string[] {
  const trimmed = matcher.trim();
  if (!trimmed) return [];
  const anchoredStart = trimmed.startsWith('^');
  const anchoredEnd = trimmed.endsWith('$') && !trimmed.endsWith('\\$');
  const inner = trimmed.slice(anchoredStart ? 1 : 0, anchoredEnd ? trimmed.length - 1 : undefined).trim();
  if (inner.startsWith('(') && inner.endsWith(')')) {
    const group = inner.slice(1, -1);
    if (!group.includes('(') && !group.includes(')')) {
      return group
        .split('|')
        .map(part => part.trim())
        .filter(Boolean)
        .map(part => `${anchoredStart ? '^' : ''}${part}${anchoredEnd ? '$' : ''}`);
    }
  }
  return trimmed
    .split('|')
    .map(part => part.trim())
    .filter(Boolean);
}

/** Normalizes `.*` to `*` and strips single-character backslash escapes in linear time. */
function normalizeMatcherCore(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch === '\\' && i + 1 < raw.length) {
      out += raw[++i]!;
      continue;
    }
    if (ch === '.' && raw[i + 1] === '*') {
      out += '*';
      i++;
      continue;
    }
    out += ch;
  }
  return out;
}

type CompiledHookBranch = {all: true} | {all: false; wildcard: boolean; effective: string};
const COMPILED_HOOK_MATCHERS = new Map<string, readonly CompiledHookBranch[]>();
const MAX_COMPILED_HOOK_MATCHERS = 256;

function compileHookMatcher(trimmed: string): readonly CompiledHookBranch[] {
  const cached = COMPILED_HOOK_MATCHERS.get(trimmed);
  if (cached) return cached;
  const compiled: CompiledHookBranch[] = [];
  for (const rawBranch of expandMatcherBranches(trimmed)) {
    const branch = rawBranch.trim();
    if (!branch) continue;
    if (branch === '*' || branch === '.*' || branch === '^.*$') {
      compiled.push({all: true});
      continue;
    }
    const hasCaret = branch.startsWith('^');
    const hasDollar = branch.endsWith('$') && !branch.endsWith('\\$');
    const rawBody = branch.slice(hasCaret ? 1 : 0, hasDollar ? branch.length - 1 : undefined);
    const core = normalizeMatcherCore(rawBody);
    if (core === '*') {
      compiled.push({all: true});
      continue;
    }
    let effective = core;
    if (hasCaret && !hasDollar && !effective.endsWith('*')) effective += '*';
    if (!hasCaret && hasDollar && !effective.startsWith('*')) effective = `*${effective}`;
    compiled.push({all: false, wildcard: effective.includes('*'), effective});
  }
  if (COMPILED_HOOK_MATCHERS.size >= MAX_COMPILED_HOOK_MATCHERS) {
    const oldest = COMPILED_HOOK_MATCHERS.keys().next().value;
    if (oldest !== undefined) COMPILED_HOOK_MATCHERS.delete(oldest);
  }
  COMPILED_HOOK_MATCHERS.set(trimmed, compiled);
  return compiled;
}

function matchCompiledBranch(branch: CompiledHookBranch, candidate: string): boolean {
  if (branch.all) return true;
  return branch.wildcard ? matchWildcard(branch.effective, candidate) : branch.effective === candidate;
}

/**
 * Matches a hook `matcher` (`*`, `.*`, `Bash|Edit`, `^(Bash|Edit)$`, `^Bash$`, `mcp__github__*`, or exact name)
 * against a tool name and its Claude Code canonical aliases using linear-time matching (zero ReDoS).
 */
export function matchesHookMatcher(matcher: string | undefined, toolName: string | undefined): boolean {
  if (!matcher) return true;
  const trimmed = matcher.trim();
  if (!trimmed || trimmed === '*' || trimmed === '.*' || trimmed === '^.*$') return true;
  if (!toolName) return false;
  const branches = compileHookMatcher(trimmed);
  const candidates = HOOK_TOOL_ALIASES[toolName];
  if (!candidates) {
    for (let i = 0; i < branches.length; i++) {
      if (matchCompiledBranch(branches[i]!, toolName)) return true;
    }
    return false;
  }
  for (let i = 0; i < branches.length; i++) {
    const branch = branches[i]!;
    if (branch.all) return true;
    for (let j = 0; j < candidates.length; j++) {
      if (matchCompiledBranch(branch, candidates[j]!)) return true;
    }
  }
  return false;
}

const HOOK_MATCHER_EVENT_SET = new Set<string>(HOOK_EVENTS_WITH_MATCHERS);

/**
 * Matches a hook `matcher` against the event-specific target (tool aliases for tool hooks,
 * exact/wildcard/anchored `|` branches for session/compaction/subagent hooks, or wildcard for unmatched events).
 */
export function matchesHookEventMatcher(
  event: HookEventName,
  matcher: string | undefined,
  target: string | undefined,
): boolean {
  if (
    event === 'PreToolUse' ||
    event === 'PostToolUse' ||
    event === 'PostToolUseFailure' ||
    event === 'PermissionRequest'
  ) {
    return matchesHookMatcher(matcher, target);
  }
  if (!HOOK_MATCHER_EVENT_SET.has(event)) return true;
  if (!matcher) return true;
  const trimmed = matcher.trim();
  if (!trimmed || trimmed === '*' || trimmed === '.*' || trimmed === '^.*$') return true;
  if (!target) return false;
  const branches = compileHookMatcher(trimmed);
  for (let i = 0; i < branches.length; i++) {
    if (matchCompiledBranch(branches[i]!, target)) return true;
  }
  return false;
}

function canonicalVariants(base: string): string[] {
  const cleaned = posix.normalize(base.replace(/\\/g, '/')).replace(/\/+$/, '') || '/';
  const variants = [cleaned];
  try {
    const real = realpathSync.native(base).replace(/\\/g, '/').replace(/\/+$/, '') || '/';
    if (!variants.includes(real)) variants.push(real);
  } catch {
    /* non-existent path in unit tests keeps its logical base */
  }
  return variants;
}

function normalizeAbsoluteGlob(raw: string): string {
  const normalized = posix.normalize(raw.replace(/\\/g, '/'));
  return normalized.length > 1 ? normalized.replace(/\/+$/, '') : normalized;
}

/** Absolute filesystem globs the OS sandbox must hide or protect, from `Read(...)`/`Edit(...)` rules. */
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
