const FLAG_ENV = {
  stablePrefix: 'COSMEW_OPT_STABLE_PREFIX',
  toolSchema: 'COSMEW_OPT_TOOL_SCHEMA',
  cacheAwarePrune: 'COSMEW_OPT_CACHE_PRUNE',
  providerCache: 'COSMEW_OPT_PROVIDER_CACHE',
  outputFolding: 'COSMEW_OPT_OUTPUT_FOLD',
  readElision: 'COSMEW_OPT_READ_ELISION',
  pruneRecall: 'COSMEW_OPT_PRUNE_RECALL',
  r01Efficiency: 'COSMEW_OPT_R01_EFFICIENCY',
  runtime: 'COSMEW_OPT_RUNTIME',
} as const;

export type OptimizationFlags = Record<keyof typeof FLAG_ENV, boolean>;

export const DEFAULT_OPTIMIZATION_FLAGS: Readonly<OptimizationFlags> = Object.freeze({
  stablePrefix: true,
  toolSchema: true,
  cacheAwarePrune: true,
  providerCache: true,
  outputFolding: true,
  readElision: true,
  pruneRecall: true,
  r01Efficiency: true,
  runtime: true,
});

function parseBoolean(value: string | undefined): boolean | undefined {
  switch (value?.toLowerCase()) {
    case 'on':
    case 'true':
    case '1':
      return true;
    case 'off':
    case 'false':
    case '0':
      return false;
  }
}

/** Cờ đặt tường minh ghi đè công tắc tổng. Giá trị không nhận diện sẽ kế thừa mặc định. */
export function readOptimizationFlags(env: Record<string, string | undefined> = process.env): OptimizationFlags {
  const master = parseBoolean(env.COSMEW_OPT_MODE);
  const flags = {...DEFAULT_OPTIMIZATION_FLAGS};
  for (const key of Object.keys(FLAG_ENV) as (keyof OptimizationFlags)[]) {
    flags[key] = parseBoolean(env[FLAG_ENV[key]]) ?? master ?? flags[key];
  }
  return flags;
}
