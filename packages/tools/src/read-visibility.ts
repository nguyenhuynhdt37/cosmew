import type {ReadVisibilitySnapshot} from '@cosmew/contracts';
import {contentHash} from '@cosmew/workspace';
import {LIMITS} from './limits';
import type {ReadLine, TextReadPage} from './read-text-page';

export type {ReadVisibilitySnapshot} from '@cosmew/contracts';
export type ReadVisibilityPort = (callId: string, sessionId: string) => ReadVisibilitySnapshot | undefined;

export interface ReadEvidence {
  path: string;
  sessionId: string;
  stamp: string;
  fileHash?: string;
  totalLines?: number;
  bodyHash: string;
  lineHashes: ReadonlyMap<number, string>;
}

type VisibleEvidence = ReadEvidence & {id: string; reference: string};

export interface ReadProjection {
  kind: 'elided' | 'partial';
  content: string;
  lines: ReadLine[];
  dependencies: string[];
}

function visibleEvidence(
  evidence: ReadonlyMap<string, ReadEvidence>,
  snapshot: ReadVisibilitySnapshot,
  path: string,
  sessionId: string,
): VisibleEvidence[] {
  const visible = [];
  for (const [id, entry] of evidence) {
    if (entry.path !== path || entry.sessionId !== sessionId) continue;
    let receipt;
    try {
      receipt = snapshot.visible(id, entry.bodyHash);
    } catch {
      return [];
    }
    if (!receipt) continue;
    const reference = `call ${JSON.stringify(id)}${receipt.outputId ? ` (output_id=${receipt.outputId})` : ''}`;
    visible.push({...entry, id, reference});
  }
  return visible;
}

const range = (first: number, last: number) => (first === last ? String(first) : `${first}–${last}`);

export function projectRead(
  page: TextReadPage,
  evidence: ReadonlyMap<string, ReadEvidence>,
  snapshot: ReadVisibilitySnapshot,
  absolute: string,
  path: string,
  sessionId: string,
): ReadProjection | undefined {
  const visible = visibleEvidence(evidence, snapshot, absolute, sessionId);
  if (visible.length === 0) return;
  const existing = visible.filter(
    entry => entry.stamp === page.stamp && (!entry.fileHash || !page.fileHash || entry.fileHash === page.fileHash),
  );
  const hashes = new Map(page.lines.map(({number, text}) => [number, contentHash(text)]));
  const missing: ReadLine[] = [];
  const covered: {first: number; last: number; base: VisibleEvidence}[] = [];
  for (const line of page.lines) {
    const base = existing.find(entry => entry.lineHashes.get(line.number) === hashes.get(line.number));
    if (!base) {
      missing.push(line);
      continue;
    }
    const previous = covered.at(-1);
    if (previous && previous.base.id === base.id && previous.last + 1 === line.number) previous.last = line.number;
    else covered.push({first: line.number, last: line.number, base});
  }

  const first = page.lines[0]!.number;
  const last = page.lines.at(-1)!.number;
  const requested = range(first, last);
  const recover = `To display these lines again, call read with ${JSON.stringify({
    path,
    offset: first,
    limit: last - first + 1,
    force: true,
  })}.`;
  if (covered.length > 0) {
    const references = covered.map(({first, last, base}) => `lines ${range(first, last)} from ${base.reference}`);
    const notice = missing.length
      ? `[${JSON.stringify(path)} lines ${requested}: already in context: ${references.join(', ')}. ${recover}]`
      : `[unchanged] Evidence already in context: ${references.join(', ')}. ${recover}`;
    const content = [notice, ...missing.map(line => line.rendered)].join('\n') + page.footer;
    if (Buffer.byteLength(content) - Buffer.byteLength(page.footer) > LIMITS.readOutputBytes) return;
    return {
      kind: missing.length ? 'partial' : 'elided',
      content,
      lines: missing,
      dependencies: [...new Set(covered.map(({base}) => base.id))],
    };
  }
}

export function readEvidence(
  page: TextReadPage,
  path: string,
  sessionId: string,
  content: string,
  lines: readonly ReadLine[],
): ReadEvidence {
  return {
    path,
    sessionId,
    stamp: page.stamp,
    fileHash: page.fileHash,
    totalLines: page.totalLines,
    bodyHash: contentHash(content),
    lineHashes: new Map(lines.map(({number, text}) => [number, contentHash(text)])),
  };
}
