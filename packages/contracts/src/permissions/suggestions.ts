import {permissionRuleDecision, permissionRuleMatches} from './rules';
import {COMMAND_RULE_TOOLS, permissionRuleSchema, type PermissionRuleTool} from './types';

/**
 * Các tiền tố lệnh không bao giờ được gợi ý hoặc lưu làm rule wildcard tiền tố (Codex
 * `BANNED_PREFIX_SUGGESTIONS`, `codex-rs/core/src/exec_policy.rs:64-153`, ghim 090be4df).
 */
export const BANNED_PREFIX_SUGGESTIONS: readonly (readonly string[])[] = [
  ['/bin/bash'],
  ['/bin/bash', '-c'],
  ['/bin/bash', '-lc'],
  ['/bin/sh'],
  ['/bin/sh', '-c'],
  ['/bin/sh', '-lc'],
  ['/bin/zsh'],
  ['/bin/zsh', '-c'],
  ['/bin/zsh', '-lc'],
  ['Rscript'],
  ['awk'],
  ['bash'],
  ['bash', '-c'],
  ['bash', '-lc'],
  ['bun'],
  ['bun', '-e'],
  ['bun', 'run'],
  ['cmd'],
  ['cmd', '/c'],
  ['cmd', '/k'],
  ['cmd.exe'],
  ['cmd.exe', '/c'],
  ['cmd.exe', '/k'],
  ['curl'],
  ['dash'],
  ['dash', '-c'],
  ['deno'],
  ['deno', 'eval'],
  ['docker'],
  ['env'],
  ['find'],
  ['fish'],
  ['fish', '-c'],
  ['git'],
  ['julia'],
  ['julia', '-e'],
  ['ksh'],
  ['ksh', '-c'],
  ['kubectl'],
  ['lua'],
  ['lua', '-e'],
  ['make'],
  ['node'],
  ['node', '-e'],
  ['nodejs'],
  ['nodejs', '-e'],
  ['npm', 'run'],
  ['osascript'],
  ['perl'],
  ['perl', '-e'],
  ['php'],
  ['php', '-r'],
  ['pip'],
  ['pip3'],
  ['pnpm', 'run'],
  ['powershell'],
  ['powershell', '-Command'],
  ['powershell', '-EncodedCommand'],
  ['powershell', '-File'],
  ['powershell', '-c'],
  ['powershell.exe'],
  ['powershell.exe', '-Command'],
  ['powershell.exe', '-EncodedCommand'],
  ['powershell.exe', '-File'],
  ['powershell.exe', '-c'],
  ['pwsh'],
  ['pwsh', '-Command'],
  ['pwsh', '-EncodedCommand'],
  ['pwsh', '-File'],
  ['pwsh', '-c'],
  ['pwsh', '-e'],
  ['pwsh', '-ec'],
  ['pwsh', '-f'],
  ['py'],
  ['py', '-3'],
  ['pypy'],
  ['pypy3'],
  ['python'],
  ['python', '-'],
  ['python', '-c'],
  ['python3'],
  ['python3', '-'],
  ['python3', '-c'],
  ['pythonw'],
  ['pyw'],
  ['rm'],
  ['ruby'],
  ['ruby', '-e'],
  ['sed'],
  ['sh'],
  ['sh', '-c'],
  ['sh', '-lc'],
  ['sudo'],
  ['tar'],
  ['ts-node'],
  ['tsx'],
  ['uv'],
  ['wget'],
  ['yarn', 'run'],
  ['zsh'],
  ['zsh', '-c'],
  ['zsh', '-lc'],
];

const RULE_INTERPRETERS = new Set(['doas', 'xargs', 'eval', 'exec', 'nohup', 'timeout', 'npx', 'bunx', 'ssh']);
const VERSIONED_PYTHON_PATTERN = /^python3\.\d+$/;
const VERSIONED_PERL_PATTERN = /^perl5\.\d+$/;
const isVersionedInterpreter = (word: string) =>
  VERSIONED_PYTHON_PATTERN.test(word) || VERSIONED_PERL_PATTERN.test(word);

function commandVariants(words: readonly string[]): string[][] {
  if (!words.length) return [];
  const lower = words.map(w => w.toLowerCase());
  const base = lower[0]!.replace(/^.*[\\/]/, '');
  return base && base !== lower[0] ? [lower, [base, ...lower.slice(1)]] : [lower];
}

/**
 * True khi `words` là tiền tố bị cấm gợi ý hoặc tiền tố rộng hơn của một mục bị cấm (vd `npm` cho
 * `npm run`, hay `git push` dưới `git`): không bao giờ tổng quát hóa thành `Tool(<prefix>:*)`.
 */
export function isBannedPrefixSuggestion(words: readonly string[]): boolean {
  if (!words.length || words.some(w => !w || w.includes('*'))) return true;
  for (const variant of commandVariants(words)) {
    if (RULE_INTERPRETERS.has(variant[0]!) || isVersionedInterpreter(variant[0]!)) return true;
    for (const banned of BANNED_PREFIX_SUGGESTIONS) {
      const len = Math.min(variant.length, banned.length);
      if (len > 0 && Array.from({length: len}, (_, i) => variant[i] === banned[i]!.toLowerCase()).every(Boolean))
        return true;
    }
  }
  return false;
}

/** True khi một lệnh chính xác không có toán hạng cụ thể nào ngoài tiền tố bị cấm hoặc trình thông dịch. */
function isMeaninglessExactCommand(words: readonly string[]): boolean {
  if (!words.length || words.some(w => !w || w.includes('*'))) return true;
  for (const variant of commandVariants(words)) {
    if (variant.length === 1 && (RULE_INTERPRETERS.has(variant[0]!) || isVersionedInterpreter(variant[0]!)))
      return true;
    if (
      variant.length === 2 &&
      ((VERSIONED_PYTHON_PATTERN.test(variant[0]!) && (variant[1] === '-' || variant[1] === '-c')) ||
        (VERSIONED_PERL_PATTERN.test(variant[0]!) && variant[1] === '-e'))
    )
      return true;
    for (const banned of BANNED_PREFIX_SUGGESTIONS) {
      if (variant.length <= banned.length && variant.every((word, index) => word === banned[index]!.toLowerCase()))
        return true;
    }
  }
  return false;
}

/**
 * Bảo vệ kiểu Codex `BANNED_PREFIX_SUGGESTIONS` + `prefix_rule_would_approve_all_commands`: rule sửa đổi
 * `always` phải là rule có phạm vi hợp lệ, không bao giờ gom tất (`Bash`, `Bash(*)`), không phải wildcard
 * tiền tố bị cấm. Khi có truyền `request`,
 * rule đó cũng phải duyệt được mọi phân đoạn của request.
 */
export function isSafeAlwaysRule(
  rule: string,
  request?: {tool: PermissionRuleTool; target: string; segments?: string[] | null},
): boolean {
  if (!permissionRuleSchema.safeParse(rule).success) return false;
  if (rule.startsWith('mcp__')) {
    const parts = rule.split('__');
    // Một tool cụ thể (`mcp__server__tool`) có thể lưu. Cả server hoặc wildcard thì không.
    if (parts.length !== 3 || parts.some(part => !part || part.includes('*'))) return false;
    if (
      request &&
      permissionRuleDecision({allow: [rule], ask: [], deny: []}, {tool: 'Mcp', target: request.target}) !== 'allow'
    )
      return false;
    return true;
  }
  const parsed = /^(\w+)(?:\((.*)\))?$/.exec(rule);
  if (!parsed || !parsed[2]) return false;
  const tool = parsed[1] as PermissionRuleTool;
  const pattern = parsed[2].trim();
  if (!pattern || /^\*+$|^:\*$/.test(pattern)) return false;
  if (COMMAND_RULE_TOOLS.includes(tool)) {
    if (pattern.endsWith(':*')) {
      const prefix = pattern.slice(0, -2).trim();
      if (!prefix || prefix.includes('*')) return false;
      if (isBannedPrefixSuggestion(prefix.split(/\s+/).filter(Boolean))) return false;
    } else {
      if (pattern.includes('*')) return false;
      if (isMeaninglessExactCommand(pattern.split(/\s+/).filter(Boolean))) return false;
    }
    if (permissionRuleMatches(rule, {tool, target: '__futryn_unrelated_command__'})) return false;
    if (request && permissionRuleDecision({allow: [rule], ask: [], deny: []}, request) !== 'allow') return false;
  }
  return true;
}

/**
 * Rule Allow cấp dự án mà câu trả lời `always` lưu (ADR 0028/0055), kiểu Claude: tiền tố lệnh
 * (`Bash(npm test:*)`) - hoặc lệnh chính xác với tiền tố bị cấm, trình thông dịch/wrapper
 * hay request `exact` như lệnh nguy hiểm - file chính xác cho sửa đổi/đọc bí mật, và
 * domain cho truy cập web. Trả null khi không có rule có nghĩa nào đại diện an toàn cho request.
 */
export function suggestPermissionRule(request: {
  tool: PermissionRuleTool;
  target: string;
  /** Tool chạy lệnh: rule cho chính xác lệnh này, không bao giờ là tiền tố. */
  exact?: boolean;
}): string | null {
  const clean = (value: string) =>
    value
      .replace(/[()\n\u0000-\u001f]/g, '')
      .trim()
      .slice(0, 200);
  if (COMMAND_RULE_TOOLS.includes(request.tool)) {
    const command = clean(request.target);
    if (!command || /[;&|<>`\n*]|\$\(/.test(command)) return null;
    const words = command.split(/\s+/).filter(Boolean);
    if (!words.length) return null;
    const prefixWords =
      words.length > 1 && !words[1]!.startsWith('-') && /^[\w.:@/-]+$/.test(words[1]!)
        ? [words[0]!, words[1]!]
        : [words[0]!];
    const exact = request.exact || isBannedPrefixSuggestion(prefixWords);
    const rule = exact ? `${request.tool}(${command})` : `${request.tool}(${prefixWords.join(' ')}:*)`;
    return isSafeAlwaysRule(rule, {
      tool: request.tool,
      target: request.target.trim(),
      segments: [request.target.trim()],
    })
      ? rule
      : null;
  }
  if (request.tool === 'Edit' || request.tool === 'Read') {
    const path = clean(request.target);
    const rule = path && !path.includes(', ') ? `${request.tool}(${path.startsWith('/') ? '/' : ''}${path})` : null;
    return rule && isSafeAlwaysRule(rule) ? rule : null;
  }
  if (request.tool === 'WebFetch') {
    let host = clean(request.target);
    try {
      host = new URL(request.target).hostname;
    } catch {
      /* host thuần */
    }
    const rule = host ? `WebFetch(domain:${host})` : null;
    return rule && isSafeAlwaysRule(rule) ? rule : null;
  }
  return null;
}
