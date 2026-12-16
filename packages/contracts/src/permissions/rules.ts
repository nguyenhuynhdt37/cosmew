import {
  COMMAND_RULE_TOOLS,
  type PermissionKind,
  type PermissionMode,
  type PermissionRuleEffect,
  type PermissionRuleRequest,
  type PermissionRuleSet,
} from './types';

/**
 * Bảng chế độ quyền (ADR 0061). Rule áp dụng trước bảng này (deny > ask > allow), trừ `plan`
 * từ chối ghi và thực thi trước. `bypassPermissions` trả lời allow cho mọi yêu cầu ask còn lại.
 */
export function permissionModeDecision(mode: PermissionMode, kind: PermissionKind): 'allow' | 'ask' | 'deny' {
  if (kind === 'read') return 'allow';
  if (mode === 'bypassPermissions') return 'allow';
  if (mode === 'plan') return kind === 'secret' || kind === 'other' ? 'ask' : 'deny';
  switch (kind) {
    case 'edit':
      return mode === 'acceptEdits' ? 'allow' : 'ask';
    case 'sandboxed-command':
      return 'allow';
    default:
      return 'ask';
  }
}

const globSource = (pattern: string) =>
  pattern
    .replace(/^\.\//, '')
    .split(/(\*\*\/|\*\*|\*|\?)/)
    .map(part =>
      part === '**/'
        ? '(?:.*/)?'
        : part === '**'
          ? '.*'
          : part === '*'
            ? '[^/]*'
            : part === '?'
              ? '[^/]'
              : part.replace(/[.+^${}()|[\]\\]/g, '\\$&'),
    )
    .join('');

/** Một rule có bao phủ một đích hay không? Đường dẫn so sánh tương đối theo workspace với dấu `/`. */
export function permissionRuleMatches(rule: string, request: PermissionRuleRequest): boolean {
  if (rule.startsWith('mcp__')) {
    if (request.tool !== 'Mcp') return false;
    const name = request.target.trim();
    if (rule.endsWith('__*')) return name.startsWith(rule.slice(0, -1));
    return name === rule || name.startsWith(rule + '__');
  }
  const parsed = /^(\w+)(?:\((.*)\))?$/.exec(rule);
  if (!parsed || parsed[1] !== request.tool) return false;
  const pattern = parsed[2];
  if (pattern === undefined) return true;
  if (request.tool === 'WebSearch') return false;
  const target = request.target.trim();
  if (COMMAND_RULE_TOOLS.includes(request.tool)) {
    if (pattern.endsWith(':*')) return target === pattern.slice(0, -2) || target.startsWith(pattern.slice(0, -2) + ' ');
    if (pattern.includes('*'))
      return new RegExp(
        '^' +
          pattern
            .split('*')
            .map(p => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
            .join('.*') +
          '$',
      ).test(target);
    return target === pattern;
  }
  if (request.tool === 'WebFetch') {
    const domain = (pattern.startsWith('domain:') ? pattern.slice(7) : pattern).toLowerCase();
    let host: string;
    try {
      host = new URL(target).hostname.toLowerCase();
    } catch {
      if (!/^[a-z0-9.-]+$/i.test(target)) return false;
      host = target.toLowerCase();
    } // chỉ host trần mới là host
    return host === domain || host.endsWith('.' + domain);
  }
  if (request.tool === 'Tool')
    return target === pattern || target.startsWith(pattern + ' ') || target.startsWith(pattern + ':');
  // Mẫu `//abs` so sánh với đích tuyệt đối; mọi mẫu khác so sánh với đường dẫn tương đối dự án.
  const pathFlags =
    typeof process !== 'undefined' && (process.platform === 'darwin' || process.platform === 'win32') ? 'i' : '';
  if (pattern.startsWith('//')) return new RegExp('^' + globSource(pattern.slice(1)) + '$', pathFlags).test(target);
  return new RegExp('^' + globSource(pattern.replace(/^\/(?!\/)/, '')) + '$', pathFlags).test(
    target.replace(/^\.\//, ''),
  );
}

/**
 * Quyết định theo rule cho một request, thứ tự Claude: deny thắng ask thắng allow. Request nêu nhiều
 * đường dẫn (patch) bị deny/ask nếu bất kỳ đường dẫn nào khớp, và chỉ allow khi mọi đường dẫn được phép.
 */
export function permissionRuleDecision(
  rules: PermissionRuleSet | undefined,
  request: PermissionRuleRequest,
): PermissionRuleEffect | undefined {
  if (!rules) return undefined;
  const bash = COMMAND_RULE_TOOLS.includes(request.tool);
  const paths = request.tool === 'Read' || request.tool === 'Edit';
  const normalizePath = (path: string): string | null => {
    if (!path.startsWith('/')) return normalizeRulePath(path);
    if (/[\u0000-\u001f\u007f]/.test(path)) return null;
    const parts: string[] = [];
    for (const part of path.split('/')) {
      if (!part || part === '.') continue;
      if (part === '..') parts.pop();
      else parts.push(part);
    }
    return '/' + parts.join('/');
  };
  const hasExplicitTargets = Boolean(request.targets?.length);
  // Đường dẫn được đánh giá sau khi chuẩn hóa: `src/../../.ssh/key` không nằm dưới `src/**`.
  const rawPaths = paths
    ? hasExplicitTargets
      ? [...request.targets!].filter(Boolean)
      : request.target.split(', ').filter(Boolean)
    : [];
  const normalPaths = rawPaths.map(normalizePath);
  // Giữ nguyên toàn bộ `request.target` (gốc và đã chuẩn hóa) khi kiểm tra deny/ask nếu caller truyền
  // chuỗi cũ để tên file chứa `, ` (vd `dir/a, b.txt`) vẫn khớp rule đường dẫn.
  const wholePathTargets =
    paths && !hasExplicitTargets && request.target
      ? [request.target, normalizePath(request.target)].filter((p): p is string => p !== null)
      : [];
  // Lệnh nối chuỗi được xét theo từng lệnh con: `npm test && rm -rf ~` không được ăn theo `Bash(npm test:*)`.
  const targets = paths
    ? [...new Set([...rawPaths, ...normalPaths.filter((p): p is string => p !== null), ...wholePathTargets])]
    : bash
      ? [request.target, ...(request.segments ?? shellSegments(request.target))]
      : [request.target];
  const any = (list: string[]) =>
    targets.some(target => list.some(rule => permissionRuleMatches(rule, {tool: request.tool, target})));
  if (any(rules.deny)) return 'deny';
  if (any(rules.ask)) return 'ask';
  // Script không parse được không bao giờ khớp allow rule (Codex: allow cần mọi lệnh con đã parse).
  if (bash && request.segments === null) return undefined;
  // Biểu thức thay thế, chuyển hướng và ký tự điều khiển không thể kiểm tra theo tiền tố; không tự allow.
  if (bash && /\$\(|`|[<>]|[\u0000-\u0008\u000b-\u001f\u007f]/.test(request.target)) return undefined;
  // Duyệt ngược tương đối không thể giành quyền. Đường dẫn tuyệt đối bắt buộc có rule `//abs` tường minh.
  if (paths && normalPaths.some(path => path === null)) return undefined;
  const allowTargets = bash
    ? (request.segments ?? shellSegments(request.target))
    : paths
      ? (normalPaths as string[])
      : targets;
  if (
    allowTargets.length &&
    allowTargets.every(target =>
      rules.allow.some(
        rule =>
          (!paths || !target.startsWith('/') || rule.includes('(//')) &&
          permissionRuleMatches(rule, {tool: request.tool, target}),
      ),
    )
  )
    return 'allow';
  return undefined;
}

const WRITE_RULE_TOOL_NAMES = new Set(['edit', 'multiedit', 'write', 'apply_patch', 'lsp_rename', 'generate_image']);
const READ_RULE_TOOL_NAMES = new Set(['read', 'glob', 'grep', 'lsp']);
const BASH_RULE_TOOL_NAMES = new Set(['exec_command', 'write_stdin']);
const SUBAGENT_CONTROL_TOOL_NAMES = new Set(['agent_message', 'agent_wait', 'agent_close']);

const normalizeDenyRule = (rule: string): string => {
  const trimmed = rule.trim();
  return trimmed.startsWith('Write') ? 'Edit' + trimmed.slice(5) : trimmed;
};

/**
 * True khi `rules.deny` chặn vô điều kiện mọi lời gọi có thể của `toolName`
 * bất kể tham số, đường dẫn, lệnh hay domain. Các rule theo phạm vi như `Bash(rm:*)`,
 * `Edit(secrets/**)`, `Read(.env)` hay `WebFetch(domain:example.com)` trả false để bước khám phá
 * vẫn cung cấp tool trong khi `ToolDispatcher` vẫn thực thi rule phạm vi cho từng lời gọi.
 */
export function isToolUnconditionallyDenied(rules: PermissionRuleSet | undefined, toolName: string): boolean {
  const deny = rules?.deny;
  if (!deny?.length || !toolName) return false;
  for (const rawRule of deny) {
    const rule = normalizeDenyRule(rawRule);
    if (permissionRuleMatches(rule, {tool: 'Tool', target: toolName})) return true;
    if (toolName.startsWith('mcp__') && permissionRuleMatches(rule, {tool: 'Mcp', target: toolName})) return true;
    if (BASH_RULE_TOOL_NAMES.has(toolName) && (rule === 'Bash' || /^Bash\(\*+\)$/.test(rule))) return true;
    if (toolName === 'web_search' && rule === 'WebSearch') return true;
    if (toolName === 'web_fetch' && rule === 'WebFetch') return true;
    if (WRITE_RULE_TOOL_NAMES.has(toolName) && rule === 'Edit') return true;
    if (READ_RULE_TOOL_NAMES.has(toolName) && rule === 'Read') return true;
  }
  if (SUBAGENT_CONTROL_TOOL_NAMES.has(toolName) && isToolUnconditionallyDenied(rules, 'agent')) {
    return true;
  }
  return false;
}

/** True khi `rules.deny` chặn vô điều kiện mọi MCP tool/resource trên `serverName`. */
export function isMcpServerUnconditionallyDenied(rules: PermissionRuleSet | undefined, serverName: string): boolean {
  const deny = rules?.deny;
  if (!deny?.length || !serverName) return false;
  for (const rawRule of deny) {
    const rule = normalizeDenyRule(rawRule);
    if (rule === 'Tool' || rule === `mcp__${serverName}` || rule === `mcp__${serverName}__*`) return true;
  }
  return false;
}

/** Các lệnh con của một dòng shell tách theo `;`, `&&`, `||`, `|`, `&` và ký tự xuống dòng. */
export function shellSegments(command: string): string[] {
  return command
    .split(/\|\||&&|[;|&\n\r]/)
    .map(part => part.trim())
    .filter(Boolean);
}

/** Đường dẫn POSIX tương đối theo workspace đã giải quyết `.`/`..`; null nếu tuyệt đối hoặc thoát gốc. */
export function normalizeRulePath(path: string): string | null {
  if (/[\u0000-\u001f\u007f]/.test(path) || path.startsWith('/') || path.startsWith('~') || /^[a-z]:[\\/]/i.test(path))
    return null;
  const out: string[] = [];
  for (const part of path.replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!out.length) return null;
      out.pop();
    } else out.push(part);
  }
  return out.join('/') || null;
}

/** Các domain dạng mục `sandbox.network.allowedDomains`: `example.com` hoặc `*.example.com`. */
export const DOMAIN_PATTERN = /^(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

export function hostMatchesDomainPattern(host: string, pattern: string): boolean {
  const name = host.toLowerCase().replace(/\.$/, '');
  const wanted = pattern.toLowerCase();
  return wanted.startsWith('*.') ? name.endsWith(wanted.slice(1)) : name === wanted;
}

export function domainAllowed(host: string, patterns: readonly string[]): boolean {
  return patterns.some(pattern => hostMatchesDomainPattern(host, pattern));
}
