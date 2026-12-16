import type {ModelInfo, Provider} from '@cosmew/contracts';
import type {UiLanguage} from '@cosmew/sdk';

export const levelsFor = (model?: ModelInfo | null) => model?.reasoningEfforts ?? [];

/** Chuyển vòng mức reasoning effort mượt mà qua ['default', ...levels] theo cả hai chiều. */
export function stepEffort(levels: readonly string[], current: string | null | undefined, step: 1 | -1): string {
  const cycle = ['default', ...levels.filter(level => level !== 'default')];
  if (cycle.length <= 1) return 'default';
  const at = current ? cycle.indexOf(current) : 0;
  const index = at < 0 ? 0 : at;
  return cycle[(index + step + cycle.length) % cycle.length]!;
}

export function formatModelLimit(tokens: number): string {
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

export function modelLimitsLabel(model: ModelInfo, showUnknown = false, language: UiLanguage = 'en'): string {
  const vi = language === 'vi';
  const parts: string[] = [];
  if (model.contextLimit) parts.push(`${formatModelLimit(model.contextLimit)} ${vi ? 'ngữ cảnh' : 'ctx'}`);
  else if (showUnknown) parts.push(vi ? 'chưa rõ ngữ cảnh' : 'context unknown');
  if (model.outputLimit) parts.push(`${formatModelLimit(model.outputLimit)} ${vi ? 'đầu ra' : 'out'}`);
  const caps = (['tools', 'vision', 'reasoning'] as const).filter(cap => model.capabilities[cap] === 'supported');
  const names = {tools: 'công cụ', vision: 'hình ảnh', reasoning: 'suy luận'};
  if (caps.length) parts.push((vi ? caps.map(cap => names[cap]) : caps).join('/'));
  return parts.join(' · ');
}

export const effortNotice = (
  model?: ModelInfo | null,
  provider?: Provider | null,
  language: UiLanguage = 'en',
): string => {
  if (model?.reasoningEfforts?.length) return '';
  const config = `~/.cosmew/config.toml ([model_providers.${provider?.id ?? '<id>'}.reasoning...])`;
  return language === 'vi'
    ? `Chưa rõ mức suy luận của ${model?.id ?? 'mô hình này'}. Đang dùng mặc định của nhà cung cấp. Khai báo mức suy luận trong ${config}.`
    : `No effort levels known for ${model?.id ?? 'this model'}. Using the provider default. Declare them in ${config}.`;
};

export const hasBudgetHint = (model?: ModelInfo | null, provider?: Provider | null) =>
  (provider?.protocol === 'anthropic' ||
    provider?.protocol === 'gemini' ||
    provider?.protocol === 'vertex' ||
    provider?.protocol === 'vertex-anthropic') &&
  levelsFor(model).some(level => level !== 'none') &&
  model?.reasoningOptions?.budgetMin !== undefined &&
  !model.reasoningOptions.efforts;

export function modelPriceLabel(pricing: ModelInfo['pricing'], language: UiLanguage = 'en'): string | undefined {
  if (!pricing) return undefined;
  const {inputPerMillion, outputPerMillion, cacheReadPerMillion, cacheWritePerMillion} = pricing;
  if ([inputPerMillion, outputPerMillion, cacheReadPerMillion, cacheWritePerMillion].every(rate => !rate))
    return language === 'vi' ? 'Miễn phí' : 'Free';
  const dollars = (rate: number) => (rate > 0 && rate < 0.01 ? String(rate) : String(Number(rate.toFixed(2))));
  return `$${dollars(inputPerMillion)}/$${dollars(outputPerMillion)} ${language === 'vi' ? 'mỗi 1M' : 'per 1M'}`;
}
