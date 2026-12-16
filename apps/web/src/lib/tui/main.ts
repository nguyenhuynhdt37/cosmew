import type {Locale} from '../site-config';
import {REGISTRY_CANDIDATES} from '../tui-scenarios';
import {
  TERMINAL_TASK_STATUSES,
  TUI_EFFORTS,
  TUI_MODELS,
  type ApprovalDecision,
  type CommandExecutionContext,
  type CommandExecutionResult,
  type CompletionItem,
  type McpDoctorReport,
  type McpServerItem,
  type OutputTone,
  type PendingApproval,
  type PromptTurnPlan,
  type SessionGrant,
  type SubagentFollowUpResult,
  type TaskItem,
  type TranscriptEntry,
  type TuiEffortLevel,
  type TuiModelId,
  type TuiRuntimeState,
} from '../tui-types';
import {
  adaptPendingApprovalForMode,
  applyTuiCompletion,
  formatAlwaysRule,
  getTuiCompletions,
  resolvePendingApproval,
} from './completions-approval';
import {buildPromptTurn} from './prompt-turn';
import {createInitialScenarioData} from './scenarios-initial';
import {executeSlashCommand} from './slash-handlers';
import {
  buildMcpDoctorReport,
  createShellTask,
  createSubagentTask,
  nextTuiEntryId,
  outEntry,
  sendSubagentFollowUp,
} from './tasks-mcp-helpers';

export function createInitialTuiState(locale: Locale): TuiRuntimeState {
  return {
    modelId: 'claude-sonnet-4.5',
    effort: 'high',
    sandboxEnabled: false,
    detailsOpen: false,
    diffOpen: true,
    promptKb: 14.5,
    turnCount: 1,
    inputTokens: 3840,
    outputTokens: 620,
    sessionGrants: [],
    allowRules: [],
    ...createInitialScenarioData(locale),
  };
}

export {
  REGISTRY_CANDIDATES,
  TERMINAL_TASK_STATUSES,
  TUI_EFFORTS,
  TUI_MODELS,
  adaptPendingApprovalForMode,
  applyTuiCompletion,
  buildMcpDoctorReport,
  buildPromptTurn,
  createShellTask,
  createSubagentTask,
  executeSlashCommand,
  formatAlwaysRule,
  getTuiCompletions,
  nextTuiEntryId,
  outEntry,
  resolvePendingApproval,
  sendSubagentFollowUp,
  type ApprovalDecision,
  type CommandExecutionContext,
  type CommandExecutionResult,
  type CompletionItem,
  type McpDoctorReport,
  type McpServerItem,
  type OutputTone,
  type PendingApproval,
  type PromptTurnPlan,
  type SessionGrant,
  type SubagentFollowUpResult,
  type TaskItem,
  type TranscriptEntry,
  type TuiEffortLevel,
  type TuiModelId,
  type TuiRuntimeState,
};
