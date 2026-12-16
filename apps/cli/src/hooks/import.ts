import {realpathSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename, dirname, isAbsolute, join, relative, resolve, sep} from 'node:path';
import {
  HOOK_EVENTS,
  describeHookFlags,
  type HookEventName,
  type HookImportCandidate,
  type HookImportSource,
  type HookImportSourceId,
  type HookMatcherEntry,
  type HooksConfig,
} from '@cosmew/contracts';
import {parseHooksRecord, parseStandaloneHooksFile} from '@cosmew/security';
import {MAX_HOOK_IMPORT_FILE_BYTES, hookSignature, readBoundedHookFile, summarizeHookDefinition} from './signatures';
import type {DiscoverHookImportsOptions, HookImportFileFormat, HookSourceSpec} from './types';

export {MAX_HOOK_IMPORT_FILE_BYTES, hookSignature, readBoundedHookFile, summarizeHookDefinition};

function inside(root: string, path: string): boolean {
  const suffix = relative(root, path);
  return !isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith('..' + sep);
}

function canonical(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseImportFileText(text: string, format: HookImportFileFormat): {hooks: HooksConfig; problems: string[]} {
  if (format === 'standalone') {
    const parsed = parseStandaloneHooksFile(text);
    return {hooks: parsed.hooks, problems: parsed.diagnostics};
  }
  const problems: string[] = [];
  if (!text.trim()) return {hooks: {}, problems};
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return {hooks: {}, problems: ['not valid JSON; the file is ignored']};
  }
  if (!isPlainRecord(raw)) {
    return {hooks: {}, problems: ['the top level must be an object; the file is ignored']};
  }
  if (raw.hooks === undefined) return {hooks: {}, problems};
  if (!isPlainRecord(raw.hooks)) return {hooks: {}, problems: ['hooks must be an object']};
  return {hooks: parseHooksRecord(raw.hooks, problems, 'hooks'), problems};
}

function appendMatcherCandidates(
  out: HookImportCandidate[],
  sourceId: HookImportSourceId,
  origin: string,
  event: HookEventName,
  matcherIndex: number,
  entry: HookMatcherEntry,
  existingSignatures: ReadonlySet<string>,
  untrustedWorkspace: boolean,
): void {
  for (let handlerIndex = 0; handlerIndex < entry.hooks.length; handlerIndex++) {
    const definition = entry.hooks[handlerIndex]!;
    const flags = describeHookFlags(definition);
    if (definition.enabled === false) flags.push('disabled');
    out.push({
      id: `${sourceId}:${event}:${matcherIndex}:${handlerIndex}`,
      event,
      ...(entry.matcher ? {matcher: entry.matcher} : {}),
      definition,
      summary: summarizeHookDefinition(definition),
      flags,
      alreadyConfigured: existingSignatures.has(hookSignature({event, matcher: entry.matcher, definition})),
      ...(untrustedWorkspace ? {untrustedWorkspace: true} : {}),
      origin,
    });
  }
}

function buildCandidates(
  sourceId: HookImportSourceId,
  origin: string,
  hooks: HooksConfig,
  existingSignatures: ReadonlySet<string>,
  untrustedWorkspace: boolean,
): HookImportCandidate[] {
  const candidates: HookImportCandidate[] = [];
  for (const event of HOOK_EVENTS) {
    const entries = hooks[event] ?? [];
    for (let matcherIndex = 0; matcherIndex < entries.length; matcherIndex++) {
      appendMatcherCandidates(
        candidates,
        sourceId,
        origin,
        event,
        matcherIndex,
        entries[matcherIndex]!,
        existingSignatures,
        untrustedWorkspace,
      );
    }
  }
  return candidates;
}

function buildImportSourceSpecs(
  home: string,
  resolvedWorkspace: string,
  codexHome: string,
  includeWorkspace: boolean,
): HookSourceSpec[] {
  const specs: HookSourceSpec[] = [
    {id: 'claude-code', label: 'Claude Code', filename: join(home, '.claude', 'settings.json'), format: 'settings'},
    {id: 'codex', label: 'Codex', filename: join(codexHome, 'hooks.json'), format: 'standalone'},
  ];
  if (includeWorkspace) {
    specs.push({
      id: 'claude-project',
      label: 'Claude Code (Project)',
      filename: join(resolvedWorkspace, '.claude', 'settings.json'),
      format: 'settings',
      untrustedWorkspace: true,
    });
  }
  return specs;
}

function resolveScopedImportTarget(
  spec: HookSourceSpec,
  absolute: string,
  resolvedWorkspace: string,
  root: string,
): {ok: true; target: string} | {ok: false; problem: string} {
  if (!spec.untrustedWorkspace) {
    if (inside(resolvedWorkspace, absolute) || inside(root, absolute)) {
      return {ok: false, problem: 'Skipped a configuration path inside the workspace.'};
    }
    const target = join(realpathSync(dirname(absolute)), basename(absolute));
    if (inside(root, target)) {
      return {ok: false, problem: 'Skipped a configuration path inside the workspace.'};
    }
    return {ok: true, target};
  }
  const target = join(realpathSync(dirname(absolute)), basename(absolute));
  if (!inside(root, target)) {
    return {ok: false, problem: 'Skipped a workspace configuration path resolving outside the workspace.'};
  }
  return {ok: true, target};
}

function scanImportSource(
  spec: HookSourceSpec,
  home: string,
  resolvedWorkspace: string,
  root: string,
  existingSignatures: ReadonlySet<string>,
): HookImportSource | undefined {
  const absolute = resolve(spec.filename);
  const displayPath = inside(home, absolute) ? '~/' + relative(home, absolute).split(sep).join('/') : absolute;
  const source: HookImportSource = {
    id: spec.id,
    label: spec.label,
    path: displayPath,
    ...(spec.untrustedWorkspace ? {untrustedWorkspace: true} : {}),
    candidates: [],
    problems: [],
  };
  try {
    const resolved = resolveScopedImportTarget(spec, absolute, resolvedWorkspace, root);
    if (!resolved.ok) {
      source.problems.push(resolved.problem);
      return source;
    }
    const parsed = parseImportFileText(readBoundedHookFile(resolved.target, MAX_HOOK_IMPORT_FILE_BYTES), spec.format);
    source.problems = parsed.problems;
    source.candidates = buildCandidates(
      spec.id,
      spec.label,
      parsed.hooks,
      existingSignatures,
      Boolean(spec.untrustedWorkspace),
    );
    return source;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // Tệp không tồn tại là trường hợp bình thường (công cụ chưa được cài); không phải lỗi cần hiển thị.
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined;
    source.problems.push(
      code
        ? 'Hook configuration file could not be read.'
        : error instanceof Error
          ? error.message
          : 'Hook configuration file could not be read.',
    );
    return source;
  }
}

/**
 * Tìm các định nghĩa hook có thể nhập từ cấu hình Claude Code và Codex cấp người dùng.
 * Chỉ quét `.claude/settings.json` của repository khi `options.includeWorkspace` là true tường minh,
 * và mọi mục tìm thấy đều gắn cờ `untrustedWorkspace: true` để chỉ xem trước dạng chỉ đọc.
 */
export function discoverHookImports(
  existingSignatures: ReadonlySet<string>,
  workspace: string,
  options: DiscoverHookImportsOptions = {},
): HookImportSource[] {
  const environment = options.environment ?? process.env;
  const platform = options.platform ?? process.platform;
  const home = resolve(
    options.home ?? (platform === 'win32' ? environment.USERPROFILE : environment.HOME) ?? homedir(),
  );
  const resolvedWorkspace = resolve(workspace);
  const root = canonical(resolvedWorkspace);
  const codexHome = environment.CODEX_HOME?.trim() || join(home, '.codex');
  const specs = buildImportSourceSpecs(home, resolvedWorkspace, codexHome, options.includeWorkspace === true);
  const sources: HookImportSource[] = [];
  for (const spec of specs) {
    const scanned = scanImportSource(spec, home, resolvedWorkspace, root, existingSignatures);
    if (scanned) sources.push(scanned);
  }
  return sources;
}
