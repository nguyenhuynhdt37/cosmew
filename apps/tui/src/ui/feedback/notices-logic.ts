import type {ModelEvent, SubagentNotice} from '@cosmew/contracts';
import {safeText} from '../primitives/text-layout';
export type NoticeSeverity = 'info' | 'success' | 'warning' | 'error';
export interface TranscriptNotice {
  id: string;
  text: string;
  /** An out-of-turn event carries the outcome of a background command or agent. */
  kind?: 'note' | 'event';
  severity?: NoticeSeverity;
  ok?: boolean;
}
/** `Background command "<description>" completed (exit code 0)` (reference L07). Exit codes come from the host. */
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
/** Hook output (`⎿  <Name> says: …`) has no SDK source yet; hosts that get it can pass this to `addNotice`. */
export function hookNotice(name: string, text: string): string {
  return `${name} says: ${text}`;
}
