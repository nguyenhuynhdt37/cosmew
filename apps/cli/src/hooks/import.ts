import {constants, closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename, dirname, isAbsolute, join, relative, resolve, sep} from 'node:path';
import {
  HOOK_EVENTS,
  describeHookFlags,
  type HookEventName,
  type HookHandlerDefinition,
  type HookImportCandidate,
  type HookImportSource,
  type HookImportSourceId,
  type HooksConfig,
} from '@cosmew/contracts';
import {parseHooksRecord, parseStandaloneHooksFile} from '@cosmew/security';

export const MAX_HOOK_IMPORT_FILE_BYTES = 256 * 1024;
const MAX_SUMMARY_CHARS = 160;

type HookImportFileFormat = 'settings' | 'standalone';

interface HookSourceSpec {
  id: HookImportSourceId;
  label: string;
  filename: string;
  format: HookImportFileFormat;
  untrustedWorkspace?: boolean;
}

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

/** Read a bounded regular file and refuse symlinks at the final component or TOCTOU swaps. */
export function readBoundedHookFile(path: string, limit = MAX_HOOK_IMPORT_FILE_BYTES): string {
  const before = lstatSync(path);
  if (!before.isFile()) throw new Error('Expected a regular file, without a symbolic link.');
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || before.dev !== stat.dev || before.ino !== stat.ino) {
      throw new Error('The file changed during discovery.');
    }
    if (stat.size > limit) throw new Error(`File exceeds ${limit / 1024} KiB.`);
    const buffer = Buffer.alloc(limit + 1);
    let length = 0;
    while (length < buffer.length) {
      const read = readSync(fd, buffer, length, buffer.length - length, null);
      if (!read) break;
      length += read;
    }
    if (length > limit) throw new Error(`File exceeds ${limit / 1024} KiB.`);
    return buffer.subarray(0, length).toString('utf8');
  } finally {
    closeSync(fd);
  }
}

/** Formats a concise single-line summary for a validated hook handler definition. */
export function summarizeHookDefinition(definition: HookHandlerDefinition): string {
  const raw =
    definition.type === 'mcp_tool'
      ? `mcp__${definition.server}__${definition.tool}`
      : definition.type === 'http'
        ? definition.url
        : definition.type === 'prompt' || definition.type === 'agent'
          ? definition.prompt.replace(/\s+/g, ' ').trim()
          : definition.command.replace(/\s+/g, ' ').trim();
  return raw.length > MAX_SUMMARY_CHARS ? raw.slice(0, MAX_SUMMARY_CHARS - 3) + '...' : raw;
}

/** Deterministic deduplication signature across event, matcher, handler type, and target payload. */
export function hookSignature(item: {
  event: HookEventName;
  matcher?: string;
  definition: HookHandlerDefinition;
}): string {
  const matcher = item.matcher?.trim() || '';
  const def = item.definition;
  if (def.type === 'command') {
    return JSON.stringify([item.event, matcher, def.type, def.command.trim(), def.commandWindows?.trim() ?? '']);
  }
  if (def.type === 'http') {
    return JSON.stringify([item.event, matcher, def.type, def.url.trim()]);
  }
  if (def.type === 'mcp_tool') {
    return JSON.stringify([item.event, matcher, def.type, def.server, def.tool]);
  }
  return JSON.stringify([
    item.event,
    matcher,
    def.type,
    def.prompt.replace(/\s+/g, ' ').trim(),
    def.model?.trim() ?? '',
  ]);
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
  if (!isPlainRecord(raw.hooks)) {
    return {hooks: {}, problems: ['hooks must be an object']};
  }
  return {hooks: parseHooksRecord(raw.hooks, problems, 'hooks'), problems};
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
      const entry = entries[matcherIndex]!;
      for (let handlerIndex = 0; handlerIndex < entry.hooks.length; handlerIndex++) {
        const definition = entry.hooks[handlerIndex]!;
        const flags = describeHookFlags(definition);
        if (definition.enabled === false) flags.push('disabled');
        candidates.push({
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
  }
  return candidates;
}

/**
 * Discovers importable hook definitions from user-level Claude Code and Codex configs.
 * Repository `.claude/settings.json` is scanned only when `options.includeWorkspace` is explicitly
 * true, and every discovered entry is flagged `untrustedWorkspace: true` for read-only preview.
 */
export function discoverHookImports(
  existingSignatures: ReadonlySet<string>,
  workspace: string,
  options: {
    includeWorkspace?: boolean;
    home?: string;
    platform?: NodeJS.Platform;
    environment?: Readonly<Record<string, string | undefined>>;
  } = {},
): HookImportSource[] {
  const environment = options.environment ?? process.env;
  const platform = options.platform ?? process.platform;
  const home = resolve(
    options.home ?? (platform === 'win32' ? environment.USERPROFILE : environment.HOME) ?? homedir(),
  );
  const resolvedWorkspace = resolve(workspace);
  const root = canonical(resolvedWorkspace);
  const codexHome = environment.CODEX_HOME?.trim() || join(home, '.codex');

  const specs: HookSourceSpec[] = [
    {
      id: 'claude-code',
      label: 'Claude Code',
      filename: join(home, '.claude', 'settings.json'),
      format: 'settings',
    },
    {
      id: 'codex',
      label: 'Codex',
      filename: join(codexHome, 'hooks.json'),
      format: 'standalone',
    },
  ];
  if (options.includeWorkspace === true) {
    specs.push({
      id: 'claude-project',
      label: 'Claude Code (Project)',
      filename: join(resolvedWorkspace, '.claude', 'settings.json'),
      format: 'settings',
      untrustedWorkspace: true,
    });
  }

  const missing = new Set<HookImportSource>();
  const sources = specs.map(spec => {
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
      if (!spec.untrustedWorkspace) {
        if (inside(resolvedWorkspace, absolute) || inside(root, absolute)) {
          source.problems.push('Skipped a configuration path inside the workspace.');
          return source;
        }
        const target = join(realpathSync(dirname(absolute)), basename(absolute));
        if (inside(root, target)) {
          source.problems.push('Skipped a configuration path inside the workspace.');
          return source;
        }
        const parsed = parseImportFileText(readBoundedHookFile(target, MAX_HOOK_IMPORT_FILE_BYTES), spec.format);
        source.problems = parsed.problems;
        source.candidates = buildCandidates(spec.id, spec.label, parsed.hooks, existingSignatures, false);
      } else {
        const target = join(realpathSync(dirname(absolute)), basename(absolute));
        if (!inside(root, target)) {
          source.problems.push('Skipped a workspace configuration path resolving outside the workspace.');
          return source;
        }
        const parsed = parseImportFileText(readBoundedHookFile(target, MAX_HOOK_IMPORT_FILE_BYTES), spec.format);
        source.problems = parsed.problems;
        source.candidates = buildCandidates(spec.id, spec.label, parsed.hooks, existingSignatures, true);
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      // An absent file is the normal case (the tool is not installed); it is not a problem to show.
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        missing.add(source);
        return source;
      }
      source.problems.push(
        code
          ? 'Hook configuration file could not be read.'
          : error instanceof Error
            ? error.message
            : 'Hook configuration file could not be read.',
      );
    }
    return source;
  });

  return sources.filter(source => !missing.has(source));
}
