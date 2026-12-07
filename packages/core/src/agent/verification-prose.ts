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

export const UNRESOLVED_PROSE = 'The explicit checks passed. The remaining wording has no mechanical check.';

// This grammar identifies verification evidence only. Shell permissions are still decided by
// the dispatcher. Admit literal operands and a small set of flags without write destinations.
export function informationalCommand(command: string): boolean {
  const [program, ...args] = command.split(/ +/);
  const operand = (arg: string) => /^(?!-)[\w./@:+,-]+$/.test(arg);
  if (program === 'git') {
    const [subcommand, ...rest] = args;
    return (
      ['status', 'log', 'diff', 'show'].includes(subcommand ?? '') &&
      rest.every(
        arg =>
          operand(arg) ||
          /^(?:--|-[sbp]|-\d+|--short|--porcelain|--oneline|--stat|--name-only|--name-status|--cached|--staged)$/.test(
            arg,
          ),
      )
    );
  }
  if (program === 'pwd') return args.length === 0;
  if (program === 'echo') return args.every(operand);
  if (!['ls', 'cat', 'head', 'tail', 'wc', 'tree'].includes(program ?? '')) return false;
  return args.every(arg => operand(arg) || /^(?:--|-[alhAnbcLwmls]+|-\d+)$/.test(arg));
}
