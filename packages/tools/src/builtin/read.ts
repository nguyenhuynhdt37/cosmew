import {basename, extname} from 'node:path';
import {z} from 'zod';
import {looksBinary, type ResolvedPath, type WorkspaceRoot} from '@cosmew/workspace';
import type {ToolDispatcherOptions} from '../context/types';
import {LIMITS} from '../limits';
import {listDirectory, suggestReadPath} from './read-dir-suggest';
import {
  MAX_ATTACHMENT_BYTES,
  MEDIA_SNIFF_BYTES,
  containsRegisteredSecret,
  mediaSummary,
  sniffMedia,
  validMedia,
} from './read-media';
import {renderNotebook} from './read-notebook';
import {readLargeText} from './read-stream';
import {
  clipReadLine,
  decodeUtf16Bom,
  detectUtf16Head,
  hasUtf16Bom,
  pastEndOutcome,
  type ReadOutcome,
  type Utf16Encoding,
} from './read-utf16';

export {decodeUtf16Bom, detectUtf16Head, hasUtf16Bom, suggestReadPath, type ReadOutcome, type Utf16Encoding};

export const readInput = z.strictObject({
  path: z.string().min(1).max(1024),
  /** Dòng/mục đầu tiên đánh số từ 1; số âm đọc N dòng cuối (OpenCode). */
  offset: z
    .number()
    .int()
    .refine(n => n !== 0)
    .optional(),
  limit: z.number().int().min(1).max(LIMITS.readLines).optional(),
  column: z.number().int().min(1).optional(),
  cursor: z.string().uuid().optional(),
});

export const readDescriptor = {
  name: 'read',
  description:
    'Read file/dir (external paths ask). Max 50 KiB, 1-based offset (-N: last N); clipped line: positive offset + column:1. Resume cursor with path+cursor only (even empty page) or restart. PNG/JPEG/GIF/WebP/PDF <=20 MiB; .ipynb cells.',
  inputSchema: {
    type: 'object',
    properties: {
      path: {type: 'string'},
      offset: {type: 'integer'},
      limit: {type: 'integer', minimum: 1, maximum: LIMITS.readLines},
      column: {type: 'integer', minimum: 1},
      cursor: {type: 'string'},
    },
    required: ['path'],
    additionalProperties: false,
  },
  capability: 'fs.read' as const,
  parallel: true,
};

type ReadInput = z.infer<typeof readInput>;

export function runRead(
  workspace: WorkspaceRoot,
  file: ResolvedPath,
  input: ReadInput,
  stateDirectory?: string,
  redact: (text: string) => string = text => text,
  readPolicy?: ToolDispatcherOptions['readPolicy'],
): ReadOutcome {
  if (file.kind === 'directory') return listDirectory(workspace, file, input, stateDirectory, readPolicy);
  const head = workspace.readBytes(file, MEDIA_SNIFF_BYTES);
  const media = sniffMedia(head.bytes);
  if (media) {
    if (head.size > MAX_ATTACHMENT_BYTES)
      return {ok: false, code: 'FILE_TOO_LARGE', message: `${file.relative} is larger than 20 MiB and was not read.`};
    const {bytes} = workspace.readBytes(file, MAX_ATTACHMENT_BYTES);
    // Tệp có thể đã đổi giữa hai lần đọc; tệp đính kèm phản ánh đúng nội dung vừa đọc.
    // Tệp chỉ có phần đầu giống media là tệp nhị phân; media chứa bí mật đã đăng ký sẽ bị từ chối.
    if (sniffMedia(bytes) !== media || !validMedia(bytes, media)) return {ok: false, code: 'BINARY_FILE'};
    if (containsRegisteredSecret(bytes, redact))
      return {
        ok: false,
        code: 'SECRET_IN_MEDIA',
        message: `${file.relative} contains a registered secret and was not attached.`,
      };
    return {
      ok: true,
      content: mediaSummary(file.relative, media, bytes.byteLength),
      truncated: false,
      attachments: [
        {mime: media, data: Buffer.from(bytes).toString('base64'), name: redact(basename(file.relative)).slice(0, 256)},
      ],
    };
  }
  const notebookFile = extname(file.relative).toLowerCase() === '.ipynb';
  if (!notebookFile && head.size > LIMITS.readFileBytes) return readLargeText(workspace, file, input);
  const {bytes, size} = workspace.readBytes(file, LIMITS.readFileBytes);
  // Kích thước tệp có thể thay đổi giữa bước nhận diện media và lần đọc đầy đủ.
  if (size > LIMITS.readFileBytes)
    return notebookFile ? {ok: false, code: 'FILE_TOO_LARGE'} : readLargeText(workspace, file, input);
  const utf16Bom = hasUtf16Bom(bytes);
  const utf16 = utf16Bom ? decodeUtf16Bom(bytes, size) : undefined;
  if (utf16Bom ? !utf16 : looksBinary(bytes)) return {ok: false, code: 'BINARY_FILE'};
  const decoded = utf16 ? utf16.text : new TextDecoder().decode(bytes);
  const ledgerBytes = utf16 ? Buffer.from(decoded, 'utf8') : bytes;
  if (notebookFile) {
    const notebook = renderNotebook(decoded, file.relative, (data, mime) => {
      const raw = Buffer.from(data, 'base64');
      return validMedia(raw, mime) && !containsRegisteredSecret(raw, redact);
    });
    if (notebook.ok) {
      const page = pageLines(notebook.text, input);
      return {...page, bytes: ledgerBytes, ...(notebook.attachments.length ? {attachments: notebook.attachments} : {})};
    }
  }
  return {...pageLines(decoded, input, !notebookFile), bytes: ledgerBytes};
}

function pageLines(
  text: string,
  input: ReadInput,
  reportLineClipping = false,
): {ok: true; content: string; truncated: boolean} {
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  const limit = input.limit ?? LIMITS.readLines;
  // Offset âm: đọc N dòng cuối (OpenCode); N đồng thời giới hạn số dòng của trang.
  const start =
    input.offset !== undefined && input.offset < 0 ? Math.max(0, lines.length + input.offset) : (input.offset ?? 1) - 1;
  const count = input.offset !== undefined && input.offset < 0 ? Math.min(limit, -input.offset) : limit;
  if (start >= lines.length) return pastEndOutcome(lines.length, start + 1);
  const width = String(Math.min(lines.length, start + count)).length;
  let lineClipped = false;
  const shown = lines.slice(start, start + count).map((line, i) => {
    const text = clipReadLine(line);
    lineClipped ||= text !== line;
    return `${String(start + i + 1).padStart(width)}\t${text}`;
  });
  // Phân trang theo trọn dòng đã đánh số: dòng cuối bị cắt dở không thể đọc tiếp theo chỉ số dòng.
  // Từng dòng đã được giới hạn độ dài từ trước, kèm dấu cắt ngắn tường minh.
  const page: string[] = [];
  let bytes = 0;
  for (const line of shown) {
    const cost = Buffer.byteLength(line, 'utf8') + (page.length ? 1 : 0);
    if (bytes + cost > LIMITS.readOutputBytes) break;
    page.push(line);
    bytes += cost;
  }
  const nextLine = start + page.length + 1;
  const more = start + page.length < lines.length;
  const footer = more ? `\n\n[${lines.length} lines total; continue with offset ${nextLine}]` : '';
  return {ok: true, content: page.join('\n') + footer, truncated: more || (reportLineClipping && lineClipped)};
}
