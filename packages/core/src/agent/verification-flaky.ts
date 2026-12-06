import type {VerificationEvidence} from '@cosmew/contracts';

export const FLAKY_REASON = 'Result fluctuated (passed and failed without code changes).';

interface ObservationEntry<T> {
  observation: T;
  status: 'pass' | 'fail';
  epoch: string | number;
}

function classifyFlaky<T>(
  entries: ObservationEntry<T>[],
  hasEpochs: boolean,
): {flaky: false} | {flaky: true; witnesses: [T, T]} {
  // Any pass -> fail (including fail -> pass -> fail) is regression / repeated oscillation regardless of epoch.
  let firstPass: T | undefined;
  let lastFailIndex = -1;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    if (entry.status === 'pass') {
      firstPass ??= entry.observation;
    } else {
      lastFailIndex = i;
      if (firstPass !== undefined) {
        return {flaky: true, witnesses: [entry.observation, firstPass]};
      }
    }
  }
  if (lastFailIndex < 0) return {flaky: false};
  const firstPassAfterFail = entries.slice(lastFailIndex + 1).find(entry => entry.status === 'pass');
  if (!firstPassAfterFail) return {flaky: false};
  const lastFail = entries[lastFailIndex]!;
  // A fail -> pass transition without an intervening environment change (same epoch) is flaky;
  // an intervening shell setup command advances the epoch so a clean rerun is accepted as pass.
  if (!hasEpochs || lastFail.epoch === firstPassAfterFail.epoch) {
    return {flaky: true, witnesses: [lastFail.observation, firstPassAfterFail.observation]};
  }
  return {flaky: false};
}

export function boundedObservations<T>(
  observations: T[],
  keep: number,
  evidence: (observation: T) => VerificationEvidence,
  identity: (observation: T) => string,
  outcome: (observation: T) => VerificationEvidence['status'],
  epoch?: (observation: T) => string | number,
): T[] {
  const groups = new Map<string, ObservationEntry<T>[]>();
  for (const observation of observations) {
    const item = evidence(observation);
    const status = outcome(observation);
    if (item.stale || (status !== 'pass' && status !== 'fail')) continue;
    const key = identity(observation);
    const list = groups.get(key) ?? [];
    list.push({observation, status, epoch: epoch ? epoch(observation) : 0});
    groups.set(key, list);
  }
  const flakyWitnesses = new Map<string, [T, T]>();
  for (const [key, list] of groups) {
    const classified = classifyFlaky(list, epoch !== undefined);
    if (classified.flaky) flakyWitnesses.set(key, classified.witnesses);
  }
  const selected = observations.slice(-keep);
  const witnesses = [...flakyWitnesses.values()].flat();
  const bounded = [...witnesses.slice(0, 2), ...selected].filter((item, i, all) => all.indexOf(item) === i);
  for (const observation of bounded) {
    const item = evidence(observation);
    if (!item.stale && flakyWitnesses.has(identity(observation))) {
      item.flaky = true;
      item.reason = FLAKY_REASON;
    }
  }
  return bounded;
}
