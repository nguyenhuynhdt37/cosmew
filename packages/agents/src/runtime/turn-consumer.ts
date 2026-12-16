import {
  combineUsage,
  type ModelEvent,
  type SubagentEvent,
  type SubagentTranscriptStep,
  type Usage,
} from '@cosmew/contracts';
import {cloneTranscriptSteps, formatSubagentToolCallTarget, truncateBalanced} from '../transcript/format';
import {abortSiblingsIfAggregateExceeded} from './reservations';
import type {SubagentRuntimeState} from './state';
import type {ActiveSubagentTask, ChildRunContext} from './task-types';

export interface ConsumeTurnOptions {
  state: SubagentRuntimeState;
  task: ActiveSubagentTask;
  runContext: ChildRunContext;
  childSignal: AbortSignal;
  emit: (event: SubagentEvent) => void;
  onUsage: (usage: Usage) => void;
}

const MAX_TRANSCRIPT_STEPS = 64;

function trimTranscriptSteps(steps: SubagentTranscriptStep[]): void {
  if (steps.length > MAX_TRANSCRIPT_STEPS) {
    steps.splice(0, steps.length - MAX_TRANSCRIPT_STEPS);
  }
}

/** Điều khiển một turn của con và phản ánh các sự kiện vào registry task cũng như phát ra thành sự kiện `subagent.*`. */
export async function consumeTurn(options: ConsumeTurnOptions): Promise<string> {
  const {state, task, runContext, childSignal, emit, onUsage} = options;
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

  // Redact toàn bộ phản hồi trước khi cắt ngắn vì bí mật có thể nằm trải qua nhiều delta từ provider.
  // Gộp các đợt token dồn dập thay vì phát toàn bộ bản ghi cho từng token.
  const flushText = () => {
    clearTextTimer();
    if (!textDirty || childSignal.aborted) return;
    textDirty = false;
    const text = truncateBalanced(state.deps.redact(finalText.slice(responseStart)), 4000);
    if (!textStep && text) {
      textStep = {kind: 'text', text};
      task.steps.push(textStep);
      trimTranscriptSteps(task.steps);
    } else if (textStep) {
      if (textStep.text === text) return;
      textStep.text = text;
    } else {
      return;
    }
    progress();
  };

  const recordUsage = (usage: Usage) => {
    latestUsage = usage;
    task.turnUsage = usage;
    task.usage = priorUsage ? combineUsage(priorUsage, usage) : usage;
    onUsage(usage);
  };

  const handleResponseDiscarded = () => {
    clearTextTimer();
    textDirty = false;
    finalText = finalText.slice(0, responseStart);
    if (!textStep) return;
    const index = task.steps.indexOf(textStep);
    if (index >= 0) task.steps.splice(index, 1);
    textStep = undefined;
    progress();
  };

  const handleToolCallComplete = (event: Extract<ModelEvent, {type: 'toolCallComplete'}>) => {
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
    trimTranscriptSteps(task.steps);
    progress({currentTool: task.currentTool});
  };

  const handleToolResult = (event: Extract<ModelEvent, {type: 'toolResult'}>) => {
    runningTools.delete(event.result.callId);
    task.currentTool = [...runningTools.values()].at(-1);
    const step = task.steps.findLast(s => s.kind === 'tool' && s.callId === event.result.callId);
    if (step) {
      step.status = event.result.status;
      step.output = state.deps.redact(event.result.content).slice(0, 500);
    }
    progress();
  };

  const handleEvent = (event: ModelEvent) => {
    switch (event.type) {
      case 'started':
        flushText();
        responseStart = finalText.length;
        textStep = undefined;
        break;
      case 'textDelta':
        finalText += event.text;
        textDirty = true;
        textTimer ??= setTimeout(flushText, 100);
        break;
      case 'responseDiscarded':
        handleResponseDiscarded();
        break;
      case 'usage':
        recordUsage(event.usage);
        abortSiblingsIfAggregateExceeded(state, task);
        progress();
        break;
      case 'toolCallComplete':
        handleToolCallComplete(event);
        break;
      case 'toolResult':
        handleToolResult(event);
        break;
      case 'completed':
        flushText();
        recordUsage(event.usage);
        break;
      default:
        break;
    }
  };

  try {
    for await (const event of state.deps.runChildTurn(runContext, childSignal)) {
      childSignal.throwIfAborted();
      handleEvent(event);
    }
    flushText();
    return finalText;
  } finally {
    clearTextTimer();
  }
}
