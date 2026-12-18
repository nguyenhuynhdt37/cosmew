import type {Message, ToolCall} from '@cosmew/contracts';
import {clipLine, indexEntry, mergeLineWindows, type IndexedRecallEntry} from './indexer';
import {PATH_RE, callInputPath, isSpecific, modifiedAfter, normalizePath, pathsMatch, type RecallTail} from './tail';

const MAX_LINES_PER_EXCERPT = 48;
const DECLARATION_AFTER = 10;
const DECLARATION_BEFORE = 1;
const LINE_REF_RADIUS = 5;
const MAX_OUTLINE_LINES = 32;
export const MIN_RECALL_SCORE = 2;

export interface RecallEntryRef {
  /** Chỉ số của tin nhắn đã tỉa trong lịch sử hiển thị cho model. */
  index: number;
  /** Kết quả tool gốc (chưa tỉa); định danh đối tượng dùng để theo dõi chỉ khôi phục một lần. */
  message: Message;
  /** Archive id do host cấp và hiện đang truy xuất được. */
  archiveId: string;
  /** Khóa bền vững xuyên turn từ `SessionProjections` để khử trùng lặp recall qua các turn. */
  key?: string;
}

export interface RecallCandidate {
  entry: RecallEntryRef;
  call: ToolCall | undefined;
  score: number;
  reasons: string[];
  body: string[];
  stale?: {tool: string; callId: string};
}

function scoreNonReadEntry(
  entry: RecallEntryRef,
  call: ToolCall | undefined,
  indexed: IndexedRecallEntry,
  tail: RecallTail,
): RecallCandidate | undefined {
  // Output lệnh và tìm kiếm: yêu cầu đường dẫn cùng một symbol cụ thể xuất hiện trên cùng các dòng.
  const contentPaths = new Set<string>();
  for (const line of indexed.lines) {
    for (const match of line.text.matchAll(PATH_RE)) contentPaths.add(normalizePath(match[1]!));
  }
  const sharedPath = [...contentPaths].find(candidate =>
    [...tail.strongPaths.keys(), ...tail.weakPaths].some(signal => pathsMatch(candidate, signal)),
  );
  const specific = [...tail.identifiers].filter(
    identifier => isSpecific(identifier) && indexed.lines.some(line => line.text.includes(identifier)),
  );
  if (!sharedPath || specific.length < 1) return;

  const keys = [sharedPath, ...specific.slice(0, 2)];
  const hitIndices: number[] = [];
  for (let at = 0; at < indexed.lines.length; at++) {
    const text = indexed.lines[at]!.text;
    if (keys.some(key => text.includes(key))) {
      hitIndices.push(at);
      if (hitIndices.length > 24) return;
    }
  }
  if (!hitIndices.length) return;

  const picked = new Set<number>();
  for (const at of hitIndices) {
    for (let i = Math.max(0, at - 1); i <= Math.min(indexed.lines.length - 1, at + 1); i++) picked.add(i);
  }
  const body = [...picked]
    .sort((a, b) => a - b)
    .slice(0, MAX_LINES_PER_EXCERPT)
    .map(i => clipLine(indexed.lines[i]!.text));
  return {
    entry,
    call,
    score: 2 + Math.min(1, specific.length - 1),
    reasons: [sharedPath, ...specific.slice(0, 2)],
    body,
  };
}

export function scoreRecallEntry(params: {
  entry: RecallEntryRef;
  call: ToolCall | undefined;
  path: string | undefined;
  tail: RecallTail;
  history: readonly Message[];
  entryPaths: readonly (string | undefined)[];
}): RecallCandidate | undefined {
  const {entry, call, path, tail, history, entryPaths} = params;
  const indexed = indexEntry(entry.message, path);
  if (!indexed.lines.length) return;

  const reasons: string[] = [];
  let score = 0;
  const lineRefs = new Set<number>();
  let pathStrength: 0 | 1 | 3 = 0;
  if (path) {
    // Tên file trần trùng nhau ở nhiều bản đọc đã tỉa gây nhập nhằng.
    const ambiguous = (signal: string) =>
      !signal.includes('/') && entryPaths.filter(other => other && pathsMatch(other, signal)).length > 1;
    for (const [signal, lines] of tail.strongPaths) {
      if (!pathsMatch(path, signal) || ambiguous(signal)) continue;
      pathStrength = 3;
      for (const line of lines) lineRefs.add(line);
      reasons.push(lines.size ? `${path}:${[...lines].slice(0, 3).join(',')}` : path);
    }
    if (!pathStrength) {
      for (const signal of tail.weakPaths) {
        if (!pathsMatch(path, signal) || ambiguous(signal)) continue;
        pathStrength = 1;
        reasons.push(`${path} (mentioned)`);
      }
    }
  }
  score += pathStrength;

  const symbols = [...indexed.declarations.keys()].filter(symbol => tail.identifiers.has(symbol)).slice(0, 4);
  if (symbols.length) {
    score += symbols.length > 1 ? 3 : 2;
    reasons.push(...symbols.map(symbol => `\`${symbol}\``));
  }

  const isRead = entry.message.toolName === 'read' && !!path;
  if (!isRead) return scoreNonReadEntry(entry, call, indexed, tail);
  if (score < MIN_RECALL_SCORE) return;

  const stale = path ? modifiedAfter(history, entry.index, path) : undefined;
  if (stale) return {entry, call, score, reasons, body: [], stale: {tool: stale.name, callId: stale.id}};

  const spans: [number, number][] = [];
  const covered = new Map(indexed.lines.map((line, at) => [line.number, at] as const));
  for (const line of lineRefs) {
    const at = covered.get(line);
    if (at !== undefined) spans.push([at - LINE_REF_RADIUS, at + LINE_REF_RADIUS]);
  }
  for (const symbol of symbols) {
    const at = indexed.declarations.get(symbol)!;
    spans.push([at - DECLARATION_BEFORE, at + DECLARATION_AFTER]);
  }

  let body: string[];
  if (spans.length) {
    body = mergeLineWindows(spans, MAX_LINES_PER_EXCERPT).flatMap(([a, b]) =>
      indexed.lines.slice(a, b + 1).map(line => clipLine(line.text)),
    );
  } else if (pathStrength === 3 && !lineRefs.size) {
    // Khớp đường dẫn rõ nhưng không có số dòng hay symbol: trả dàn ý khai báo thay vì cả file.
    const outline = [...indexed.declarations.values()].sort((a, b) => a - b).slice(0, MAX_OUTLINE_LINES);
    if (!outline.length) return;
    body = ['(outline of declarations in the pruned capture)', ...outline.map(at => clipLine(indexed.lines[at]!.text))];
  } else return;

  if (!body.length) return;
  return {entry, call, score, reasons, body};
}

export function renderRecallCandidate(candidate: RecallCandidate): string {
  const {entry, call, reasons, body, stale} = candidate;
  const tool = entry.message.toolName ?? 'tool';
  const target = call ? callInputPath(call) : undefined;
  const label = `- ${tool}${target ? ` ${target}` : ''} (call ${entry.message.toolCallId}, output_id ${entry.archiveId}); matched ${reasons.join(', ')}`;
  if (stale) {
    return `${label}\n  Not restored: ${stale.tool} (call ${stale.callId}) changed this file after the capture. Re-read it before relying on it.`;
  }
  const query = reasons.find(reason => reason.startsWith('`'))?.slice(1, -1);
  const page = query
    ? `tool_output {"output_id":"${entry.archiveId}","query":${JSON.stringify(query)}}`
    : `tool_output {"output_id":"${entry.archiveId}","offset":0}`;
  return `${label}\n${body.join('\n')}\n  Full capture: ${page}`;
}
