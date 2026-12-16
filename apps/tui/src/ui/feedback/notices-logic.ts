import type {ModelEvent, SubagentNotice} from '@cosmew/contracts';
import {safeText} from '../primitives/text-layout';
export type NoticeSeverity = 'info' | 'success' | 'warning' | 'error';
export interface TranscriptNotice {
  id: string;
  text: string;
  /** Sự kiện ngoài turn mang kết quả của lệnh nền hoặc agent chạy nền. */
  kind?: 'note' | 'event';
  severity?: NoticeSeverity;
  ok?: boolean;
}
/** `Background command "<description>" completed (exit code 0)` (tham chiếu L07). Mã thoát lấy từ host. */
export function backgroundCommandNotice(description: string, exitCode: number | null): TranscriptNotice {
  const text =
    exitCode === 0
      ? `Background command "${description}" completed (exit code 0)`
      : `Background command "${description}" failed with ${exitCode === null ? 'a signal' : `exit code ${exitCode}`}`;
  return {id: crypto.randomUUID(), text: safeText(text), kind: 'event', ok: exitCode === 0};
}
export function compactionNotice(event: Extract<ModelEvent, {type: 'context.compacted'}>): string {
  return `Context compacted (${event.strategy === 'model' ? 'summarized by the model' : 'excerpt checkpoint'}${event.fallback ? '; model summary failed' : ''}): ~${event.tokensBefore} → ~${event.tokensAfter} tokens.`;
}
export function subagentNotice(notice: SubagentNotice): string {
  return `Subagent ${notice.agentType}: ${notice.description} · ${notice.status} · ${notice.delivery}`;
}
/** Đầu ra hook (`⎿  <Name> says: …`) chưa có nguồn SDK; host nào nhận được có thể truyền vào `addNotice`. */
export function hookNotice(name: string, text: string): string {
  return `${name} says: ${text}`;
}
