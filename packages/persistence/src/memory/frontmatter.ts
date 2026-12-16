import {
  DEFAULT_MEMORY_MAX_UNUSED_DAYS,
  FutrynError,
  memoryMetadataSchema,
  memoryNameSchema,
  memoryUsageStateSchema,
  type MemoryInfo,
  type MemoryMetadata,
  type MemoryUsageState,
  type MemoryWrite,
} from '@cosmew/contracts';

const fail = (): never => {
  throw new FutrynError('STORAGE');
};

function parseScalar(text: string): unknown {
  if (text.startsWith('"')) return JSON.parse(text);
  if (text.startsWith("'")) {
    if (!text.endsWith("'")) return fail();
    return text.slice(1, -1).replaceAll("''", "'");
  }
  if (/^[!&*{[|>]/.test(text)) return fail();
  return text;
}

export function parseMemoryMetadata(text: string): MemoryMetadata {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (!match) return fail();
  const fields: Record<string, unknown> = {};
  for (const line of match[1]!.split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const field = /^(name|description|type):[ \t]*(.*)$/.exec(line);
    if (!field || Object.hasOwn(fields, field[1]!)) return fail();
    fields[field[1]!] = parseScalar(field[2]!.trim());
  }
  return memoryMetadataSchema.parse(fields);
}

export function formatMemoryFrontmatter(name: string, entry: MemoryWrite): string {
  return `---\nname: ${JSON.stringify(name)}\ndescription: ${JSON.stringify(entry.description)}\ntype: ${entry.type}\n---\n${entry.content}\n`;
}

export function formatMemoryIndexLine(name: string, description: string): string {
  return `- [${name}](${name}.md) — ${description.replace(/[\[\]\\]/g, '')}`;
}

export function patchRecoveryIndex(index: string, name: string, line: string | undefined): string {
  let found = false;
  const lines = (index ? index.replace(/\n$/, '').split('\n') : []).flatMap(existing => {
    if (!existing.startsWith(`- [${name}](${name}.md) — `)) return [existing];
    const replace = !found && line !== undefined;
    found = true;
    return replace ? [line!] : [];
  });
  if (line && !found) lines.push(line);
  return lines.length ? lines.join('\n') + '\n' : '';
}

export function renderBoundedMemoryContext(
  rankedLines: string[],
  overflow: boolean,
  redact: (text: string) => string,
): string {
  // Redact trọn bản ghi trước cả hai ngưỡng cắt để bí mật bị tách đôi không rò rỉ tiền tố.
  const redacted = redact(rankedLines.join('\n'));
  const redactedLines = redacted.split('\n');
  const truncated = overflow || redactedLines.length > 200 || Buffer.byteLength(redacted) > 25000;
  const bytes = Buffer.from(redactedLines.slice(0, 200).join('\n'));
  const bounded = bytes
    .subarray(0, 25000)
    .toString('utf8')
    .replace(/\ufffd$/, '');
  return `${bounded}${truncated ? `\n[MEMORY.md truncated: 200 lines / 25,000 bytes${overflow ? '; prioritized by usage and recency' : ''}]` : ''}`;
}

export function buildMemoryInfo(
  entry: MemoryMetadata,
  state: MemoryUsageState,
  modifiedAt: string,
  nowMs: number,
  maxUnusedDays = DEFAULT_MEMORY_MAX_UNUSED_DAYS,
): MemoryInfo {
  const record = (Object.hasOwn(state.entries, entry.name) ? state.entries[entry.name] : undefined) ?? {
    usage_count: 0,
    last_usage: null,
    updated_at: modifiedAt,
  };
  const updated_at = modifiedAt > record.updated_at ? modifiedAt : record.updated_at;
  return {
    ...entry,
    ...record,
    updated_at,
    unused: Date.parse(record.last_usage ?? updated_at) < nowMs - maxUnusedDays * 86400000,
  };
}

export function pruneUsageEntries(entries: readonly MemoryMetadata[], state: MemoryUsageState): void {
  state.entries = Object.fromEntries(
    entries.filter(e => Object.hasOwn(state.entries, e.name)).map(e => [e.name, state.entries[e.name]!]),
  );
}

export function serializePendingJournal(params: {
  name: string;
  before: string | null;
  after: string | null;
  usage: MemoryUsageState;
}): string {
  return JSON.stringify({version: 1, ...params});
}

export function parsePendingJournal(text: string): {name: string; after: string | null; planned: MemoryUsageState} {
  try {
    const pending = JSON.parse(text);
    if (
      !pending ||
      pending.version !== 1 ||
      Object.keys(pending).sort().join(',') !== 'after,before,name,usage,version'
    )
      return fail();
    const name = memoryNameSchema.parse(pending.name);
    for (const value of [pending.before, pending.after])
      if (value !== null && (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value))) return fail();
    return {name, after: pending.after as string | null, planned: memoryUsageStateSchema.parse(pending.usage)};
  } catch {
    // Các byte nhật ký và chẩn đoán schema là dữ liệu lưu trữ riêng tư.
    return fail();
  }
}

export function rankMemoryIndexLines(lines: string[], infoByName: ReadonlyMap<string, MemoryInfo>): string[] {
  const score = (line: string) => infoByName.get(/^- \[[^\]]*\]\(([a-z0-9-]+)\.md\)/.exec(line)?.[1] ?? '');
  return lines
    .map((line, position) => ({line, position, info: score(line)}))
    .sort((a, b) => {
      if (!a.info || !b.info) return a.info ? -1 : b.info ? 1 : a.position - b.position;
      return (
        Number(a.info.unused) - Number(b.info.unused) ||
        b.info.usage_count - a.info.usage_count ||
        Date.parse(b.info.last_usage ?? b.info.updated_at) - Date.parse(a.info.last_usage ?? a.info.updated_at) ||
        Date.parse(b.info.updated_at) - Date.parse(a.info.updated_at) ||
        b.info.name.localeCompare(a.info.name)
      );
    })
    .map(e => e.line);
}
