import {expect, test} from 'bun:test';
import type {ContextSnapshot, TurnReceipt} from '@cosmew/contracts';
import {summarizeUsage} from '../../packages/sdk/src/telemetry';
import {estimateUsageCost} from '../../packages/models/src/wire/usage-pricing';

const rates = {currency: 'USD' as const, inputPerMillion: 2, outputPerMillion: 8};
const usage = {
  inputTokens: 10_000,
  outputTokens: 2_300,
  cacheReadTokens: 6_000,
  cacheWriteTokens: 1_000,
  reasoningTokens: 1_800,
};

test('cache reads and writes are priced separately and reasoning is charged once at the output rate', () => {
  expect(estimateUsageCost(usage, {...rates, cacheReadPerMillion: 0.5, cacheWritePerMillion: 3})).toBeCloseTo(
    0.0304,
    10,
  );
});

test('an explicit zero cache rate is known, and an absent rate for a used bucket leaves cost unknown', () => {
  expect(estimateUsageCost(usage, rates)).toBeNull();
  expect(estimateUsageCost(usage, {...rates, cacheReadPerMillion: 0})).toBeNull();
  expect(estimateUsageCost(usage, {...rates, cacheReadPerMillion: 0, cacheWritePerMillion: 0})).toBeCloseTo(0.0244, 10);
  expect(estimateUsageCost({...usage, cacheReadTokens: 0, cacheWriteTokens: 0}, rates)).toBeCloseTo(0.0384, 10);
  expect(estimateUsageCost({...usage, cacheReadTokens: 10_001}, {...rates, cacheReadPerMillion: 1})).toBeNull();
  expect(estimateUsageCost(usage, null)).toBeNull();
});

test('session token subtotal includes every request while context follows the active checkpoint', () => {
  const first: TurnReceipt = {
    requestId: crypto.randomUUID(),
    accountId: crypto.randomUUID(),
    modelId: 'fixture',
    startedAt: '2026-11-30T00:00:00.000Z',
    finishedAt: '2026-11-30T00:00:01.000Z',
    outcome: 'completed',
    context: null,
    usage: {...usage, costUSD: 0.03},
    responseContext: {usedTokens: 12_300, modelLimitTokens: 150_000},
  };
  const checkpoint: ContextSnapshot = {
    version: 1,
    strategy: 'model',
    createdAt: '2026-11-30T00:00:02.000Z',
    sourceHash: 'fixture-hash',
    throughRevision: 2,
    summary: 'Checkpoint',
    retainedUserRequests: [],
  };
  expect(summarizeUsage([first], 0)).toMatchObject({totalTokens: 12_300, responseContext: first.responseContext});
  expect(summarizeUsage([first], 0, undefined, checkpoint)).toMatchObject({totalTokens: 12_300, responseContext: null});
  expect(summarizeUsage([first, {...first, responseContext: null}], 0).responseContext).toBeNull();
  const second: TurnReceipt = {
    ...first,
    requestId: crypto.randomUUID(),
    modelId: 'different-model',
    usage: {inputTokens: 19_000, outputTokens: 1_000, costUSD: null},
    responseContext: {
      usedTokens: 20_000,
      modelLimitTokens: null,
      checkpoint: {createdAt: checkpoint.createdAt, sourceHash: checkpoint.sourceHash},
    },
  };
  expect(summarizeUsage([first, second], 0, undefined, checkpoint)).toMatchObject({
    totalTokens: 32_300,
    responseContext: {usedTokens: 20_000, modelLimitTokens: null},
    unknownCostSources: 1,
  });
});
