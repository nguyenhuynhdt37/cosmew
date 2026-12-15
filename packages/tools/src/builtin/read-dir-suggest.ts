import {readdirSync} from 'node:fs';
import {basename, dirname, extname, join} from 'node:path';
import {WorkspaceDenied, type ResolvedPath, type WorkspaceRoot} from '@cosmew/workspace';
import {readDecision, type ToolDispatcherOptions} from '../context/main';
import {LIMITS, clipBytes} from '../limits';
import type {ReadOutcome} from './read-utf16';

/**
 * Directory listing (OpenCode `read` list page): directories first, then files, each sorted; `/`
 * marks directories. Entries policy denies (`.git`, Cosmew state) or symlinks pointing there or
 * outside the workspace are omitted.
 */
export function listDirectory(
  workspace: WorkspaceRoot,
  file: ResolvedPath,
  input: {offset?: number; limit?: number},
  stateDirectory?: string,
  readPolicy?: ToolDispatcherOptions['readPolicy'],
): ReadOutcome {
  if (input.offset !== undefined && input.offset < 0)
    return {ok: false, code: 'INVALID_INPUT', message: 'A negative offset only works for files.'};
  let entries: {name: string; directory: boolean}[];
  try {
    entries = readdirSync(file.absolute, {withFileTypes: true}).flatMap(entry => {
      const relative = file.relative === '.' ? entry.name : `${file.relative}/${entry.name}`;
      let directory = entry.isDirectory();
      let targetRelative = relative;
      let targetAbsolute = join(file.absolute, entry.name);
      if (entry.isSymbolicLink()) {
        try {
          const resolved = workspace.resolve(relative, file.root === workspace.root ? [] : [file.root]);
          directory = resolved.kind === 'directory';
          targetRelative = resolved.relative;
          targetAbsolute = resolved.absolute;
        } catch {
          return [];
        }
      } else if (!directory && !entry.isFile()) return [];
      const suffix = directory ? '/' : '';
      const entryDecision = readDecision({stateDirectory, readPolicy}, relative + suffix, targetAbsolute);
      if (entryDecision.effect === 'deny') return [];
      if (targetRelative !== relative) {
        const targetDecision = readDecision({stateDirectory, readPolicy}, targetRelative + suffix, targetAbsolute);
        if (targetDecision.effect === 'deny') return [];
      }
      return [{name: entry.name, directory}];
    });
  } catch {
    throw new WorkspaceDenied('inaccessible');
  }
  entries.sort((a, b) => (a.directory === b.directory ? a.name.localeCompare(b.name) : a.directory ? -1 : 1));
  const offset = input.offset ?? 1;
  const limit = input.limit ?? LIMITS.readLines;
  const selected = entries.slice(offset - 1, offset - 1 + limit).map(e => e.name + (e.directory ? '/' : ''));
  // Page on whole entry lines so a byte cut never truncates an entry name or skips it on continuation.
  const page: string[] = [];
  const worstHeaderBytes = Buffer.byteLength(
    `Directory ${file.relative}: entries ${offset}-${offset + Math.max(0, selected.length - 1)} of ${entries.length}`,
    'utf8',
  );
  let bytes = worstHeaderBytes;
  for (const entry of selected) {
    const cost = Buffer.byteLength(entry, 'utf8') + 1;
    if (page.length > 0 && bytes + cost > LIMITS.readOutputBytes) break;
    page.push(entry);
    bytes += cost;
  }
  const header = page.length
    ? `Directory ${file.relative}: entries ${offset}-${offset + page.length - 1} of ${entries.length}`
    : `Directory ${file.relative}: ${entries.length} entries`;
  const clipped = clipBytes([header, ...page].join('\n'), LIMITS.readOutputBytes);
  const shown = page.length;
  const more = clipped.clipped || offset - 1 + shown < entries.length;
  return {
    ok: true,
    content: clipped.text + (more ? `\n\n[continue with offset ${offset + shown}]` : ''),
    truncated: more,
  };
}

const stem = (name: string) => name.slice(0, name.length - extname(name).length) || name;
function editDistance(a: string, b: string): number {
  let previous = Array.from({length: b.length + 1}, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++)
      current[j] = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    previous = current;
  }
  return previous[b.length]!;
}

/**
 * One readable path the model probably meant (OpenCode `read` did-you-mean): the same name in
 * another case or extension, a small typo, or an absolute path written from the wrong root whose
 * tail exists in the workspace. Only a path whose read policy is plain allow is suggested, so a
 * suggestion never names Git internals, Cosmew state or a secret file.
 */
export function suggestReadPath(
  workspace: WorkspaceRoot,
  input: string,
  stateDirectory?: string,
  readPolicy?: ToolDispatcherOptions['readPolicy'],
): string | null {
  const allowed = (relative: string): string | null => {
    try {
      const resolved = workspace.resolve(relative);
      if (resolved.kind !== 'file') return null;
      return readDecision({stateDirectory, readPolicy}, resolved.relative, resolved.absolute).effect === 'allow'
        ? resolved.relative
        : null;
    } catch {
      return null;
    }
  };
  const normalized = input.replace(/\\/g, '/');
  if (normalized.startsWith('/') && !(normalized + '/').startsWith(workspace.root + '/')) {
    const parts = normalized.split('/').filter(Boolean);
    for (let i = 1; i < parts.length; i++) {
      const found = allowed(parts.slice(i).join('/'));
      if (found) return found;
    }
    return null;
  }
  let parent: ResolvedPath;
  try {
    parent = workspace.resolve(dirname(normalized) || '.');
  } catch {
    return null;
  }
  if (parent.kind !== 'directory') return null;
  const wanted = basename(normalized).normalize('NFC').toLowerCase();
  let names: string[];
  try {
    names = readdirSync(parent.absolute);
  } catch {
    return null;
  }
  const tier = (candidate: string): number | undefined => {
    const name = candidate.normalize('NFC').toLowerCase();
    if (name === wanted) return 1;
    if (stem(name) === stem(wanted)) return 2;
    const typos = stem(wanted).length < 5 ? 1 : 2;
    if (stem(wanted).length >= 3 && editDistance(stem(name), stem(wanted)) <= typos) return 3;
    return undefined;
  };
  const ranked = names
    .filter(name => name !== basename(normalized))
    .flatMap(name => {
      const rank = tier(name);
      return rank === undefined ? [] : [{name, rank}];
    })
    .sort((a, b) => a.rank - b.rank);
  const best = ranked[0];
  // Exactly one candidate at the best rank, or no suggestion at all.
  if (!best || ranked.filter(r => r.rank === best.rank).length !== 1) return null;
  return allowed(parent.relative === '.' ? best.name : `${parent.relative}/${best.name}`);
}
