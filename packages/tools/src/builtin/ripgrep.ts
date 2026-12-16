import {realpathSync} from 'node:fs';
import {isAbsolute, relative} from 'node:path';
import {readDecision, type ToolDispatcherOptions} from '../context/main';
import type {ResolvedPath, WorkspaceRoot} from '@cosmew/workspace';
import {FutrynError} from '@cosmew/contracts';
import {LIMITS} from '../limits';

/**
 * Backend ripgrep cho tool grep (ADR 0038). rg chỉ liệt kê vị trí khớp; Cosmew vẫn quyết định
 * nội dung model thấy: mọi đường dẫn báo về đều được phân giải lại trong workspace và xét theo
 * policy đọc, nên tệp bí mật, Git và trạng thái Cosmew không bao giờ tới model, còn symlink thoát
 * ra ngoài bị loại. rg chạy không tệp cấu hình, không theo symlink và với môi trường rỗng.
 */

export type GrepMode = 'content' | 'files_with_matches' | 'count';

export interface GrepQuery {
  pattern: string;
  glob?: string;
  type?: string;
  ignoreCase?: boolean;
  multiline?: boolean;
  mode: GrepMode;
  before: number;
  after: number;
}

/** Kết quả của một tệp theo thứ tự rg: dòng khớp và ngữ cảnh, hoặc số lượng khớp. */
export interface FileHits {
  path: string;
  lines: {
    line: number;
    text: string;
    match: boolean;
    /** Vị trí đơn vị mã UTF-16 trong văn bản, với mốc kết thúc không bao gồm. */
    submatch?: {start: number; end: number};
  }[];
  count: number;
}

/** Số byte đầu ra rg đọc trước khi dừng; kết quả vượt ngưỡng được báo là đã cắt ngắn. */
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

/**
 * Tệp thực thi rg dùng được: đường dẫn tuyệt đối ngoài workspace để repository không thể cài sẵn
 * `rg` riêng qua mục PATH tương đối hay cục bộ dự án. `null` nghĩa là dùng bộ tìm kiếm tích hợp.
 */
export function locateRipgrep(workspaceRoot: string, candidate = Bun.which('rg')): string | null {
  if (!candidate || !isAbsolute(candidate)) return null;
  let canonicalWorkspace = workspaceRoot;
  let canonicalCandidate = candidate;
  try {
    canonicalWorkspace = realpathSync.native(workspaceRoot);
  } catch {
    /* giữ gốc thô nếu không khả dụng */
  }
  try {
    canonicalCandidate = realpathSync.native(candidate);
  } catch {
    /* giữ ứng viên thô trong unit test với đường dẫn giả lập */
  }
  for (const [root, target] of [
    [workspaceRoot, candidate],
    [canonicalWorkspace, canonicalCandidate],
  ] as const) {
    const inside = relative(root, target);
    if (!inside.startsWith('..') && !isAbsolute(inside)) return null;
  }
  return candidate;
}

function argsFor(query: GrepQuery, base: ResolvedPath): string[] {
  const args = ['--no-config', '--hidden', '--glob', '!.git', '--max-filesize', '1M', '--color', 'never'];
  args.push('--no-messages');
  if (query.ignoreCase) args.push('--ignore-case');
  if (query.multiline) args.push('--multiline', '--multiline-dotall');
  // Cờ --glob include ghi đè .gitignore trong rg, nên glob của người dùng được áp ở visibleHits.
  if (query.type) args.push('--type', query.type);
  if (query.mode === 'files_with_matches') args.push('--files-with-matches', '--null');
  else if (query.mode === 'count') args.push('--count-matches', '--null', '--with-filename');
  else {
    args.push('--json');
    if (query.before) args.push('--before-context', String(query.before));
    if (query.after) args.push('--after-context', String(query.after));
  }
  args.push('--regexp', query.pattern);
  // Định danh thư mục được cấp quyền là tuyệt đối, nên truyền đường dẫn đó cho rg để in kết quả tuyệt đối.
  if (isAbsolute(base.relative)) args.push('--', base.absolute);
  else if (base.relative !== '.') args.push('--', base.relative);
  return args;
}

/** Thu stdout của rg đến hạn mức byte; dừng rg khi quá hạn, bị huỷ hoặc tràn ngưỡng. */
async function runRg(
  rg: string,
  args: string[],
  cwd: string,
  deadline: number,
  signal?: AbortSignal,
): Promise<{stdout: string; stderr: string; exitCode: number; cut: boolean}> {
  const child = Bun.spawn([rg, ...args], {cwd, env: {}, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe'});
  let timedOut = false;
  const kill = () => child.kill('SIGKILL');
  const timer = setTimeout(
    () => {
      timedOut = true;
      kill();
    },
    Math.max(1, deadline - Date.now()),
  );
  signal?.addEventListener('abort', kill, {once: true});
  const chunks: Uint8Array[] = [];
  let size = 0;
  let cut = false;
  try {
    for await (const chunk of child.stdout) {
      chunks.push(chunk);
      size += chunk.byteLength;
      if (size >= MAX_OUTPUT_BYTES) {
        cut = true;
        kill();
        break;
      }
    }
    const [stderr, exitCode] = await Promise.all([new Response(child.stderr).text(), child.exited]);
    if (signal?.aborted) throw new FutrynError('CANCELLED');
    if (timedOut) throw new FutrynError('TIMEOUT');
    const stdout = new TextDecoder().decode(Buffer.concat(chunks));
    // Luồng bị cắt có thể dừng giữa một bản ghi; loại bỏ phần đuôi dở dang.
    const delimiter = args.includes('--files-with-matches') ? '\0' : '\n';
    return {stdout: cut ? stdout.slice(0, stdout.lastIndexOf(delimiter) + 1) : stdout, stderr, exitCode, cut};
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', kill);
  }
}

type RgJson =
  | {
      type: 'match' | 'context';
      data: {
        path: {text?: string};
        lines: {text?: string};
        line_number: number | null;
        submatches?: {start: number; end: number}[];
      };
    }
  | {type: 'begin' | 'end' | 'summary'; data: unknown};

function utf8ByteOffsetToCharIndex(bytes: Buffer, byteOffset: number): number {
  const clamped = Math.max(0, Math.min(byteOffset, bytes.length));
  return bytes.subarray(0, clamped).toString('utf8').length;
}

function parseHits(stdout: string, mode: GrepMode): FileHits[] {
  const files = new Map<string, FileHits>();
  const entry = (path: string) => {
    let hits = files.get(path);
    if (!hits) files.set(path, (hits = {path, lines: [], count: 0}));
    return hits;
  };
  if (mode === 'files_with_matches') {
    for (const path of stdout.split('\0')) if (path.trim()) entry(path.replace(/^\n/, '')).count = 1;
  } else if (mode === 'count') {
    for (const record of stdout.split('\n')) {
      const at = record.indexOf('\0');
      if (at > 0) entry(record.slice(0, at)).count = Number(record.slice(at + 1)) || 0;
    }
  } else {
    for (const record of stdout.split('\n')) {
      if (!record) continue;
      let event: RgJson;
      try {
        event = JSON.parse(record);
      } catch {
        continue;
      }
      if (event.type !== 'match' && event.type !== 'context') continue;
      // Đường dẫn hoặc dòng không phải UTF-8 về dạng base64 `bytes`; bỏ qua, không bao giờ giải mã lỏng.
      const {path, lines, line_number: first} = event.data;
      if (path.text === undefined || lines.text === undefined || first === null) continue;
      const hits = entry(path.text);
      const match = event.type === 'match';
      const firstMatch = match ? event.data.submatches?.[0] : undefined;
      let submatch: FileHits['lines'][number]['submatch'];
      if (firstMatch) {
        const bytes = Buffer.from(lines.text, 'utf8');
        submatch = {
          start: utf8ByteOffsetToCharIndex(bytes, firstMatch.start),
          end: utf8ByteOffsetToCharIndex(bytes, firstMatch.end),
        };
      }
      const texts = lines.text.replace(/\n$/, '').split('\n');
      let lineStart = 0;
      for (const [i, rawLine] of texts.entries()) {
        const nextLineStart = lineStart + rawLine.length + 1;
        const text = rawLine.replace(/\r$/, '');
        const line: FileHits['lines'][number] = {line: first + i, text, match};
        // Byte xuống dòng thuộc về dòng trước đó. Cắt phạm vi của chúng theo văn bản hiển thị.
        if (submatch && submatch.start < nextLineStart && (submatch.end > lineStart || submatch.start === lineStart)) {
          line.submatch = {
            start: Math.min(text.length, Math.max(0, submatch.start - lineStart)),
            end: Math.min(text.length, submatch.end - lineStart),
          };
        }
        hits.lines.push(line);
        lineStart = nextLineStart;
      }
      if (match) hits.count++;
    }
  }
  return [...files.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** Chỉ giữ các tệp được policy đọc cho phép không cần hỏi; đếm số tệp nghi bí mật đã bỏ qua. */
export function visibleHits(
  workspace: WorkspaceRoot,
  hits: FileHits[],
  stateDirectory: string | undefined,
  filter?: {glob: string; base: string},
  readPolicy?: ToolDispatcherOptions['readPolicy'],
  roots: readonly string[] = [],
): {files: FileHits[]; skippedSecret: number} {
  const files: FileHits[] = [];
  const glob = filter ? new Bun.Glob(filter.glob) : null;
  const prefix = !filter || filter.base === '.' ? '' : filter.base + '/';
  let skippedSecret = 0;
  for (const hit of hits) {
    // Cùng ngữ nghĩa với bộ tìm tích hợp: glob tương đối theo thư mục đang tìm kiếm.
    if (glob && !(hit.path.startsWith(prefix) && glob.match(hit.path.slice(prefix.length)))) continue;
    let file: ResolvedPath;
    try {
      file = workspace.resolve(hit.path, roots);
    } catch {
      continue;
    }
    if (file.kind !== 'file') continue;
    const decision = readDecision({stateDirectory, readPolicy}, file.relative, file.absolute);
    if (decision.effect === 'ask') skippedSecret++;
    if (decision.effect !== 'allow') continue;
    files.push({...hit, path: file.relative});
  }
  return {files, skippedSecret};
}

export async function ripgrepSearch(options: {
  rg: string;
  workspace: WorkspaceRoot;
  base: ResolvedPath;
  query: GrepQuery;
  stateDirectory?: string;
  readPolicy?: ToolDispatcherOptions['readPolicy'];
  deadline: number;
  signal?: AbortSignal;
}): Promise<{files: FileHits[]; skippedSecret: number; cut: boolean} | {error: string}> {
  const {stdout, stderr, exitCode, cut} = await runRg(
    options.rg,
    argsFor(options.query, options.base),
    options.workspace.root,
    options.deadline,
    options.signal,
  );
  // 0 = có kết quả, 1 = không khớp, 2 = lỗi (với --no-messages chỉ báo lỗi nghiêm trọng như mẫu sai).
  if (exitCode === 2 && !stdout.trim() && !cut)
    return {error: (stderr.trim().split('\n').slice(0, 6).join('\n') || 'ripgrep failed').slice(0, LIMITS.lineChars)};
  const roots = options.base.root === options.workspace.root ? [] : [options.base.root];
  const {files, skippedSecret} = visibleHits(
    options.workspace,
    parseHits(stdout, options.query.mode),
    options.stateDirectory,
    options.query.glob && options.base.kind !== 'file'
      ? {glob: options.query.glob, base: options.base.relative}
      : undefined,
    options.readPolicy,
    roots,
  );
  return {files, skippedSecret, cut};
}
