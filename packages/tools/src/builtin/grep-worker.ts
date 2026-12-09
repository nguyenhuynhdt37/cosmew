/// <reference lib="webworker" />
import {evaluateRead} from '@cosmew/security';
import {WorkspaceRoot, looksBinary} from '@cosmew/workspace';
import {LIMITS} from '../limits';
import type {FileHits, GrepMode} from './ripgrep';

/**
 * Built-in grep used when no trusted ripgrep is available. Runs in a Worker so a pathological
 * JavaScript regular expression can be stopped by terminating the thread. Every file is
 * re-resolved through the workspace (symlink escapes are skipped) and secret/protected files are
 * never opened. Context lines are a ripgrep feature and are not produced here.
 */
declare const self: Worker;

export interface GrepWorkerRequest {
  root: string;
  files: string[];
  pattern: string;
  ignoreCase?: boolean;
  multiline?: boolean;
  mode: GrepMode;
  stateDirectory?: string;
  /** Granted directories a candidate path may resolve into. The project root is always included. */
  roots?: string[];
  /** Stop collecting line text after this many matching lines (counts stay exact). */
  maxLines: number;
}

function matchingLine(line: number, text: string, start: number, end: number): FileHits['lines'][number] {
  if (text.length <= 64 * 1024) return {line, text, match: true, submatch: {start, end}};

  // Limit large worker messages while keeping more than a display window on either side of the match start.
  const context = 2 * LIMITS.lineChars;
  let from = Math.max(0, start - context);
  let to = Math.min(text.length, start + context);
  if ((text.codePointAt(from - 1) ?? 0) > 0xffff) from--;
  if ((text.codePointAt(to - 1) ?? 0) > 0xffff) to++;
  return {
    line,
    text: text.slice(from, to),
    match: true,
    submatch: {start: start - from, end: Math.min(end, to) - from},
  };
}

self.onmessage = (event: MessageEvent<GrepWorkerRequest>) => {
  const {root, files, pattern, ignoreCase, multiline, mode, stateDirectory, roots, maxLines} = event.data;
  const workspace = new WorkspaceRoot(root);
  const flags = (ignoreCase ? 'i' : '') + (multiline ? 'gs' : '');
  const regex = new RegExp(pattern, flags);
  const hits: FileHits[] = [];
  let skippedSecret = 0;
  let collected = 0;
  for (const path of files) {
    let file;
    try {
      file = workspace.resolve(path, roots ?? []);
    } catch {
      continue;
    }
    if (file.kind !== 'file') continue;
    const decision = evaluateRead(file.relative, file.absolute, {stateDirectory});
    if (decision.effect === 'ask') skippedSecret++;
    if (decision.effect !== 'allow') continue;
    let bytes: Uint8Array;
    try {
      ({bytes} = workspace.readBytes(file, LIMITS.searchFileBytes));
    } catch {
      continue;
    }
    if (looksBinary(bytes)) continue;
    const text = new TextDecoder().decode(bytes);
    const hit: FileHits = {path: file.relative, lines: [], count: 0};
    if (multiline) {
      const starts = [0];
      for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
      const lineAt = (offset: number) => {
        let lo = 0;
        let hi = starts.length - 1;
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1;
          if (starts[mid]! <= offset) lo = mid;
          else hi = mid - 1;
        }
        return lo;
      };
      for (const match of text.matchAll(regex)) {
        hit.count++;
        if (mode !== 'content' || collected >= maxLines) continue;
        const start = match.index;
        const end = start + match[0].length;
        const first = lineAt(start);
        const last = lineAt(Math.max(start, end - 1));
        for (let n = first; n <= last; n++) {
          if (collected >= maxLines) break;
          const lineStart = starts[n]!;
          const line = text.slice(lineStart, (starts[n + 1] ?? text.length + 1) - 1).replace(/\r$/, '');
          const startInLine = Math.min(line.length, Math.max(0, start - lineStart));
          const endInLine = Math.min(line.length, end - lineStart);
          hit.lines.push(matchingLine(n + 1, line, startInLine, endInLine));
          collected++;
        }
      }
    } else {
      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const rawLine = lines[i]!;
        const match = regex.exec(rawLine);
        if (!match) continue;
        hit.count++;
        if (mode === 'content' && collected < maxLines) {
          hit.lines.push(matchingLine(i + 1, rawLine, match.index, match.index + match[0].length));
          collected++;
        }
      }
    }
    if (hit.count) hits.push(hit);
  }
  self.postMessage({hits, skippedSecret});
};
