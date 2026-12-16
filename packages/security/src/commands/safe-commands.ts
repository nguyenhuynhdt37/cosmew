const READ_ONLY_COMMANDS = new Set([
  'cat',
  'echo',
  'false',
  'head',
  'id',
  'nl',
  'paste',
  'pwd',
  'rev',
  'seq',
  'stat',
  'tr',
  'true',
  'uname',
  'which',
  'whoami',
]);

const GIT_READ_COMMANDS = new Set(['status', 'log', 'diff', 'show', 'branch']);

export const SAFE_GIT_GLOBAL_OPTIONS = ['--no-pager', '--no-optional-locks', '--literal-pathspecs'] as const;

// Lập allowlist cho tuỳ chọn vì Git chấp nhận viết tắt một số cờ dài và cờ mới có thể ghi dữ liệu.
const GIT_READ_OPTIONS = new Set([
  'short',
  'porcelain',
  'long',
  'branch',
  'show-stash',
  'ahead-behind',
  'no-ahead-behind',
  'untracked-files',
  'ignored',
  'oneline',
  'graph',
  'all',
  'decorate',
  'no-decorate',
  'first-parent',
  'reverse',
  'no-merges',
  'merges',
  'abbrev-commit',
  'no-abbrev-commit',
  'abbrev',
  'no-abbrev',
  'max-count',
  'skip',
  'format',
  'pretty',
  'since',
  'until',
  'author',
  'committer',
  'grep',
  'date',
  'stat',
  'shortstat',
  'numstat',
  'name-only',
  'name-status',
  'summary',
  'patch',
  'no-patch',
  'color',
  'no-color',
  'no-ext-diff',
  'no-textconv',
  'cached',
  'staged',
  'check',
  'exit-code',
  'quiet',
  'no-index',
  'ignore-space-at-eol',
  'ignore-space-change',
  'ignore-all-space',
  'ignore-blank-lines',
  'word-diff',
  'word-diff-regex',
  'diff-filter',
  'unified',
  'relative',
  'find-renames',
  'find-copies',
  'no-renames',
  'renames',
  'full-index',
  'binary',
]);

const GIT_BRANCH_OPTIONS = new Set([
  'list',
  'all',
  'remotes',
  'show-current',
  'verbose',
  'no-color',
  'color',
  'sort',
  'format',
  'ignore-case',
]);

const gitLongOption = (arg: string, allowed: ReadonlySet<string>) =>
  arg.startsWith('--') && allowed.has(arg.slice(2).split('=', 1)[0]!);

/** Bản điều chỉnh thận trọng từ is_known_safe_command / is_safe_to_call_with_exec của Codex. */
export function isKnownSafeCommand([name, ...args]: readonly string[]): boolean {
  // Tên thực thi trần chọn mục trong PATH tin cậy. File thực thi tương đối trong repository không đạt.
  if (!name) return false;
  if (READ_ONLY_COMMANDS.has(name)) return true;
  switch (name) {
    // Duyệt đệ quy qua symlink có thể thoát khỏi mọi đối số đường dẫn tường minh.
    case 'grep':
      return !args.some(arg => /^--d(?!ir)|^-[^-]*[RDS]/.test(arg));
    case 'ls':
      return !args.some(arg => /^--d|^-[^-]*L/.test(arg));
    case 'tail':
      // Chế độ follow có thể mở lại tệp khác rất lâu sau khi dispatcher đã kiểm tra toán hạng.
      return !args.some(arg => /^--f|^-[^-]*[fF]/.test(arg));
    case 'wc':
      return !args.some(arg => arg.startsWith('--f')); // GNU --files0-from đọc các đường dẫn ngầm.
    case 'cd':
      return args.length === 1 && !!args[0] && !args[0].startsWith('-');
    case 'find':
      // find vẫn xem các vị từ là tuỳ chọn ngay cả sau dấu '--' tuỳ chọn.
      return !args.some(arg =>
        /^-(?:[EHLPXdsx]*L|(?:exec|execdir|ok|okdir|delete|fls|fprint.*|fprintf|files0-from|follow)$)/.test(arg),
      );
    case 'rg':
      return !args.some(arg => /^--(?:pre|hostname-bin|search-zip|follow)(?:=|$)|^-[^-]*[zL]/.test(arg));
    case 'sed':
      return (
        args[0] === '-n' &&
        /^\d+(?:,\d+)?p$/.test(args[1] ?? '') &&
        (args[2] === '--' || args.slice(2).every(arg => !arg.startsWith('-') || arg === '-'))
      );
    case 'base64':
      // Tuỳ chọn nhận giá trị có thể nuốt luôn dấu kết thúc `--` ngay sau nó.
      return !args.some(arg => /^--(?:o|ou|out|outp|outpu|output)(?:=|$)|^-[^-]*o/.test(arg));
    case 'uniq': {
      const first = args.findIndex(arg => arg === '-' || arg === '--' || !arg.startsWith('-'));
      return first === -1 || args.length - first <= (args[first] === '--' ? 2 : 1);
    }
    case 'git': {
      const options = args.includes('--') ? args.slice(0, args.indexOf('--')) : args;
      const start = options.findIndex(arg => !(SAFE_GIT_GLOBAL_OPTIONS as readonly string[]).includes(arg));
      if (start === -1) return false;
      const subcommand = options[start];
      if (!subcommand || !GIT_READ_COMMANDS.has(subcommand)) return false;
      const flags = args.slice(start + 1);
      if (subcommand === 'branch') {
        const list = options.slice(start + 1).includes('--list');
        return flags.every((arg, index) =>
          arg === '--' || !arg.startsWith('-')
            ? list
            : arg === '--sort' || arg === '--format'
              ? !!flags[index + 1] && !flags[index + 1]!.startsWith('-')
              : gitLongOption(arg, GIT_BRANCH_OPTIONS) || /^-[arv]+$/.test(arg),
        );
      }
      return flags.every(
        arg =>
          !arg.startsWith('-') ||
          arg === '-' ||
          arg === '--' ||
          gitLongOption(arg, GIT_READ_OPTIONS) ||
          /^-(?:[0-9]+|[sbzpvw]+|[nU][0-9]*|u(?:no|normal|all)?)$/.test(arg),
      );
    }
    default:
      return false;
  }
}
