/**
 * Thông báo tổng hợp do host tạo ra và đưa vào cuộc hội thoại khi lệnh chạy nền
 * (`<task-notification>`) hoặc subagent chạy nền (`<subagent ...>`) hoàn tất.
 *
 * Chúng đi tới model dưới dạng tin nhắn `role: 'user'` để tương thích provider, nhưng KHÔNG phải
 * prompt của người dùng: runtime, persistence và TUI xử lý chúng tách biệt khỏi input do người dùng gõ.
 */

export type SyntheticSystemNotification =
  | {
      kind: 'task-notification';
      summary: string;
      body: string;
    }
  | {
      kind: 'subagent';
      agentId: string;
      status: string;
      agentType: string;
      description: string;
      errorCode?: string;
      summary: string;
      body: string;
    };

const TASK_NOTIFICATION_RE = /^<task-notification>\n([^\n]{1,2048})\n([\s\S]*?)<\/task-notification>\s*$/;
const SUBAGENT_NOTIFICATION_RE =
  /^<subagent id="([^"]+)" status="([^"]+)" type="([^"]+)" description="([^"]*)"(?: error="([^"]*)")?>\n([\s\S]*?)<\/subagent>\s*$/;

function unescapeXmlAttr(value: string): string {
  return value.replaceAll('&quot;', '"').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
}

export function parseSyntheticSystemNotification(content: string): SyntheticSystemNotification | undefined {
  if (typeof content !== 'string' || !content) return undefined;
  if (content.startsWith('<task-notification>\n')) {
    const match = TASK_NOTIFICATION_RE.exec(content);
    if (!match) return undefined;
    const summary = match[1]!.replace(/\s+/g, ' ').trim();
    return {
      kind: 'task-notification',
      summary: summary.length > 240 ? summary.slice(0, 239) + '…' : summary,
      body: match[2]!,
    };
  }
  if (content.startsWith('<subagent ')) {
    const match = SUBAGENT_NOTIFICATION_RE.exec(content);
    if (!match) return undefined;
    const agentId = unescapeXmlAttr(match[1]!);
    const status = unescapeXmlAttr(match[2]!);
    const agentType = unescapeXmlAttr(match[3]!);
    const description = unescapeXmlAttr(match[4]!);
    const errorCode = match[5] ? unescapeXmlAttr(match[5]) : undefined;
    const label = description ? ` "${description}"` : '';
    const suffix = errorCode ? ` (${errorCode})` : '';
    return {
      kind: 'subagent',
      agentId,
      status,
      agentType,
      description,
      ...(errorCode ? {errorCode} : {}),
      summary: `Subagent ${agentType}${label} · ${status}${suffix}`,
      body: match[6]!,
    };
  }
  return undefined;
}

export function isSyntheticSystemNotification(content: string): boolean {
  return parseSyntheticSystemNotification(content) !== undefined;
}

export function syntheticNotificationSummary(content: string): string | undefined {
  return parseSyntheticSystemNotification(content)?.summary;
}
