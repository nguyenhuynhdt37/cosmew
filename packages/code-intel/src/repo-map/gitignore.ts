import {lstatSync, readFileSync} from 'node:fs';
import {join, relative} from 'node:path';

const MAX_GITIGNORE_BYTES = 128 * 1024;
const MAX_GITIGNORE_RULES = 2_000;

export interface GitignoreRule {
  /** Thư mục tương đối so với gốc bỏ qua nơi tệp `.gitignore` này nằm (`''` cho thư mục gốc). */
  baseRel: string;
  segments: string[];
  anchored: boolean;
  dirOnly: boolean;
  negated: boolean;
}

/** Cắt khoảng trắng cuối dòng không thoát ký tự theo chuẩn gitignore(5). */
function trimGitignoreLine(raw: string): string {
  const line = raw.replace(/\r$/, '');
  let end = line.length;
  while (end > 0 && line[end - 1] === ' ') {
    let slashes = 0;
    let k = end - 2;
    while (k >= 0 && line[k] === '\\') {
      slashes++;
      k--;
    }
    if (slashes % 2 === 1) break;
    end--;
  }
  return line.slice(0, end);
}

function parseGitignore(content: string, baseRel: string): GitignoreRule[] {
  const rules: GitignoreRule[] = [];
  for (const rawLine of content.split('\n')) {
    if (rules.length >= MAX_GITIGNORE_RULES) break;
    let pattern = trimGitignoreLine(rawLine);
    if (!pattern || pattern.startsWith('#')) continue;

    let negated = false;
    if (pattern.startsWith('!')) {
      negated = true;
      pattern = pattern.slice(1);
    } else if (pattern.startsWith('\\#') || pattern.startsWith('\\!')) {
      pattern = pattern.slice(1);
    }
    if (!pattern) continue;

    let dirOnly = false;
    if (pattern.endsWith('/')) {
      dirOnly = true;
      pattern = pattern.replace(/\/+$/, '');
    }
    if (!pattern) continue;

    let anchored = false;
    if (pattern.startsWith('/')) {
      anchored = true;
      pattern = pattern.replace(/^\/+/, '');
    } else if (pattern.includes('/')) {
      anchored = true;
    }
    const segments = pattern.split('/').filter(Boolean);
    if (!segments.length) continue;

    rules.push({baseRel, segments, anchored, dirOnly, negated});
  }
  return rules;
}

export function loadGitignoreFile(dirAbs: string, baseRel: string): GitignoreRule[] {
  const filePath = join(dirAbs, '.gitignore');
  let stat;
  try {
    stat = lstatSync(filePath);
  } catch {
    return [];
  }
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size === 0 || stat.size > MAX_GITIGNORE_BYTES) return [];
  try {
    return parseGitignore(readFileSync(filePath, 'utf8'), baseRel);
  } catch {
    return [];
  }
}

/** Bộ khớp glob thời gian tuyến tính O(P * T) cho một đoạn đường dẫn (`*`, `?`, `[abc]`, `[a-z]`, `\x`). */
function matchGlobSegment(pattern: string, text: string): boolean {
  if (pattern === '*') return true;
  if (pattern === text) return true;

  // Tách mẫu thành các phần tử khớp tuyến tính để quy hoạch động không quay lui theo cấp số mũ.
  type Atom =
    | {kind: 'star'}
    | {kind: 'any'}
    | {kind: 'lit'; ch: string}
    | {kind: 'class'; negated: boolean; chars: Set<string>; ranges: [string, string][]};
  const atoms: Atom[] = [];
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!;
    if (ch === '\\' && i + 1 < pattern.length) {
      atoms.push({kind: 'lit', ch: pattern[++i]!});
    } else if (ch === '*') {
      if (atoms[atoms.length - 1]?.kind !== 'star') atoms.push({kind: 'star'});
    } else if (ch === '?') {
      atoms.push({kind: 'any'});
    } else if (ch === '[') {
      let j = i + 1;
      const negated = j < pattern.length && (pattern[j] === '!' || pattern[j] === '^');
      if (negated) j++;
      const chars = new Set<string>();
      const ranges: [string, string][] = [];
      let closed = false;
      while (j < pattern.length) {
        if (pattern[j] === ']' && (chars.size > 0 || ranges.length > 0)) {
          closed = true;
          break;
        }
        const startCh = pattern[j]!;
        if (j + 2 < pattern.length && pattern[j + 1] === '-' && pattern[j + 2] !== ']') {
          ranges.push([startCh, pattern[j + 2]!]);
          j += 3;
        } else {
          chars.add(startCh);
          j++;
        }
      }
      if (closed) {
        atoms.push({kind: 'class', negated, chars, ranges});
        i = j;
      } else {
        atoms.push({kind: 'lit', ch: '['});
      }
    } else {
      atoms.push({kind: 'lit', ch});
    }
  }

  const m = atoms.length;
  const n = text.length;
  let prev = new Uint8Array(n + 1);
  let curr = new Uint8Array(n + 1);
  prev[0] = 1;

  for (let i = 0; i < m; i++) {
    const atom = atoms[i]!;
    curr.fill(0);
    if (atom.kind === 'star') {
      let seen = false;
      for (let j = 0; j <= n; j++) {
        if (prev[j]) seen = true;
        if (seen) curr[j] = 1;
      }
    } else {
      for (let j = 1; j <= n; j++) {
        if (!prev[j - 1]) continue;
        const ch = text[j - 1]!;
        let ok = false;
        if (atom.kind === 'any') ok = true;
        else if (atom.kind === 'lit') ok = ch === atom.ch;
        else {
          let hit = atom.chars.has(ch);
          if (!hit) {
            for (const [lo, hi] of atom.ranges) {
              if (ch >= lo && ch <= hi) {
                hit = true;
                break;
              }
            }
          }
          ok = atom.negated ? !hit : hit;
        }
        if (ok) curr[j] = 1;
      }
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }

  return prev[n] === 1;
}

/** Bộ khớp glob theo đoạn đường dẫn thời gian tuyến tính O(P * S) có hỗ trợ `**`. */
function matchPathSegments(patternSegs: readonly string[], pathSegs: readonly string[]): boolean {
  const m = patternSegs.length;
  const n = pathSegs.length;
  let prev = new Uint8Array(n + 1);
  let curr = new Uint8Array(n + 1);
  prev[0] = 1;

  for (let i = 0; i < m; i++) {
    const pat = patternSegs[i]!;
    curr.fill(0);
    if (pat === '**') {
      let seen = false;
      for (let j = 0; j <= n; j++) {
        if (prev[j]) seen = true;
        if (seen) curr[j] = 1;
      }
    } else {
      for (let j = 1; j <= n; j++) {
        if (prev[j - 1] && matchGlobSegment(pat, pathSegs[j - 1]!)) curr[j] = 1;
      }
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }

  return prev[n] === 1;
}

export function isGitignored(rules: readonly GitignoreRule[], ignoreRel: string, isDir: boolean): boolean {
  if (!rules.length) return false;
  let ignored = false;
  const basename = ignoreRel.slice(ignoreRel.lastIndexOf('/') + 1);
  for (const rule of rules) {
    if (rule.dirOnly && !isDir) continue;
    let relToRule: string;
    if (!rule.baseRel) {
      relToRule = ignoreRel;
    } else if (ignoreRel.startsWith(`${rule.baseRel}/`)) {
      relToRule = ignoreRel.slice(rule.baseRel.length + 1);
    } else {
      continue;
    }
    const matched = rule.anchored
      ? matchPathSegments(rule.segments, relToRule.split('/'))
      : matchGlobSegment(rule.segments[0]!, basename);
    if (matched) ignored = !rule.negated;
  }
  return ignored;
}

/** Nạp quy tắc `.gitignore` từ các thư mục cha nằm giữa `baseRoot` và `startDir` (không gồm `startDir`). */
export function loadAncestorGitignoreRules(
  baseRoot: string,
  startDir: string,
): {rules: GitignoreRule[]; startIgnoreRel: string} {
  const rel = relative(baseRoot, startDir).replace(/\\/g, '/');
  if (!rel || rel === '.' || rel.startsWith('..')) {
    return {rules: [], startIgnoreRel: ''};
  }
  const parts = rel.split('/').filter(Boolean);
  const rules: GitignoreRule[] = [...loadGitignoreFile(baseRoot, '')];
  let currentAbs = baseRoot;
  let currentRel = '';
  for (let i = 0; i < parts.length - 1; i++) {
    currentAbs = join(currentAbs, parts[i]!);
    currentRel = currentRel ? `${currentRel}/${parts[i]!}` : parts[i]!;
    rules.push(...loadGitignoreFile(currentAbs, currentRel));
  }
  return {rules, startIgnoreRel: parts.join('/')};
}
