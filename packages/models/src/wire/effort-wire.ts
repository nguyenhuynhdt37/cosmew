import type {AnthropicLanguageModelOptions} from '@ai-sdk/anthropic';
import {anthropicModelCatalog, getAnthropicLanguageModelEntry} from '@ai-sdk/anthropic/internal';
import type {GoogleLanguageModelOptions} from '@ai-sdk/google';
import {getGoogleLanguageModelEntry} from '@ai-sdk/google/internal';
import {CosmewError, budgetEfforts, type ModelInfo, type Provider} from '@cosmew/contracts';

type BudgetEffort = (typeof budgetEfforts)[number];
type ThinkingProtocol = 'anthropic' | 'gemini';
type UnsupportedReason = NonNullable<ConstructorParameters<typeof CosmewError>[4]>;
type AnthropicLevelEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
type GoogleLevelEffort = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';

type AnthropicModelEntry = ReturnType<typeof getAnthropicLanguageModelEntry>;
type GoogleModelEntry = ReturnType<typeof getGoogleLanguageModelEntry>;
type ModelReasoningDeclaration = NonNullable<NonNullable<Provider['reasoning']>['models']>[string];

export function thinkingProtocolFor(protocol: Provider['protocol']): ThinkingProtocol | undefined {
  if (protocol === 'anthropic' || protocol === 'vertex-anthropic') return 'anthropic';
  if (protocol === 'gemini' || protocol === 'vertex') return 'gemini';
  return undefined;
}

const budgetFractions: Record<BudgetEffort, number> = {
  minimal: 0.05,
  low: 0.2,
  medium: 0.35,
  high: 0.5,
  xhigh: 0.75,
  max: 0.9,
};

const LEGACY_GEMINI_RE = /(?:^|[/\.])gemini-(?:1\.\d|2\.0)(?:-|$)/i;
const ORIGINAL_GEMINI_3_PRO_RE = /(?:^|[/\.])gemini-3-pro(?:-|$)/i;
const GEMINI_4_OR_NEWER_RE = /(?:^|[/\.])gemini-(?:4|[5-9]|\d{2,})(?:[.-]|$)/i;

function isBudgetEffort(effort: string): effort is BudgetEffort {
  return budgetEfforts.some(level => level === effort);
}

function isAnthropicLevelEffort(effort: string, supportsXhigh: boolean | undefined): effort is AnthropicLevelEffort {
  return (
    effort === 'low' ||
    effort === 'medium' ||
    effort === 'high' ||
    effort === 'max' ||
    (effort === 'xhigh' && Boolean(supportsXhigh))
  );
}

function isGoogleLevelEffort(effort: string): effort is GoogleLevelEffort {
  return effort === 'minimal' || effort === 'low' || effort === 'medium' || effort === 'high' || effort === 'xhigh';
}

type WireOptions =
  | {anthropic: Pick<AnthropicLanguageModelOptions, 'thinking' | 'effort'>}
  | {google: Pick<GoogleLanguageModelOptions, 'thinkingConfig'>};

type Wire = {providerOptions: WireOptions; maxOutputTokens?: number; thinkingBudget?: number};

interface ThinkingWireContext {
  provider: Provider;
  info: ModelInfo;
  effort: string;
  requestedCap?: number;
  budgetMode: 'configured' | 'minimum';
  evidence: ModelInfo['reasoningOptions'];
  advertised: boolean;
  modelDeclaration: ModelReasoningDeclaration | undefined;
  declaredLevels: readonly string[] | undefined;
  canRequestNone: boolean;
  anthropic: AnthropicModelEntry | undefined;
  google: GoogleModelEntry | undefined;
  claude: NonNullable<AnthropicModelEntry>['capabilities']['language']['reasoning'] | undefined;
  gemini: NonNullable<GoogleModelEntry>['capabilities']['language']['reasoning'] | undefined;
  geminiUsesLevel: boolean;
  fail: (reason: UnsupportedReason) => CosmewError;
}

function resolveDisableThinking(ctx: ThinkingWireContext): Wire {
  if (ctx.claude && !ctx.claude.canDisable) throw ctx.fail('disable');
  if (ctx.gemini && (ctx.geminiUsesLevel || ctx.gemini.minBudget !== 0)) throw ctx.fail('disable');
  if (!ctx.canRequestNone) throw ctx.fail('mapping');
  return {
    providerOptions: ctx.claude
      ? {anthropic: {thinking: {type: 'disabled'}}}
      : {google: {thinkingConfig: {thinkingBudget: 0, includeThoughts: false}}},
  };
}

function resolveAnthropicLevelThinking(ctx: ThinkingWireContext): Wire {
  const {info, effort, evidence, claude, fail} = ctx;
  // Các họ model có tài liệu trong SDK cũng có thể xuất hiện kèm hậu tố ngày phát hành trong danh mục.
  const family = Object.keys(anthropicModelCatalog)
    .filter(id => info.id === id || info.id.startsWith(id + '-'))
    .sort((a, b) => b.length - a.length)[0];
  const native = family ? anthropicModelCatalog[family]?.providerOptions.language.effort : undefined;
  if (
    native === false ||
    (native !== true && !evidence?.efforts) ||
    !isAnthropicLevelEffort(effort, claude?.supportsXhighEffort)
  ) {
    throw fail('mapping');
  }
  return {
    providerOptions: {
      anthropic: {
        effort,
        ...(claude?.adaptive ? {thinking: {type: 'adaptive', display: 'summarized'}} : {}),
      },
    },
  };
}

function resolveLevelThinking(ctx: ThinkingWireContext): Wire {
  const {info, effort, advertised, anthropic, claude, gemini, geminiUsesLevel, fail} = ctx;
  if (!advertised) throw fail('mapping');
  if (anthropic && claude) return resolveAnthropicLevelThinking(ctx);

  // Tài liệu đi kèm giới hạn Gemini 3 Pro gốc ở mức low/high. Danh mục mức tổng quát
  // của SDK cũng liệt kê medium cho họ đó, còn các model Gemini 4+ mới hơn
  // (vd gemini-4-neon) có thể quảng bá xhigh trước bảng tĩnh của SDK.
  const originalPro = ORIGINAL_GEMINI_3_PRO_RE.test(info.id);
  const gemini4OrNewer = GEMINI_4_OR_NEWER_RE.test(info.id);
  const validGoogleLevel = isGoogleLevelEffort(effort);
  const geminiSupportsEffort =
    Boolean(gemini?.efforts?.some(level => level === effort)) || (gemini4OrNewer && validGoogleLevel);
  if (
    !geminiUsesLevel ||
    !geminiSupportsEffort ||
    (originalPro && effort !== 'low' && effort !== 'high') ||
    !validGoogleLevel
  ) {
    throw fail('mapping');
  }
  return {providerOptions: {google: {thinkingConfig: {thinkingLevel: effort, includeThoughts: true}}}};
}

function resolveBudgetThinking(ctx: ThinkingWireContext, budgetMin: number): Wire {
  const {
    provider,
    info,
    effort,
    requestedCap,
    budgetMode,
    modelDeclaration,
    declaredLevels,
    anthropic,
    claude,
    gemini,
    geminiUsesLevel,
    fail,
  } = ctx;
  if (
    !isBudgetEffort(effort) ||
    (declaredLevels && !declaredLevels.includes(effort)) ||
    (claude && !claude.budget) ||
    geminiUsesLevel
  ) {
    throw fail('mapping');
  }

  const sdkAnthropicCap = anthropic?.requestConfig.language;
  const modelCap = Math.min(
    info.outputLimit ?? Infinity,
    sdkAnthropicCap?.knownModel ? sdkAnthropicCap.maxOutputTokens : Infinity,
  );
  const maxOutputTokens = Math.min(modelCap, requestedCap ?? Infinity);
  const minimum = Math.max(budgetMin, claude ? 1024 : 1, gemini?.minBudget ?? 0);
  const maximum = Math.min(maxOutputTokens - 1, gemini?.maxBudget ?? Infinity);
  if (!Number.isFinite(maxOutputTokens) || maximum < minimum) throw fail('budget');

  const configuredBudget = modelDeclaration?.budgets?.[effort] ?? provider.reasoning?.budgets?.[effort];
  const defaultBudget = Math.floor((Number.isFinite(modelCap) ? modelCap : maxOutputTokens) * budgetFractions[effort]);
  const budget =
    budgetMode === 'minimum' ? minimum : Math.max(minimum, Math.min(configuredBudget ?? defaultBudget, maximum));
  return claude
    ? {
        providerOptions: {anthropic: {thinking: {type: 'enabled', budgetTokens: budget}}},
        maxOutputTokens,
        thinkingBudget: budget,
      }
    : {providerOptions: {google: {thinkingConfig: {thinkingBudget: budget, includeThoughts: true}}}, maxOutputTokens};
}

/** Phân giải điều khiển provider một lần cho cả các mức chọn được trong danh mục lẫn yêu cầu thực tế. */
export function resolveThinkingWire(
  provider: Provider,
  protocol: ThinkingProtocol,
  info: ModelInfo | undefined,
  effort: string,
  requestedCap?: number,
  budgetMode: 'configured' | 'minimum' = 'configured',
): Wire {
  const fail = (reason: UnsupportedReason) => new CosmewError('UNSUPPORTED', false, null, protocol, reason);
  if (!info || info.capabilities.reasoning === 'unknown') throw fail('unknown');
  if (info.capabilities.reasoning === 'unsupported') throw fail('unsupported');

  const evidence = info.reasoningOptions;
  const levels = info.reasoningEfforts ?? evidence?.efforts;
  const budgetMin = evidence?.efforts ? undefined : evidence?.budgetMin;
  const advertised = levels?.includes(effort) ?? false;
  const modelDeclaration = provider.reasoning?.models?.[info.id];
  const declaredLevels = modelDeclaration?.efforts ?? provider.reasoning?.efforts;
  const canRequestNone = advertised || Boolean(evidence?.toggle) || (budgetMin !== undefined && !declaredLevels);

  const anthropic = protocol === 'anthropic' ? getAnthropicLanguageModelEntry(info.id) : undefined;
  const google = protocol === 'gemini' ? getGoogleLanguageModelEntry(info.id) : undefined;
  // Định dạng fallback của SDK là "budget" ngay cả với các ID Gemini cũ không có thinking.
  if (google && LEGACY_GEMINI_RE.test(info.id)) throw fail('mapping');

  const ctx: ThinkingWireContext = {
    provider,
    info,
    effort,
    requestedCap,
    budgetMode,
    evidence,
    advertised,
    modelDeclaration,
    declaredLevels,
    canRequestNone,
    anthropic,
    google,
    claude: anthropic?.capabilities.language.reasoning,
    gemini: google?.capabilities.language.reasoning,
    geminiUsesLevel: google?.requestConfig.language.thinkingFormat === 'level',
    fail,
  };

  if (effort === 'none') return resolveDisableThinking(ctx);
  if (budgetMin === undefined) return resolveLevelThinking(ctx);
  return resolveBudgetThinking(ctx, budgetMin);
}

export function selectableReasoningEfforts(provider: Provider, info: ModelInfo): ModelInfo {
  const protocol = thinkingProtocolFor(provider.protocol);
  if (!protocol) return info;
  const candidates = info.reasoningEfforts?.length
    ? info.reasoningEfforts
    : info.reasoningOptions?.budgetMin !== undefined && !info.reasoningOptions.efforts
      ? ['none', ...budgetEfforts]
      : info.reasoningOptions?.toggle
        ? ['none']
        : [];
  const reasoningEfforts = candidates.filter(effort => {
    try {
      resolveThinkingWire(provider, protocol, info, effort);
      return true;
    } catch (error) {
      if (error instanceof CosmewError && error.code === 'UNSUPPORTED') return false;
      throw error;
    }
  });
  const resolved = {...info};
  if (reasoningEfforts.length) resolved.reasoningEfforts = reasoningEfforts;
  else delete resolved.reasoningEfforts;
  if (resolved.defaultReasoningEffort && !reasoningEfforts.includes(resolved.defaultReasoningEffort))
    delete resolved.defaultReasoningEffort;
  return resolved;
}
