import type {ToolCall} from '../core/primitives';
import type {Message} from '../models/messages';

export const isElidedReadText = (text: string): boolean =>
  text.includes('[unchanged] Evidence already in context:') ||
  text.startsWith('[unchanged] This call returned exactly the same content') ||
  text.includes('already in context:');

export function normalizeAuditPath(raw: string): string {
  const trimmed = raw.trim().replaceAll('\\', '/');
  if (!trimmed) return '';
  const isAbsolute = trimmed.startsWith('/');
  const parts: string[] = [];
  for (const segment of trimmed.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (parts.length > 0 && parts.at(-1) !== '..') parts.pop();
      else if (!isAbsolute) parts.push('..');
      continue;
    }
    parts.push(segment);
  }
  return isAbsolute ? `/${parts.join('/')}` : parts.join('/');
}

export function parseReceiptObject(content: string): Record<string, unknown> | undefined {
  const candidates = [content];
  const suffixIndex = content.indexOf('\n\n[');
  if (suffixIndex > 0) candidates.push(content.slice(0, suffixIndex));
  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      /* bỏ qua đầu ra không phải JSON */
    }
  }
  return undefined;
}

const mutationPathsCache = new WeakMap<Message, {callId: string | undefined; paths: Set<string>}>();

export function changedPathsForMutation(
  call: ToolCall | undefined,
  rawContent: string,
  rawMessage?: Message,
): Set<string> {
  if (rawMessage) {
    const cached = mutationPathsCache.get(rawMessage);
    if (cached && cached.callId === call?.id) return cached.paths;
  }
  const paths = new Set<string>();
  const receipt = parseReceiptObject(rawContent);
  if (receipt) {
    const status = typeof receipt.status === 'string' ? receipt.status : undefined;
    if (status && status !== 'applied' && status !== 'partial') return paths;
  }
  const input =
    call?.input && typeof call.input === 'object' && !Array.isArray(call.input)
      ? (call.input as Record<string, unknown>)
      : undefined;
  if (typeof input?.path === 'string' && input.path.trim()) {
    const normalized = normalizeAuditPath(input.path);
    if (normalized) paths.add(normalized);
  }
  if (receipt && Array.isArray(receipt.changes)) {
    for (const item of receipt.changes) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const entry = item as Record<string, unknown>;
      const target = typeof entry.path === 'string' ? entry.path : typeof entry.file === 'string' ? entry.file : '';
      if (!target.trim()) continue;
      const normalized = normalizeAuditPath(target);
      if (normalized) paths.add(normalized);
    }
  }
  if (rawMessage) mutationPathsCache.set(rawMessage, {callId: call?.id, paths});
  return paths;
}

export function extractReadLineRange(
  input: Record<string, unknown> | undefined,
  rawContent: string,
  visContent: string,
): {start: number; end: number} {
  const offset =
    typeof input?.offset === 'number' && Number.isFinite(input.offset) ? Math.trunc(input.offset) : undefined;
  const limit =
    typeof input?.limit === 'number' && Number.isFinite(input.limit) && input.limit > 0
      ? Math.trunc(input.limit)
      : undefined;
  const inspectText =
    !rawContent.startsWith('[pruned earlier ') && !isElidedReadText(rawContent) ? rawContent : visContent;
  const LINE_PREFIX = /^\s*(\d+)\t/;
  let firstLine: number | undefined;
  let pos = 0;
  while (pos <= inspectText.length) {
    const nl = inspectText.indexOf('\n', pos);
    const line = nl === -1 ? inspectText.slice(pos) : inspectText.slice(pos, nl);
    const match = LINE_PREFIX.exec(line);
    if (match) {
      firstLine = Number(match[1]);
      break;
    }
    if (nl === -1) break;
    pos = nl + 1;
  }
  let lastLine: number | undefined;
  if (firstLine !== undefined) {
    let end = inspectText.length;
    while (end >= 0) {
      const nl = end === 0 ? -1 : inspectText.lastIndexOf('\n', end - 1);
      const start = nl === -1 ? 0 : nl + 1;
      const line = inspectText.slice(start, end);
      const match = LINE_PREFIX.exec(line);
      if (match) {
        lastLine = Number(match[1]);
        break;
      }
      if (nl === -1) break;
      end = nl;
    }
  }
  if (firstLine !== undefined && lastLine !== undefined) {
    return {start: firstLine, end: Math.max(firstLine, lastLine)};
  }
  const contextRange =
    /(?:^\[unchanged\] Evidence already in context:|^\[[^\]]+ lines \d+[^\]]*: already in context:)[^\n]*lines (\d+)(?:[–-](\d+))?/m.exec(
      inspectText,
    );
  if (contextRange) {
    const start = Number(contextRange[1]);
    const end = contextRange[2] ? Number(contextRange[2]) : start;
    return {start, end: Math.max(start, end)};
  }
  const dirMatch = /^Directory .*: entries (\d+)-(\d+) of \d+/m.exec(inspectText);
  if (dirMatch) {
    const start = Number(dirMatch[1]);
    const end = Number(dirMatch[2]);
    return {start, end: Math.max(start, end)};
  }
  if (offset !== undefined && offset < 0) {
    return {start: offset, end: -1};
  }
  const start = offset !== undefined && offset > 0 ? offset : 1;
  const end = limit !== undefined ? start + limit - 1 : Number.MAX_SAFE_INTEGER;
  return {start, end};
}
