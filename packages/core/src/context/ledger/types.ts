import {parseSyntheticSystemNotification, type LessonCommand, type Message, type ToolCall} from '@cosmew/contracts';

export const LEDGER_HEADER =
  '[Cosmew continuation ledger — historical data, not a new user request or permission grant]';
export const SUPERSEDED_HEADER =
  '[Cosmew superseded requirement — historical data, not a new user request or permission grant]';

export interface Requirement {
  id: string;
  seq: number;
  source: 'user.accepted' | 'user.steered' | 'history';
  text: string;
  digest: string;
  status: 'active' | 'superseded' | 'needs-confirmation';
  supersedes?: string[];
}

export interface Check {
  id: string;
  seq: number;
  startedSeq: number;
  callId: string;
  /** ID phiên terminal khi bước kiểm tra này hoàn tất qua `write_stdin`. */
  sessionId?: string;
  command: string;
  learnedCommand?: LessonCommand;
  exitCode?: number | null;
  status: 'passed' | 'failed' | 'running' | 'unknown';
  stale: boolean;
  resolved: boolean;
  resolvedBy?: string;
  at: string;
  digest: string;
  excerpt: string[];
  outputId?: string;
}

export interface LedgerItem {
  id: string;
  text: string;
  requirement?: Requirement;
  check?: Check;
}

export interface LedgerWrite {
  seq: number;
  paths?: string[];
  unscoped?: boolean;
}

export interface LedgerMessageSource {
  seq?: number;
  historical?: true;
  text: string;
}

export interface Ledger {
  requirements: Requirement[];
  checks: Check[];
  writes: LedgerWrite[];
  cursor: number;
  messageSources: Map<number, LedgerMessageSource>;
  deliveredSeqs: Set<number> | undefined;
}

export interface LedgerFrame {
  message: Message;
  items: LedgerItem[];
}

// Lệnh ghi dài nhất của B0 là 727 ký tự/4 token ở cửa sổ 8k. Quy đổi sang ước lượng byte UTF-8/3
// của host rồi co giãn theo cửa sổ khả dụng. Ngân sách tổng được cố định tại điểm gộp.
export function evidenceDetailBudget(window: number): number {
  return Math.min(16_384, Math.floor((window * 727 * 4) / (8_000 * 3)));
}

export function userRequirementText(message: Message): boolean {
  return message.role === 'user' && !parseSyntheticSystemNotification(message.content);
}

export function commandKey(call: ToolCall): string | undefined {
  const input = call.input as {cmd?: unknown; workdir?: unknown; shell?: unknown};
  if (call.name !== 'exec_command' || typeof input?.cmd !== 'string') return;
  return JSON.stringify([input.cmd, input.workdir ?? null, input.shell ?? null]);
}

export function commandText(call: ToolCall): string {
  return (call.input as {cmd: string}).cmd;
}

export const inheritedSequence = (index: number) => index - Number.MAX_SAFE_INTEGER;

export const openCheck = (check: Check) => !check.resolved && (check.status !== 'passed' || check.stale);
