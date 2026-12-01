// Split only outside inline code. A quoted command, path or expected output is opaque.
export function splitVerificationProse(text: string, separator: RegExp): string[] {
  const masked = text.replace(/`[^`\n]*`/g, literal => '\0'.repeat(literal.length));
  const clauses: string[] = [];
  let start = 0;
  for (const match of masked.matchAll(separator)) {
    clauses.push(text.slice(start, match.index).trim());
    start = match.index + match[0].length;
  }
  clauses.push(text.slice(start).trim());
  return clauses;
}

// Normalize only values already identified as paths. Keep shell syntax and observed text literal.
export const normalizePath = (path: string) => path.replaceAll('\\', '/').replace(/^(?:\.\/)+/, '');

// On POSIX a backslash in a filesystem receipt can be part of a filename.
export const normalizeObservedPath = (path: string) =>
  process.platform === 'win32' ? normalizePath(path) : path.replace(/^(?:\.\/)+/, '');

export const isVerificationRoot = (cwd: string) => !!cwd && (normalizeObservedPath(cwd) || '.') === '.';
