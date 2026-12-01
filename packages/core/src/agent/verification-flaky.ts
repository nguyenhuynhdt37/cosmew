import type {VerificationEvidence} from '@cosmew/contracts';

export const FLAKY_REASON = 'Result fluctuated (passed and failed without code changes).';

export function boundedObservations<T>(
  observations: T[],
  keep: number,
  evidence: (observation: T) => VerificationEvidence,
  identity: (observation: T) => string,
  outcome: (observation: T) => VerificationEvidence['status'],
): T[] {
  const groups = new Map<string, {pass?: T; fail?: T}>();
  for (const observation of observations) {
    const item = evidence(observation);
    const status = outcome(observation);
    if (item.stale || (status !== 'pass' && status !== 'fail')) continue;
    const key = identity(observation);
    const group = groups.get(key) ?? {};
    group[status] = observation;
    groups.set(key, group);
  }
  const flaky = new Set([...groups].filter(([, group]) => group.pass && group.fail).map(([key]) => key));
  const selected = observations.slice(-keep);
  const witnesses = [...flaky].flatMap(key => {
    const {pass, fail} = groups.get(key)!;
    return [fail!, pass!];
  });
  const bounded = [...witnesses.slice(0, 2), ...selected].filter((item, i, all) => all.indexOf(item) === i);
  for (const observation of bounded) {
    const item = evidence(observation);
    if (!item.stale && flaky.has(identity(observation))) {
      item.flaky = true;
      item.reason = FLAKY_REASON;
    }
  }
  return bounded;
}
