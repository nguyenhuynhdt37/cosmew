import type {ModelInfo, Provider} from '@cosmew/contracts';
export const levelsFor = (model?: ModelInfo | null) => model?.reasoningEfforts ?? [];
function formatModelLimit(tokens: number): string {
  if (tokens >= 1_000_000) {
    if (tokens === 1_048_576 || tokens === 1_000_000) return '1M';
    if (tokens === 2_097_152 || tokens === 2_000_000) return '2M';
    const millions = tokens / 1_000_000;
    return `${Number.isInteger(millions) ? String(millions) : millions.toFixed(1).replace(/\.0$/, '')}M`;
  }
  if (tokens >= 1_000) {
    if (tokens >= 4096 && tokens % 1024 === 0 && tokens % 1000 !== 0) return `${tokens / 1024}k`;
    if (tokens % 1000 === 0) return `${tokens / 1000}k`;
    return `${Math.round(tokens / 1000)}k`;
  }
  return String(tokens);
}
export function modelLimitsLabel(model: ModelInfo, showUnknown = false): string {
  const parts: string[] = [];
  if (model.contextLimit) parts.push(`${formatModelLimit(model.contextLimit)} ctx`);
  else if (showUnknown) parts.push('context unknown');
  if (model.outputLimit) parts.push(`${formatModelLimit(model.outputLimit)} out`);
  const caps = (['tools', 'vision', 'reasoning'] as const).filter(cap => model.capabilities[cap] === 'supported');
  if (caps.length) parts.push(caps.join('/'));
  return parts.join(' · ');
}
export const effortNotice = (model?: ModelInfo | null, provider?: Provider | null): string => {
  return model?.reasoningEfforts?.length
    ? ''
    : `No effort levels known for ${model?.id ?? 'this model'}. Using the provider default. Declare them in ~/.cosmew/config.toml ([model_providers.${provider?.id ?? '<id>'}.reasoning...]).`;
};

export const hasBudgetHint = (model?: ModelInfo | null, provider?: Provider | null) =>
  (provider?.protocol === 'anthropic' ||
    provider?.protocol === 'gemini' ||
    provider?.protocol === 'vertex' ||
    provider?.protocol === 'vertex-anthropic') &&
  levelsFor(model).some(level => level !== 'none') &&
  model?.reasoningOptions?.budgetMin !== undefined &&
  !model.reasoningOptions.efforts;
