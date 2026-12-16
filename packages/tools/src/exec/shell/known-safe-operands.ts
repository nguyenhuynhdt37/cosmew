import {SAFE_GIT_GLOBAL_OPTIONS} from '@cosmew/security';

const NO_FILE_OPERANDS = new Set(['echo', 'false', 'id', 'pwd', 'seq', 'tr', 'true', 'uname', 'which', 'whoami']);
const GIT_VALUE_OPTIONS = new Set(['--format', '--pretty', '--sort']);
const SAFE_GIT_PATHSPEC_MAGIC = new Set(['literal', 'top', 'icase']);

export interface ExtractedOperands {
  paths: string[];
  repoRelativePaths: string[];
  ambiguous: boolean;
}

function parseGitPathOperand(arg: string, out: ExtractedOperands): void {
  // Cú pháp pathspec magic `:(magic,...)path`
  if (arg.startsWith(':(')) {
    const match = /^:\(([^)]*)\)(.*)$/.exec(arg);
    if (!match) {
      out.ambiguous = true;
      return;
    }
    const magicTokens = match[1]!
      .split(',')
      .map(token => token.trim().toLowerCase())
      .filter(Boolean);
    const rest = match[2]!;
    const hasLiteral = magicTokens.includes('literal');
    const hasTop = magicTokens.includes('top');
    const allSafeMagic = magicTokens.length > 0 && magicTokens.every(token => SAFE_GIT_PATHSPEC_MAGIC.has(token));
    if (!rest || !allSafeMagic || (!hasLiteral && /[*?[]/.test(rest))) {
      out.ambiguous = true;
    }
    if (rest) {
      out.paths.push(rest);
      if (hasTop) out.repoRelativePaths.push(rest);
    }
    return;
  }

  // Revspec chỉ định stage `:0:path`, `:1:sub/.env`, `:2:path`, `:3:path`
  const stageMatch = /^:[0-3]:(.*)$/.exec(arg);
  if (stageMatch) {
    const rest = stageMatch[1]!;
    if (!rest) {
      out.ambiguous = true;
      return;
    }
    out.paths.push(rest);
    out.repoRelativePaths.push(rest);
    return;
  }

  // Magic rút gọn (`:/path`, `:!path`, `:^path`) hoặc index revspec (`:.env`, `:sub/.env`)
  if (arg.startsWith(':')) {
    const shorthandMatch = /^:([/!^]+)(.*)$/.exec(arg);
    if (shorthandMatch) {
      const prefix = shorthandMatch[1]!;
      const rest = shorthandMatch[2]!;
      if (!rest || prefix.includes('!') || prefix.includes('^') || /[*?[]/.test(rest)) {
        out.ambiguous = true;
      }
      if (rest) {
        out.paths.push(rest);
        if (prefix.includes('/')) out.repoRelativePaths.push(rest);
      }
      return;
    }
    const rest = arg.slice(1);
    if (!rest) {
      out.ambiguous = true;
      return;
    }
    out.paths.push(rest);
    out.repoRelativePaths.push(rest);
    const lastColon = rest.lastIndexOf(':');
    if (lastColon !== -1) {
      const tail = rest.slice(lastColon + 1);
      if (!tail) {
        out.ambiguous = true;
      } else {
        out.paths.push(tail);
        out.repoRelativePaths.push(tail);
      }
    }
    return;
  }

  // Revspec dạng tree-ish `HEAD:.env`, `refs/heads/main:.env`, `origin/main:.env`, `HEAD@{12:00}:.env`
  const lastColon = arg.lastIndexOf(':');
  if (lastColon !== -1) {
    const afterLast = arg.slice(lastColon + 1);
    if (!afterLast) {
      out.ambiguous = true;
      return;
    }
    out.paths.push(afterLast);
    out.repoRelativePaths.push(afterLast);
    const firstColon = arg.indexOf(':');
    if (firstColon !== lastColon) {
      const afterFirst = arg.slice(firstColon + 1);
      if (afterFirst) {
        out.paths.push(afterFirst);
        out.repoRelativePaths.push(afterFirst);
      }
    }
    return;
  }

  out.paths.push(arg);
}

/** Các tùy chọn đi kèm toán hạng chỉ tên tệp đầu vào trên các công cụ POSIX được hỗ trợ. */
export function fileOperands([name, ...args]: string[]): ExtractedOperands {
  const out: ExtractedOperands = {paths: [], repoRelativePaths: [], ambiguous: false};
  if (!name || NO_FILE_OPERANDS.has(name)) return out;
  const gitSubcommand =
    name === 'git' ? args.find(arg => !(SAFE_GIT_GLOBAL_OPTIONS as readonly string[]).includes(arg)) : undefined;
  const rawPaths: string[] = [];
  let positional = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--' && !positional) {
      positional = true;
      continue;
    }
    if (!positional && name === 'git' && GIT_VALUE_OPTIONS.has(arg)) {
      // Dấu `--` tách riêng được tiêu thụ làm giá trị tùy chọn. Mọi token theo sau khác vẫn được kiểm tra
      // như toán hạng: `git show --pretty HEAD:.env` coi `--pretty` là cờ và đọc revspec, nên bỏ qua nó
      // sẽ khiến thao tác đọc tệp bí mật lách qua evaluateRead.
      if (args[i + 1] === '--') i++;
      continue;
    }
    if (positional || !arg.startsWith('-')) rawPaths.push(arg);
    // Tùy chọn đứng trước nhận giá trị có thể tiêu thụ cả dấu `--` trông như phân tách.
    if (arg.startsWith('--')) {
      const equal = arg.indexOf('=');
      if (equal !== -1 && !/^--(?:format|pretty|sort)=/.test(arg)) rawPaths.push(arg.slice(equal + 1));
    } else if (arg.startsWith('-')) {
      const attached = /^(?:grep|rg)$/.test(name)
        ? /^-[^-]*?f(.+)$/.exec(arg)?.[1]
        : name === 'base64' || name === 'find'
          ? /^-[^-]*?[if](.+)$/.exec(arg)?.[1]
          : undefined;
      if (attached) rawPaths.push(attached);
    }
  }
  if (name !== 'git') {
    out.paths.push(...rawPaths);
    return out;
  }
  // `git branch` chỉ nhận mẫu ref, không bao giờ nhận đường dẫn tệp hay revspec.
  if (gitSubcommand === 'branch') return out;
  let skippedSubcommand = false;
  for (const arg of rawPaths) {
    if (!skippedSubcommand && arg === gitSubcommand) {
      skippedSubcommand = true;
      continue;
    }
    parseGitPathOperand(arg, out);
  }
  return out;
}

/** Đúng khi `rg` yêu cầu kiểm tra tệp ẩn/bị bỏ qua (vd: `--hidden`, `--no-ignore`, `-.`, `-u`). */
export function hasUnsafeRipgrepFlags(args: readonly string[]): boolean {
  for (const arg of args) {
    if (arg === '--') break;
    if (/^--(?:hidden|no-ignore(?:-[a-z-]+)?|unrestricted)(?:=|$)/.test(arg)) return true;
    if (arg.startsWith('-') && !arg.startsWith('--') && /[u.]/.test(arg.slice(1))) return true;
  }
  return false;
}

export function isRipgrepFilesOnly(args: readonly string[]): boolean {
  for (const arg of args) {
    if (arg === '--') break;
    if (arg === '--files') return true;
  }
  return false;
}

export function isRecursiveGrep(args: readonly string[]): boolean {
  for (const arg of args) {
    if (arg === '--') break;
    if (/^--(?:rec|dir)|^-[^-]*[rRd]/.test(arg)) return true;
  }
  return false;
}

export function isGitDiffNoIndex(args: readonly string[]): boolean {
  let seenDiff = false;
  for (const arg of args) {
    if (arg === '--') break;
    if (!seenDiff && !(SAFE_GIT_GLOBAL_OPTIONS as readonly string[]).includes(arg)) {
      if (arg !== 'diff') return false;
      seenDiff = true;
      continue;
    }
    if (seenDiff && arg === '--no-index') return true;
  }
  return false;
}

/** Xác định các gốc tìm kiếm của ripgrep. Ngữ pháp tùy chọn mơ hồ không thể chứng minh chỉ tìm trên tệp. */
export function ripgrepSearchPaths(args: readonly string[]): string[] {
  const operands: string[] = [];
  let explicitPattern = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--') {
      operands.push(...args.slice(i + 1));
      break;
    }
    if (!arg.startsWith('-') || arg === '-') operands.push(arg);
    else if (arg === '--files') explicitPattern = true;
    else if (/^(?:-[inFvwxHhsc]*[ef]|--(?:regexp|file))(?:$|=)/.test(arg)) {
      explicitPattern = true;
      if (!arg.includes('=')) i++;
    } else if (/^-[inFvwxHhsc]*[ef].+/.test(arg)) explicitPattern = true;
    else if (!/^(?:-[inFvwxHsc]+|--(?:ignore-case|line-number|fixed-strings))$/.test(arg)) return [];
  }
  return explicitPattern ? operands : operands.slice(1);
}

export function implicitlyTraverses([name, ...args]: string[]): boolean {
  // Truy vấn cây và worktree của Git có thể bao gồm các đường dẫn không xuất hiện trên dòng lệnh.
  if (name === 'git')
    return args.find(arg => !(SAFE_GIT_GLOBAL_OPTIONS as readonly string[]).includes(arg)) !== 'branch';
  if (name === 'find') return true;
  if (name === 'grep') return isRecursiveGrep(args);
  return name === 'ls' && args.some(arg => /^--rec|^-[^-]*R/.test(arg));
}
