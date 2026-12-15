import {combineUsage, type SubagentEvent, type SubagentTranscriptStep, type Usage} from '@cosmew/contracts';
import {cloneTranscriptSteps, formatSubagentToolCallTarget, truncateBalanced} from '../transcript/format';
import {abortSiblingsIfAggregateExceeded} from './reservations';
import type {SubagentRuntimeState} from './state';
import type {ActiveSubagentTask, ChildRunContext} from './task-types';

/** Drives one child turn and mirrors its events into the registry task and out as `subagent.*` events. */
export async function consumeTurn(
  state: SubagentRuntimeState,
  task: ActiveSubagentTask,
  runContext: ChildRunContext,
  childSignal: AbortSignal,
  emit: (event: SubagentEvent) => void,
  onUsage: (usage: Usage) => void,
): Promise<string> {
  const {agentId, callId, profile, description} = runContext;
  const priorUsage = task.usage;
  let latestUsage: Usage | null = null;
  let finalText = '';
  let responseStart = 0;
  const runningTools = new Map<string, string>();
  let textStep: SubagentTranscriptStep | undefined;
  let textDirty = false;
  let textTimer: ReturnType<typeof setTimeout> | undefined;
  const clearTextTimer = () => {
    if (textTimer !== undefined) clearTimeout(textTimer);
    textTimer = undefined;
  };
  // Redact the complete response before truncating: secrets can span provider deltas.
  // Coalesce token bursts rather than broadcasting a full transcript per token.
  const flushText = () => {
    clearTextTimer();
    if (!textDirty || childSignal.aborted) return;
    textDirty = false;
    const text = truncateBalanced(state.deps.redact(finalText.slice(responseStart)), 4000);
    if (!textStep && text) {
      textStep = {kind: 'text', text};
      task.steps.push(textStep);
      if (task.steps.length > 64) task.steps.splice(0, task.steps.length - 64);
    } else if (textStep) {
      if (textStep.text === text) return;
      textStep.text = text;
    } else return;
    progress();
  };
  const progress = (extra: Partial<Extract<SubagentEvent, {type: 'subagent.progress'}>> = {}) =>
    emit({
      type: 'subagent.progress',
      callId,
      agentId,
      agentType: profile.id,
      description,
      ...(task.currentTool ? {currentTool: task.currentTool} : {}),
      toolCount: task.toolCount,
      usage: task.usage ?? latestUsage,
      steps: cloneTranscriptSteps(task.steps),
      ...(task.background ? {background: true} : {}),
      ...extra,
    });

  try {
    for await (const event of state.deps.runChildTurn(runContext, childSignal)) {
      childSignal.throwIfAborted();
      if (event.type === 'started') {
        flushText();
        responseStart = finalText.length;
        textStep = undefined;
      } else if (event.type === 'textDelta') {
        finalText += event.text;
        textDirty = true;
        textTimer ??= setTimeout(flushText, 100);
      } else if (event.type === 'responseDiscarded') {
        clearTextTimer();
        textDirty = false;
        finalText = finalText.slice(0, responseStart);
        if (textStep) {
          const index = task.steps.indexOf(textStep);
          if (index >= 0) task.steps.splice(index, 1);
          textStep = undefined;
          progress();
        }
      } else if (event.type === 'usage') {
        latestUsage = event.usage;
        task.turnUsage = event.usage;
        task.usage = priorUsage ? combineUsage(priorUsage, event.usage) : event.usage;
        onUsage(event.usage);
        abortSiblingsIfAggregateExceeded(state, task);
        progress();
      } else if (event.type === 'toolCallComplete') {
        flushText();
        task.toolCount++;
        const target = state.deps.redact(formatSubagentToolCallTarget(event.call)).slice(0, 200);
        const label = target ? `${event.call.name} ${target}` : event.call.name;
        runningTools.set(event.call.id, label);
        task.currentTool = label;
        task.steps.push({
          kind: 'tool',
          callId: event.call.id,
          toolName: event.call.name,
          ...(target ? {target} : {}),
          status: 'running',
        });
        if (task.steps.length > 64) task.steps.splice(0, task.steps.length - 64);
        progress({currentTool: task.currentTool});
      } else if (event.type === 'toolResult') {
        runningTools.delete(event.result.callId);
        task.currentTool = [...runningTools.values()].at(-1);
        const step = task.steps.findLast(s => s.kind === 'tool' && s.callId === event.result.callId);
        if (step) {
          step.status = event.result.status;
          step.output = state.deps.redact(event.result.content).slice(0, 500);
        }
        progress();
      } else if (event.type === 'completed') {
        flushText();
        latestUsage = event.usage;
        task.turnUsage = event.usage;
        task.usage = priorUsage ? combineUsage(priorUsage, event.usage) : event.usage;
        onUsage(event.usage);
      }
    }
    flushText();
    return finalText;
  } finally {
    clearTextTimer();
  }
}
