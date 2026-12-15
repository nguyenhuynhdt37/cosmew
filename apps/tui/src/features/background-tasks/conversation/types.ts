import type {SubagentSummaryView} from '@cosmew/contracts';
import type {MouseEvent} from '@opentui/core';
import type {AgentPresentation} from '../conversation-logic';
import type {VisibleTask} from '../tasks';
import {graphemes, safeText, stringCells} from '../../../ui/primitives/text-layout';

export interface AgentConversationProps {
  task: VisibleTask;
  fallbackChild?: SubagentSummaryView;
  width: number;
  onBack(): void;
  onStop(): void;
  message?: string;
  backLabel?: string;
  onSwitch?(delta: number): void;
  agentPosition?: string;
  presentation?: AgentPresentation;
  onPresentation?(value: AgentPresentation): void;
}

export function isPrimaryClick(event: MouseEvent): boolean {
  return event.button === 0 && !event.modifiers?.shift && !event.modifiers?.alt && !event.modifiers?.ctrl;
}

/** Keep the compose cursor `▏`, recent draft tail, and trailing key hints visible inside narrow bars. */
export function formatAgentComposeLine(
  draft: string,
  width: number,
  sendKey: string,
  cancelKey: string,
  sending = false,
  language: 'en' | 'vi' = 'en',
): string {
  const suffix = ` · ${sendKey} ${language === 'vi' ? 'gửi' : 'send'} · ${cancelKey} ${language === 'vi' ? 'hủy' : 'cancel'}`;
  if (sending) return `${language === 'vi' ? 'Đang gửi…' : 'Sending…'}${suffix}`;
  const prefix = language === 'vi' ? 'Tin nhắn: ' : 'Message: ';
  const cursor = '▏';
  const cleanDraft = safeText(draft);
  const budget = width - stringCells(prefix) - stringCells(cursor) - stringCells(suffix);
  if (budget <= 0 || stringCells(cleanDraft) <= budget) {
    return `${prefix}${cleanDraft}${cursor}${suffix}`;
  }
  if (budget === 1) return `${prefix}…${cursor}${suffix}`;
  const clusters = Array.from(graphemes.segment(cleanDraft), part => part.segment);
  let tail = '';
  let used = 1;
  for (let i = clusters.length - 1; i >= 0; i--) {
    const seg = clusters[i]!;
    const cells = stringCells(seg);
    if (used + cells > budget) break;
    tail = seg + tail;
    used += cells;
  }
  return `${prefix}…${tail}${cursor}${suffix}`;
}
