import {CosmewError, type Message, type ModelRequest, type ToolDescriptor} from '@cosmew/contracts';
import {auditTokenOptimization} from '../../context/builder';
import {
  assertRequirementsFit,
  missingLedgerItems,
  type Ledger,
  type LedgerFrame,
} from '../../context/continuation-ledger';
import type {CacheProjection} from '../cache-telemetry';
import {budgetExhaustedNotice} from '../guidance';
import {offeredTools, requestTools, toolGuidance} from '../request-context';
import {SAFETY_LIMITS, estimateTokens, type PreparedRequest, type TurnToolHeader} from '../turn-types';
import type {TokenBudgetAccountant} from './token-accounting';
import type {TurnContextLoader} from './turn-context-loader';
import type {ProjectedHistoryState, TurnProjectorContext} from './types';

export interface ToolOfferState {
  cachedHeader: TurnToolHeader | undefined;
  forked: TurnContextLoader['forked'];
  guidanceNames: string[];
  schemaDescriptors: ToolDescriptor[];
  liveNames: Set<string>;
}

export interface FinalHeaderState {
  available: ToolDescriptor[];
  cacheTools: boolean;
  requestToolList: ModelRequest['tools'];
  instructions: string;
  additionalInstructions: string | undefined;
}

const NO_TOOLS_FALLBACK_GUIDANCE =
  'No project tools are available in this request. You can answer questions, but cannot inspect files, run commands, install MCP servers, or start background work. State this limitation for action requests; do not claim work is running or promise to continue after this response ends.';

/** Chỉ dẫn host đi kèm các tool; khi tool bị rút giữa turn thì model sẽ được thông báo lý do. */
export function hostInstructions(ctx: TurnProjectorContext, compactGuidance: boolean, offeredNames: string[]): string {
  const {budget, getStop, steps} = ctx;
  const stop = getStop();
  if (offeredNames.length) {
    return toolGuidance(offeredNames, budget, compactGuidance, ctx.host.selection.modelId);
  }
  if (stop || steps.length) return budgetExhaustedNotice(stop);
  return NO_TOOLS_FALLBACK_GUIDANCE;
}

export function resolveToolOffers(
  ctx: TurnProjectorContext,
  contextLoader: TurnContextLoader,
  toolHeader: TurnToolHeader | undefined,
  withdrawTools: boolean,
): ToolOfferState {
  const {host, tools, flags} = ctx;
  const cachedHeader = withdrawTools && flags.providerCache ? toolHeader : undefined;
  const collectOffers = !withdrawTools || (flags.providerCache && !cachedHeader);
  const forked = collectOffers ? contextLoader.forked : undefined;
  const offered = !collectOffers
    ? []
    : forked
      ? structuredClone([...forked.tools])
      : offeredTools(host.requestToolDescriptors(), host.options.analysisOnly?.());
  const guidanceNames = offered.map(d => d.name);
  const schemaDescriptors = flags.toolSchema && !withdrawTools ? tools.orderToolSchemas(offered) : offered;
  const liveNames = new Set(offered.map(tool => tool.name));
  return {cachedHeader, forked, guidanceNames, schemaDescriptors, liveNames};
}

export function resolveFinalHeader(params: {
  ctx: TurnProjectorContext;
  compactGuidance: boolean;
  toolHeader: TurnToolHeader | undefined;
  toolsWithdrawn: boolean;
  offerState: ToolOfferState;
  offeredSchemas: ModelRequest['tools'];
  extra: string | undefined;
  baseInstructions: () => string;
}): FinalHeaderState {
  const {ctx, compactGuidance, toolHeader, toolsWithdrawn, offerState, offeredSchemas, extra, baseInstructions} =
    params;
  const available = toolsWithdrawn
    ? []
    : offerState.schemaDescriptors.filter(tool => offerState.liveNames.has(tool.name));
  const retainedHeader = toolsWithdrawn && ctx.flags.providerCache ? toolHeader : undefined;
  const retainedSchemas = retainedHeader?.tools ?? offeredSchemas;
  const cacheTools = toolsWithdrawn && ctx.flags.providerCache && retainedSchemas.length > 0;
  const requestToolList = cacheTools ? retainedSchemas : toolsWithdrawn ? [] : offeredSchemas;
  const instructions = cacheTools
    ? (retainedHeader?.instructions ?? baseInstructions())
    : ctx.getStop()
      ? hostInstructions(ctx, compactGuidance, [])
      : baseInstructions();
  const additionalInstructions = retainedHeader ? retainedHeader.additionalInstructions : extra;
  return {available, cacheTools, requestToolList, instructions, additionalInstructions};
}

export function resolveOfferedSchemas(offerState: ToolOfferState): ModelRequest['tools'] {
  return offerState.cachedHeader?.tools ?? requestTools(offerState.schemaDescriptors);
}

export function assemblePreparedRequest(params: {
  ctx: TurnProjectorContext;
  accountant: TokenBudgetAccountant;
  contextLoader: TurnContextLoader;
  cacheKey: string;
  source: Message[];
  history: Message[];
  projected: ProjectedHistoryState;
  finalHeader: FinalHeaderState;
  estimate: number;
  headerTokens: number;
  runtimeNotices: Set<number>;
  prunedHistory: Set<number>;
  archiveOutputIds: Set<string>;
  pruning: CacheProjection['pruning'] | undefined;
  hasEconomics: boolean;
  integrity: PreparedRequest['integrity'];
  lessonNotice: PreparedRequest['lessonNotice'];
}): PreparedRequest {
  const {ctx, accountant, contextLoader, finalHeader, history, source, estimate, headerTokens} = params;
  const readVisibility = ctx.flags.readElision ? ctx.host.readVisibility : undefined;
  return {
    cacheKey: params.cacheKey,
    history,
    archiveOutputIds: [...params.archiveOutputIds],
    ...(readVisibility
      ? {presentedReads: params.projected.readProjection?.presented, readInvocation: readVisibility.request(history)}
      : {}),
    available: finalHeader.available,
    tools: finalHeader.requestToolList,
    ...(finalHeader.cacheTools ? {toolChoice: 'none'} : {}),
    offerTools: finalHeader.available.length > 0,
    instructions: finalHeader.instructions,
    additionalInstructions: finalHeader.additionalInstructions,
    context: {
      estimateTokens: estimate,
      limitTokens: accountant.usableWindow,
      outputReserve: accountant.maxOutputTokenLimit ?? 0,
      messages: history.length,
    },
    tokenOptimization: auditTokenOptimization(source, history),
    cacheProjection: {
      runtimeNotices: params.runtimeNotices,
      prunedHistory: params.prunedHistory,
      ...(params.pruning && (params.hasEconomics || params.pruning.trigger !== 'legacy')
        ? {pruning: params.pruning}
        : {}),
      ...(accountant.replayProfile && history.some(message => message.providerReplay || message.reasoning)
        ? {replayTokens: Math.max(0, estimate - (estimateTokens(history) + headerTokens))}
        : {}),
    },
    integrity: params.integrity,
    lessonNotice: params.lessonNotice,
    projectMessageCount: contextLoader.projectMessages.length,
    usesReasoningEffort: contextLoader.forked?.usesReasoningEffort ?? !!ctx.request.reasoningEffort,
  };
}

export function assertLedgerRequirementsFit(params: {
  ctx: TurnProjectorContext;
  ledger: Ledger | undefined;
  raw: readonly Message[];
  frame: LedgerFrame | undefined;
  recordedFrames: readonly LedgerFrame[];
  usableWindow: number;
}): void {
  const {ctx, ledger, raw, frame, recordedFrames, usableWindow} = params;
  if (!ledger) return;
  try {
    assertRequirementsFit(ledger, usableWindow);
  } catch (error) {
    const {counts} = missingLedgerItems(raw, ledger, [...(frame ? [frame] : []), ...recordedFrames], usableWindow);
    ctx.record({type: 'context.integrity', counts});
    ctx.setStop('context_window');
    throw error;
  }
}

export function enforceContextBudgetAndReserve(
  ctx: TurnProjectorContext,
  usableWindow: number,
  used: number,
  compactThreshold: number,
  round: number,
): void {
  // Bản thân bước chuẩn bị cũng có thể tiêu tốn ngân sách công việc cho bản tóm tắt thành công hay thất bại.
  if (!ctx.getStop()) {
    const exhausted = ctx.workExhausted();
    if (exhausted) ctx.setStop(exhausted);
  }
  if (used >= usableWindow) {
    ctx.setStop('context_window');
    throw new CosmewError('CONTEXT_LIMIT');
  }
  const reserveThreshold = Math.max(
    usableWindow * SAFETY_LIMITS.contextReserve,
    Math.min(usableWindow, compactThreshold + Math.floor(usableWindow * 0.05)),
  );
  if (!ctx.getStop() && used >= reserveThreshold && round > 0) ctx.setStop('context_window');
}
