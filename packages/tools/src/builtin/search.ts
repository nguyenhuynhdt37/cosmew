import {lstatSync, readdirSync} from 'node:fs';
import {isAbsolute, join, relative, sep} from 'node:path';
import {z} from 'zod';
import {readDecision, type ToolDispatcherOptions} from '../context/main';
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
    'Glob files (**/*), newest first. Skips .git/ignored; max 100. Path defaults to "."; external paths ask.',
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
    'Ripgrep Rust regex. Honors .gitignore; skips binary, secret and protected files. Default: path ".", content path:line:text, head_limit 100. type: rg file types.',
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

/** Đầu vào grep dưới dạng truy vấn backend. */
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

/** Cắt gọn dòng grep quá dài nhưng vẫn giữ phần khớp đầu tiên cùng ngữ cảnh kề cận. */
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

  // Điểm mã bổ trợ ở chỉ số liền trước nghĩa là ranh giới đang tách đôi cặp surrogate của nó.
  if ((text.codePointAt(start - 1) ?? 0) > 0xffff) start += validMatch && start === submatch.start ? -1 : 1;
  if ((text.codePointAt(end - 1) ?? 0) > 0xffff) end += validMatch && end <= submatch.end ? 1 : -1;

  return {text: (start > 0 ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : ''), clipped: true};
}

/** Số dòng tối thiểu trên cùng một trang để nhóm đường dẫn tệp thành tiêu đề chung (lossless). */
const GREP_GROUP_MIN_LINES = 3;

type GrepContentEntry =
  {kind: 'sep'} | {kind: 'line'; path: string; line: number; marker: ':' | '-'; text: string; clipped: boolean};

/** Kết xuất kết quả backend thành văn bản cho model, phân trang theo head_limit/offset và giới hạn byte. */
export function formatGrep(
  hits: FileHits[],
  input: z.infer<typeof grepInput>,
  base: string,
  notes: string[],
): {status: 'ok'; content: string; target: string; truncated?: true} {
  const mode = input.output_mode ?? 'content';
  const offset = input.offset ?? 0;
  const limit = input.head_limit ?? LIMITS.results;
  let lineClipped = false;

  if (mode === 'files_with_matches' || mode === 'count') {
    const entries: string[] = [];
    for (const hit of hits) {
      entries.push(mode === 'count' ? `${hit.path}:${hit.count}` : hit.path);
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
        ? [
            `showing entries ${offset + 1}-${offset + shown} of ${entries.length}; continue with offset ${offset + shown}`,
          ]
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
      ...(more || notes.some(n => n.includes('cut short')) ? {truncated: true as const} : {}),
    };
  }

  const entries: GrepContentEntry[] = [];
  for (const hit of hits) {
    let previous = -1;
    for (const entry of hit.lines) {
      if (entries.length && (previous === -1 || entry.line > previous + 1)) entries.push({kind: 'sep'});
      const {text, clipped} = clipLineAroundMatch(entry.text, LIMITS.lineChars, entry.submatch);
      if (clipped && entries.length >= offset && entries.length < offset + limit) lineClipped = true;
      entries.push({
        kind: 'line',
        path: hit.path,
        line: entry.line,
        marker: entry.match ? ':' : '-',
        text,
        clipped,
      });
      previous = entry.line;
    }
  }

  const page = entries.slice(offset, offset + limit);
  const fileLineCounts = new Map<string, number>();
  for (const item of page) {
    if (item.kind === 'line') fileLineCounts.set(item.path, (fileLineCounts.get(item.path) ?? 0) + 1);
  }
  const groupedPaths = new Set<string>();
  for (const [path, count] of fileLineCounts) {
    if (count >= GREP_GROUP_MIN_LINES) groupedPaths.add(path);
  }

  const rendered: string[] = [];
  let usedBytes = 0;
  let shown = 0;
  let activeGroup: string | undefined;
  let budgetCut = false;

  for (const item of page) {
    if (item.kind === 'sep') {
      const sepCost = 2 + (rendered.length ? 1 : 0);
      if (usedBytes + sepCost > LIMITS.readOutputBytes) {
        if (shown === 0) {
          rendered.push('--');
          shown = 1;
        }
        budgetCut = true;
        break;
      }
      rendered.push('--');
      usedBytes += sepCost;
      shown++;
      continue;
    }

    const suffix = item.clipped ? ' [line truncated]' : '';
    const isGrouped = groupedPaths.has(item.path);
    const block = isGrouped
      ? [...(activeGroup !== item.path ? [`${item.path}:`] : []), `${item.line}${item.marker}${item.text}${suffix}`]
      : [`${item.path}${item.marker}${item.line}${item.marker}${item.text}${suffix}`];
    const blockText = block.join('\n');
    const blockBytes = Buffer.byteLength(blockText, 'utf8') + (rendered.length ? 1 : 0);
    if (usedBytes + blockBytes > LIMITS.readOutputBytes) {
      if (shown === 0) {
        rendered.push(clipBytes(blockText, LIMITS.readOutputBytes).text);
        shown = 1;
      }
      budgetCut = true;
      break;
    }
    rendered.push(...block);
    usedBytes += blockBytes;
    activeGroup = isGrouped ? item.path : undefined;
    shown++;
  }

  const more = offset + shown < entries.length;
  const all = [
    ...(more
      ? [`showing entries ${offset + 1}-${offset + shown} of ${entries.length}; continue with offset ${offset + shown}`]
      : []),
    ...notes,
  ];
  const body = !entries.length
    ? 'No matches.'
    : !page.length
      ? `[offset ${offset} is past the ${entries.length} entries]`
      : rendered.join('\n');
  return {
    status: 'ok',
    content: body + (all.length ? `\n\n[${all.join('; ')}]` : ''),
    target: base,
    ...(more || budgetCut || lineClipped || notes.some(n => n.includes('cut short')) ? {truncated: true as const} : {}),
  };
}

/** Các tệp dưới thư mục được cấp quyền. Bỏ qua `.git` và không theo symlink. Đường dẫn là tuyệt đối. */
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
      if (entry.name.toLowerCase() === '.git' || entry.isSymbolicLink()) continue;
      const absolute = join(dir, entry.name);
      if (entry.isDirectory()) walk(absolute);
      else if (entry.isFile()) files.push(absolute.split(sep).join('/'));
      if (incomplete) return;
    }
  };
  walk(root);
  return {files, incomplete};
}

/** Các tệp dưới `base` (thư mục hoặc tệp đã phân giải) khớp `pattern`. Đường dẫn dự án giữ tương đối; thư mục cấp quyền dùng tuyệt đối. */
export function candidateFiles(
  workspace: WorkspaceRoot,
  base: ResolvedPath,
  pattern: string | undefined,
  deadline: number,
): {files: string[]; incomplete: boolean} {
  const gitInternal = (path: string) => path.split('/').some(part => part.toLowerCase() === '.git');
  // Một tệp đơn tự làm danh sách ứng viên của chính nó (glob tương đối theo thư mục nên không áp dụng).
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

/** Sửa đổi gần nhất đứng trước (như Claude Code Glob) để tệp đang làm nổi lên sớm; bằng nhau xếp theo đường dẫn. */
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

/** Kiểm tra tính hợp lệ regex từ người dùng/model trước khi gửi sang search worker. */
export function compilePattern(pattern: string, ignoreCase?: boolean): RegExp | null {
  try {
    return new RegExp(pattern, ignoreCase ? 'i' : '');
  } catch {
    return null;
  }
}
