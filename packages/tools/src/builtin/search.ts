import {lstatSync, readdirSync} from 'node:fs';
import {isAbsolute, join, relative, sep} from 'node:path';
import {z} from 'zod';
import {readDecision, type ToolDispatcherOptions} from '../context';
import {listWorkspaceFiles, type ResolvedPath, type WorkspaceRoot} from '@cosmew/workspace';
import {LIMITS, clipBytes} from '../limits';
import type {FileHits, GrepQuery} from './ripgrep';

export const globInput = z.strictObject({
  pattern: z.string().min(1).max(LIMITS.patternChars).optional(),
  path: z.string().min(1).max(1024).optional(),
});

export const globDescriptor = {
  name: 'glob',
  description:
    'Glob files (**/* by default), newest first. Skips .git and ignored paths; max 100. Path defaults to "."; external prompts.',
  inputSchema: {
    type: 'object',
    properties: {
      pattern: {type: 'string'},
      path: {type: 'string'},
    },
    additionalProperties: false,
  },
  capability: 'fs.read' as const,
  parallel: true,
};

export const grepInput = z.strictObject({
  pattern: z.string().min(1).max(LIMITS.patternChars),
  path: z.string().min(1).max(1024).optional(),
  glob: z.string().min(1).max(LIMITS.patternChars).optional(),
  type: z
    .string()
    .regex(/^[A-Za-z0-9_+-]{1,40}$/)
    .optional(),
  ignoreCase: z.boolean().optional(),
  output_mode: z.enum(['content', 'files_with_matches', 'count']).optional(),
  context: z.number().int().min(0).max(LIMITS.grepContext).optional(),
  before: z.number().int().min(0).max(LIMITS.grepContext).optional(),
  after: z.number().int().min(0).max(LIMITS.grepContext).optional(),
  multiline: z.boolean().optional(),
  head_limit: z.number().int().min(1).max(LIMITS.grepEntries).optional(),
  offset: z.number().int().min(0).optional(),
});

export const grepDescriptor = {
  name: 'grep',
  description:
    'Ripgrep Rust regex. Honors .gitignore; skips binary, secret and protected files. Defaults: path ".", content as path:line:text, head_limit 100. type uses rg file types.',
  inputSchema: {
    type: 'object',
    properties: {
      pattern: {type: 'string'},
      path: {type: 'string'},
      glob: {type: 'string'},
      type: {type: 'string'},
      ignoreCase: {type: 'boolean'},
      output_mode: {type: 'string', enum: ['content', 'files_with_matches', 'count']},
      context: {type: 'integer', minimum: 0, maximum: LIMITS.grepContext},
      before: {type: 'integer', minimum: 0, maximum: LIMITS.grepContext},
      after: {type: 'integer', minimum: 0, maximum: LIMITS.grepContext},
      multiline: {type: 'boolean'},
      head_limit: {type: 'integer', minimum: 1, maximum: LIMITS.grepEntries},
      offset: {type: 'integer', minimum: 0},
    },
    required: ['pattern'],
    additionalProperties: false,
  },
  capability: 'fs.read' as const,
  parallel: true,
};

/** The grep input as a backend query. */
export function grepQuery(input: z.infer<typeof grepInput>): GrepQuery {
  return {
    pattern: input.pattern,
    glob: input.glob,
    type: input.type,
    ignoreCase: input.ignoreCase,
    multiline: input.multiline,
    mode: input.output_mode ?? 'content',
    before: input.before ?? input.context ?? 0,
    after: input.after ?? input.context ?? 0,
  };
}

/** Clip a long grep line while keeping its first match and nearby context visible. */
export function clipLineAroundMatch(
  text: string,
  maxChars: number,
  submatch?: {start: number; end: number},
): {text: string; clipped: boolean} {
  if (text.length <= maxChars) return {text, clipped: false};
  if (maxChars === 0) return {text: '…', clipped: true};

  const validMatch =
    submatch &&
    Number.isInteger(submatch.start) &&
    Number.isInteger(submatch.end) &&
    submatch.start >= 0 &&
    submatch.start <= submatch.end &&
    submatch.end <= text.length;
  let start = 0;
  if (validMatch && submatch.end > maxChars) {
    const matchLength = submatch.end - submatch.start;
    const leading = matchLength > maxChars ? Math.floor(maxChars / 4) : Math.floor((maxChars - matchLength) / 2);
    start = Math.max(0, Math.min(submatch.start - leading, text.length - maxChars));
  }
  let end = start + maxChars;

  // A supplementary code point at the preceding index means the boundary splits its surrogate pair.
  if ((text.codePointAt(start - 1) ?? 0) > 0xffff) start += validMatch && start === submatch.start ? -1 : 1;
  if ((text.codePointAt(end - 1) ?? 0) > 0xffff) end += validMatch && end <= submatch.end ? 1 : -1;

  return {text: (start > 0 ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : ''), clipped: true};
}

/** Render backend hits as model text, paged by head_limit/offset and bounded in bytes. */
export function formatGrep(
  hits: FileHits[],
  input: z.infer<typeof grepInput>,
  base: string,
  notes: string[],
  qaReadPaths?: true,
): {status: 'ok'; content: string; target: string; truncated?: true; readPaths?: string[]} {
  const mode = input.output_mode ?? 'content';
  const entries: string[] = [];
  const paths = qaReadPaths ? new Map<number, string>() : undefined;
  const offset = input.offset ?? 0;
  const limit = input.head_limit ?? LIMITS.results;
  let lineClipped = false;
  for (const hit of hits) {
    if (mode === 'files_with_matches' || mode === 'count') {
      paths?.set(entries.length, hit.path);
      entries.push(mode === 'count' ? `${hit.path}:${hit.count}` : hit.path);
    } else {
      let previous = -1;
      for (const entry of hit.lines) {
        if (entries.length && previous !== -1 && entry.line > previous + 1) entries.push('--');
        else if (entries.length && previous === -1) entries.push('--');
        const {text, clipped} = clipLineAroundMatch(entry.text, LIMITS.lineChars, entry.submatch);
        if (clipped && entries.length >= offset && entries.length < offset + limit) lineClipped = true;
        const marker = entry.match ? ':' : '-';
        paths?.set(entries.length, hit.path);
        entries.push(`${hit.path}${marker}${entry.line}${marker}${text}${clipped ? ' [line truncated]' : ''}`);
        previous = entry.line;
      }
    }
  }
  const page = entries.slice(offset, offset + limit);
  const clipped = clipBytes(page.join('\n'), LIMITS.readOutputBytes);
  const lastNewline = clipped.clipped ? clipped.text.lastIndexOf('\n') : -1;
  const shown = clipped.clipped
    ? lastNewline >= 0
      ? clipped.text.slice(0, lastNewline).split('\n').length
      : 1
    : page.length;
  const more = offset + shown < entries.length;
  const all = [
    ...(more
      ? [`showing entries ${offset + 1}-${offset + shown} of ${entries.length}; continue with offset ${offset + shown}`]
      : []),
    ...notes,
  ];
  const body = !entries.length
    ? mode === 'files_with_matches'
      ? 'No files matched.'
      : 'No matches.'
    : !page.length
      ? `[offset ${offset} is past the ${entries.length} entries]`
      : clipped.clipped
        ? lastNewline >= 0
          ? clipped.text.slice(0, lastNewline)
          : clipped.text
        : clipped.text;
  return {
    status: 'ok',
    content: body + (all.length ? `\n\n[${all.join('; ')}]` : ''),
    target: base,
    ...(paths
      ? {
          readPaths: [
            ...new Set(
              [...paths].flatMap(([index, path]) => (index >= offset && index < offset + shown ? [path] : [])),
            ),
          ].slice(0, 64),
        }
      : {}),
    ...(more || lineClipped || notes.some(n => n.includes('cut short')) ? {truncated: true as const} : {}),
  };
}

/** Files under a granted directory. Skips `.git` and does not follow symlinks. Paths are absolute. */
function listGrantedFiles(root: string, deadline: number): {files: string[]; incomplete: boolean} {
  const files: string[] = [];
  let incomplete = false;
  const walk = (dir: string) => {
    if (Date.now() > deadline || files.length >= 50000) {
      incomplete = true;
      return;
    }
    let entries;
    try {
      entries = readdirSync(dir, {withFileTypes: true});
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === '.git' || entry.isSymbolicLink()) continue;
      const absolute = join(dir, entry.name);
      if (entry.isDirectory()) walk(absolute);
      else if (entry.isFile()) files.push(absolute.split(sep).join('/'));
      if (incomplete) return;
    }
  };
  walk(root);
  return {files, incomplete};
}

/** Files under `base` (a resolved directory or file) that match `pattern`. Project paths stay relative; granted paths are absolute. */
export function candidateFiles(
  workspace: WorkspaceRoot,
  base: ResolvedPath,
  pattern: string | undefined,
  deadline: number,
): {files: string[]; incomplete: boolean} {
  const gitInternal = (path: string) => path === '.git' || path.startsWith('.git/') || path.split('/').includes('.git');
  // A single file is its own candidate list (the glob is relative to a directory and does not apply).
  if (base.kind === 'file') return {files: gitInternal(base.relative) ? [] : [base.relative], incomplete: false};
  if (base.root !== workspace.root) {
    const listing = listGrantedFiles(base.absolute, deadline);
    const glob = pattern ? new Bun.Glob(pattern) : null;
    const files = listing.files.filter(absolute => {
      const rel = relative(base.absolute, absolute).split(sep).join('/');
      return !gitInternal(rel) && (!glob || glob.match(rel));
    });
    return {files, incomplete: listing.incomplete};
  }
  const listing = listWorkspaceFiles(workspace, {directory: base.relative, deadline});
  const prefix = base.relative === '.' ? '' : base.relative + '/';
  const glob = pattern ? new Bun.Glob(pattern) : null;
  const files = listing.files.filter(
    path => path.startsWith(prefix) && !gitInternal(path) && (!glob || glob.match(path.slice(prefix.length))),
  );
  return {files, incomplete: listing.incomplete};
}

export function runGlob(
  workspace: WorkspaceRoot,
  base: ResolvedPath,
  input: z.infer<typeof globInput>,
  stateDirectory?: string,
  readPolicy?: ToolDispatcherOptions['readPolicy'],
): {content: string; truncated: boolean} {
  const {files, incomplete} = candidateFiles(workspace, base, input.pattern ?? '**/*', Date.now() + LIMITS.deadlineMs);
  const visible = newestFirst(
    workspace.root,
    files.filter(path => {
      const absolute = isAbsolute(path) ? path : join(workspace.root, path);
      return readDecision({stateDirectory, readPolicy}, path, absolute).effect !== 'deny';
    }),
  );
  const shown = visible.slice(0, LIMITS.results);
  const truncated = visible.length > shown.length || incomplete;
  if (!shown.length)
    return {
      content: incomplete
        ? 'No files matched in the scanned paths. Listing cut short; narrow the path.'
        : 'No files matched.',
      truncated: incomplete,
    };
  return {
    content:
      shown.join('\n') +
      (truncated
        ? `\n\n[showing ${shown.length} of ${visible.length}${incomplete ? '+' : ''} files; narrow the pattern or path]`
        : ''),
    truncated,
  };
}

/** Most recently modified first (Claude Code Glob), so files being worked on surface early; ties by path. */
function newestFirst(root: string, paths: string[]): string[] {
  const modified = new Map<string, number>();
  for (const path of paths) {
    try {
      modified.set(path, lstatSync(isAbsolute(path) ? path : join(root, path)).mtimeMs);
    } catch {
      modified.set(path, 0);
    }
  }
  return [...paths].sort((a, b) => modified.get(b)! - modified.get(a)! || (a < b ? -1 : a > b ? 1 : 0));
}

/** Validate a user/model regex before it reaches the search worker. */
export function compilePattern(pattern: string, ignoreCase?: boolean): RegExp | null {
  try {
    return new RegExp(pattern, ignoreCase ? 'i' : '');
  } catch {
    return null;
  }
}
