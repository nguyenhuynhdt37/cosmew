import type {Database} from 'bun:sqlite';
import type {
  ActiveTaskCheckpoint,
  Attachment,
  ContextSnapshot,
  ConversationStore,
  ExecutionEventData,
  InheritedContinuation,
  Message,
  PlanProposal,
  PlanState,
  PromptHistoryEntry,
  PromptHistoryScope,
  RecoveredConversation,
  RetractQueuedOptions,
  Selection,
  SessionInterventionStats,
  SessionRecord,
  SessionSummary,
  SubagentSessionRecord,
  SubagentStatus,
  TurnReceipt,
  Usage,
  UsageBreakdown,
} from '@cosmew/contracts';
import {ExecutionJournal} from '../journal/main';
import {getSharedDbRevisions} from '../journal/revisions';
import {
  beginExecution,
  enqueueNextTurn,
  listNextTurn,
  moveQueuedInputToInbox,
  recordExecution,
  recoverConversation,
  retractQueuedInput,
  saveAttachments,
  supersedeRequirement,
} from './execution-inbox';
import {
  bindWorkspace,
  copyContextPrefix,
  createSession,
  deleteSession,
  demoteEmptyToGlobal,
  forkSession,
  promoteEmptyGlobalSession,
  renameSession,
  updateSelection,
} from './lifecycle';
import {
  addInstructionDirectory,
  addUsage,
  appendContext,
  appendMessage,
  completeTurn,
  interruptTurn,
  listInstructionDirectories,
  observeTurn,
  saveContextSnapshot,
  saveTask,
} from './mutations';
import {deletePlan, loadPlan, loadPlanProposal, savePlan, savePlanProposal} from './plans';
import {
  getSession,
  getSessionInterventionStats,
  getSessionWorkspace,
  listQuotaSources,
  projectedSessions,
  queryPromptHistory,
} from './queries';
import {getSubagentSession, listSubagentSessions, saveSubagentSession, updateSubagentSession} from './subagents';
import {MAX_SESSION_ATTACHMENT_BYTES, MAX_SESSION_INSTRUCTION_DIRECTORIES, type SessionStoreContext} from './types';

export {MAX_SESSION_ATTACHMENT_BYTES, MAX_SESSION_INSTRUCTION_DIRECTORIES};

export class SqliteConversations implements ConversationStore {
  private readonly ctx: SessionStoreContext;

  constructor(db: Database, redact: (value: string) => string = value => value, historyWorkspace?: string) {
    this.ctx = {
      db,
      redact,
      historyWorkspace,
      shared: getSharedDbRevisions(db),
      journal: new ExecutionJournal(db, redact),
      recoverCache: new Map(),
      sessionCache: new Map(),
      subagentSessionCache: new Map(),
      subagentListCache: new Map(),
    };
  }

  /** Hộp thư bền vững, chỉ được tiêu thụ bởi transaction chấp nhận người dùng của beginExecution. */
  enqueueNextTurn(id: string, content: string): {id: string; content: string} {
    return enqueueNextTurn(this.ctx, id, content);
  }

  listNextTurn(id: string): readonly {id: string; content: string}[] {
    return listNextTurn(this.ctx.db, id);
  }

  /** Chuyển giao nguyên tử cho send-now: khi gặp sự cố chỉ thấy steering cũ hoặc bản thay thế trong inbox. */
  moveQueuedInputToInbox(id: string, live: readonly {steerId: string; content: string}[]): void {
    moveQueuedInputToInbox(this.ctx, id, live);
  }

  /** Tuần tự hoá cùng beginExecution; các id đang chạy thuộc quyền sở hữu độc quyền của Conversation. */
  retractQueuedInput(
    id: string,
    live: readonly {steerId: string; content: string}[] = [],
    options: RetractQueuedOptions & {claimedIds?: readonly string[]} = {},
  ): {steerId: string; content: string}[] {
    return retractQueuedInput(this.ctx, id, live, options);
  }

  beginExecution(
    id: string,
    user: Message,
    receipt: TurnReceipt,
    carried: string[] = [],
    queuedInputId?: string,
  ): number {
    return beginExecution(this.ctx, id, user, receipt, carried, queuedInputId);
  }

  recordExecution(id: string, turnId: string, event: ExecutionEventData): number {
    return recordExecution(this.ctx, id, turnId, event);
  }

  supersedeRequirement(id: string, requirementId: string, byId: string): void {
    supersedeRequirement(this.ctx, id, requirementId, byId);
  }

  recover(id: string): RecoveredConversation {
    return recoverConversation(this.ctx, id);
  }

  /**
   * Tệp đa phương tiện của một kết quả tool (ADR 0041). Giới hạn theo hội thoại: khi tổng dung lượng vượt
   * `MAX_SESSION_ATTACHMENT_BYTES`, các kết quả cũ nhất mất phần media (vẫn giữ văn bản).
   */
  saveAttachments(id: string, callId: string, attachments: Attachment[]): void {
    saveAttachments(this.ctx, id, callId, attachments);
  }

  savePlanProposal(id: string, proposal: PlanProposal): PlanProposal {
    return savePlanProposal(this.ctx, id, proposal);
  }

  loadPlanProposal(id: string): PlanProposal | null {
    return loadPlanProposal(this.ctx.db, id);
  }

  savePlan(id: string, plan: PlanState): void {
    savePlan(this.ctx, id, plan);
  }

  loadPlan(id: string): PlanState | null {
    return loadPlan(this.ctx.db, id);
  }

  deletePlan(id: string): void {
    deletePlan(this.ctx, id);
  }

  saveSubagentSession(record: SubagentSessionRecord): void {
    saveSubagentSession(this.ctx, record);
  }

  updateSubagentSession(
    id: string,
    patch: {status: SubagentStatus; finishedAt?: string | null; errorCode?: string | null},
  ): void {
    updateSubagentSession(this.ctx, id, patch);
  }

  getSubagentSession(id: string): SubagentSessionRecord | undefined {
    return getSubagentSession(this.ctx, id);
  }

  listSubagentSessions(parentConversationId: string): SubagentSessionRecord[] {
    return listSubagentSessions(this.ctx, parentConversationId);
  }

  /** Ghi nhớ thư mục chứa AGENTS.md lồng nhau cho session này (ADR 0041); tối đa 64 mỗi session. */
  addInstructionDirectory(id: string, directory: string): void {
    addInstructionDirectory(this.ctx.db, id, directory);
  }

  listInstructionDirectories(id: string): string[] {
    return listInstructionDirectories(this.ctx.db, id);
  }

  saveTask(id: string, task: ActiveTaskCheckpoint): void {
    saveTask(this.ctx, id, task);
  }

  saveContextSnapshot(id: string, snapshot: ContextSnapshot): void {
    saveContextSnapshot(this.ctx, id, snapshot);
  }

  create(selection: Selection): string {
    return createSession(this.ctx, selection);
  }

  updateSelection(id: string, selection: Selection): void {
    updateSelection(this.ctx, id, selection);
  }

  fork(id: string, selection: Selection): SessionRecord {
    return forkSession(this.ctx, id, selection);
  }

  /** Ngữ cảnh sao chép hoặc tổng hợp không phải lượt gửi prompt mới và không được vào lịch sử prompt. */
  copyContextPrefix(id: string, fromId: string, prefix: readonly Message[]): number {
    return copyContextPrefix(this.ctx, id, fromId, prefix);
  }

  appendContext(id: string, message: Message, source?: InheritedContinuation): number {
    return appendContext(this.ctx, id, message, source);
  }

  append(
    id: string,
    message: Message,
    state: 'pending' | 'committed',
    receipt?: TurnReceipt,
    includeHistory = true,
  ): number {
    return appendMessage(this.ctx, id, message, state, receipt, includeHistory);
  }

  complete(id: string, revision: number, message: Message, receipt?: TurnReceipt, intermediate: Message[] = []): void {
    completeTurn(this.ctx, id, revision, message, receipt, intermediate);
  }

  /** Gộp vào biên nhận agent khi có; ngược lại giữ riêng hạch toán của session. */
  addUsage(id: string, usage: Usage): void {
    addUsage(this.ctx, id, usage);
  }

  observeTurn(id: string, revision: number, receipt: TurnReceipt): void {
    observeTurn(this.ctx, id, revision, receipt);
  }

  interrupt(id: string, revision: number, receipt?: TurnReceipt, appliedSteps: Message[] = []): void {
    interruptTurn(this.ctx, id, revision, receipt, appliedSteps);
  }

  /** Danh tính workspace bất biến; khôi phục ở nơi khác không bao giờ gắn nhãn lại prompt cũ. */
  bindWorkspace(id: string, workspace: string): void {
    bindWorkspace(this.ctx, id, workspace);
  }

  /**
   * Cuộc trò chuyện độc lập dự án (ADR 0196) được cấp tool workspace trước tin nhắn đầu tiên sẽ chuyển thành
   * session dự án. Session đã có lịch sử giữ nguyên danh tính.
   */
  promoteEmptyGlobalSession(id: string, workspace: string): boolean {
    return promoteEmptyGlobalSession(this.ctx, id, workspace);
  }

  /** Session chỉ chat mới được tạo dưới workspace khởi chạy và gắn nhãn lại trước khi có tin nhắn. */
  demoteEmptyToGlobal(id: string, workspace: string): boolean {
    return demoteEmptyToGlobal(this.ctx, id, workspace);
  }

  /** Đọc danh tính mà không kích hoạt phục hồi hội thoại hay nạp lịch sử của nó. */
  workspace(id: string): string | null | undefined {
    return getSessionWorkspace(this.ctx.db, id);
  }

  promptHistory(input: {
    scope: PromptHistoryScope;
    sessionId?: string;
    workspace: string;
    limit?: number;
  }): PromptHistoryEntry[] {
    return queryPromptHistory(this.ctx, input);
  }

  /** `includeOthers` giữ các session của dự án khác (gắn nhãn theo `workspace`/`scope`) cho lịch sử theo nhóm. */
  list(workspace?: string, options: {includeOthers?: boolean} = {}): SessionSummary[] {
    return projectedSessions(this.ctx, workspace, options.includeOthers === true);
  }

  /** Đọc các nguồn tính hạn mức mà không nạp bản ghi hội thoại, tệp đính kèm hay journal phục hồi. */
  listQuotaSources(workspace: string): Pick<UsageBreakdown, 'accountId' | 'providerId' | 'modelId' | 'quota'>[] {
    return listQuotaSources(this.ctx.db, workspace);
  }

  rename(id: string, title: string): boolean {
    return renameSession(this.ctx, id, title);
  }

  get(id: string): SessionRecord | undefined {
    return getSession(this.ctx, id);
  }

  delete(id: string): boolean {
    return deleteSession(this.ctx, id);
  }

  interventionStats(id: string): SessionInterventionStats {
    return getSessionInterventionStats(this.ctx.db, id);
  }
}
