import {
  COMMAND_RULE_TOOLS,
  type PermissionKind,
  type PermissionMode,
  type PermissionRuleEffect,
  type PermissionRuleRequest,
  type PermissionRuleSet,
} from './types';

/**
 * The mode table (ADR 0061). Rules are applied before it (deny > ask > allow), except that `plan`
 * refuses writes and execution first. `bypassPermissions` answers every remaining ask with allow.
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

/** Does one rule cover one target? Paths compare workspace-relative with `/` separators. */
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
    } // only a bare host is a host
    return host === domain || host.endsWith('.' + domain);
  }
  if (request.tool === 'Tool')
    return target === pattern || target.startsWith(pattern + ' ') || target.startsWith(pattern + ':');
  // `//abs` patterns compare against an absolute target; every other pattern against a project-relative one.
  const pathFlags =
    typeof process !== 'undefined' && (process.platform === 'darwin' || process.platform === 'win32') ? 'i' : '';
  if (pattern.startsWith('//')) return new RegExp('^' + globSource(pattern.slice(1)) + '$', pathFlags).test(target);
  return new RegExp('^' + globSource(pattern.replace(/^\/(?!\/)/, '')) + '$', pathFlags).test(
    target.replace(/^\.\//, ''),
  );
}

/**
 * Rule decision for one request, Claude order: deny beats ask beats allow. A request naming several
 * paths (a patch) is denied or asked if any path matches, and allowed only if every path is allowed.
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
  // Paths are judged normalised: `src/../../.ssh/key` is not under `src/**`.
  const rawPaths = paths
    ? hasExplicitTargets
      ? [...request.targets!].filter(Boolean)
      : request.target.split(', ').filter(Boolean)
    : [];
  const normalPaths = rawPaths.map(normalizePath);
  // Keep the whole `request.target` (raw and normalised) in deny/ask checks when callers pass a
  // legacy string so file names containing `, ` (e.g. `dir/a, b.txt`) still match path rules.
  const wholePathTargets =
    paths && !hasExplicitTargets && request.target
      ? [request.target, normalizePath(request.target)].filter((p): p is string => p !== null)
      : [];
  // Chained commands are judged per sub-command: `npm test && rm -rf ~` must not ride on `Bash(npm test:*)`.
  const targets = paths
    ? [...new Set([...rawPaths, ...normalPaths.filter((p): p is string => p !== null), ...wholePathTargets])]
    : bash
      ? [request.target, ...(request.segments ?? shellSegments(request.target))]
      : [request.target];
  const any = (list: string[]) =>
    targets.some(target => list.some(rule => permissionRuleMatches(rule, {tool: request.tool, target})));
  if (any(rules.deny)) return 'deny';
  if (any(rules.ask)) return 'ask';
  // An unparsed script never matches an allow rule (Codex: allow needs every parsed sub-command).
  if (bash && request.segments === null) return undefined;
  // Substitutions, redirects and control characters cannot be checked by prefix; they never auto-allow.
  if (bash && /\$\(|`|[<>]|[\u0000-\u0008\u000b-\u001f\u007f]/.test(request.target)) return undefined;
  // Relative traversal cannot acquire authority. Absolute paths require an explicit //abs rule.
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
 * True when `rules.deny` unconditionally blocks every possible invocation of `toolName`
 * regardless of arguments, paths, commands or domains. Scoped rules such as `Bash(rm:*)`,
 * `Edit(secrets/**)`, `Read(.env)` or `WebFetch(domain:example.com)` return false so discovery
 * keeps offering the tool while `ToolDispatcher` still enforces the scoped rule per call.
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

/** True when `rules.deny` unconditionally blocks every MCP tool/resource on `serverName`. */
export function isMcpServerUnconditionallyDenied(rules: PermissionRuleSet | undefined, serverName: string): boolean {
  const deny = rules?.deny;
  if (!deny?.length || !serverName) return false;
  for (const rawRule of deny) {
    const rule = normalizeDenyRule(rawRule);
    if (rule === 'Tool' || rule === `mcp__${serverName}` || rule === `mcp__${serverName}__*`) return true;
  }
  return false;
}

/** Sub-commands of a shell line split on `;`, `&&`, `||`, `|`, `&` and line breaks. */
export function shellSegments(command: string): string[] {
  return command
    .split(/\|\||&&|[;|&\n\r]/)
    .map(part => part.trim())
    .filter(Boolean);
}

/** Workspace-relative POSIX path with `.`/`..` resolved; null when absolute or escaping the root. */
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

/** Domains as `sandbox.network.allowedDomains` entries: `example.com` or `*.example.com`. */
export const DOMAIN_PATTERN = /^(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

export function hostMatchesDomainPattern(host: string, pattern: string): boolean {
  const name = host.toLowerCase().replace(/\.$/, '');
  const wanted = pattern.toLowerCase();
  return wanted.startsWith('*.') ? name.endsWith(wanted.slice(1)) : name === wanted;
}

export function domainAllowed(host: string, patterns: readonly string[]): boolean {
  return patterns.some(pattern => hostMatchesDomainPattern(host, pattern));
}
