import {
  verificationFindingSchema,
  type VerificationCriterion,
  type VerificationEvidence,
  type VerificationVerdict,
} from '@cosmew/contracts';

type ReviewerFinding = NonNullable<VerificationVerdict['reviewer']>;

export function reviewPacket(
  criteria: VerificationCriterion[],
  evidence: VerificationEvidence[],
  redact: (text: string) => string,
  room: number,
  allowEmpty = false,
) {
  const sources: unknown[] = [];
  const observations: unknown[] = [];
  const ids = new Set<string>();
  const evidenceById = new Map(evidence.map(item => [item.id, item]));
  const encode = () => JSON.stringify({requirements: sources, observations});
  const fits = () => Buffer.byteLength(encode()) <= room;
  for (const c of criteria.slice(0, 6)) {
    sources.push({
      id: c.id,
      requirement: redact(c.text).slice(0, 600),
      hostStatus: c.status,
      reason: redact(c.reason).slice(0, 240),
      oracles: c.oracles.slice(0, 8).map(o => ({path: redact(o.path), status: o.status})),
    });
    if (!fits()) {
      sources.pop();
      break;
    }
  }
  if (!sources.length && (!allowEmpty || !fits())) return;
  const observed = new Set(criteria.slice(0, sources.length).flatMap(c => c.evidenceIds));
  for (const id of [...observed].reverse()) {
    if (ids.size >= 12) break;
    const item = evidenceById.get(id);
    if (!item) continue;
    observations.push({
      id,
      kind: item.probe?.kind ?? item.kind,
      status: item.status,
      stale: item.stale,
      flaky: item.flaky,
      reason: redact(item.reason).slice(0, 240),
      ...(item.probe ? {output: redact(item.probe.excerpt).slice(0, 320)} : {}),
    });
    if (fits()) ids.add(id);
    else observations.pop();
  }
  return {packet: redact(encode()), ids, audited: criteria.slice(0, sources.length)};
}

export function advisoryFinding(
  input: unknown,
  ids: Set<string>,
  criteria: VerificationCriterion[],
  evidence: VerificationEvidence[],
  redact: (text: string) => string,
): ReviewerFinding {
  const result = verificationFindingSchema.safeParse(input).data;
  if (!result)
    return {status: 'unknown', summary: 'The independent review returned no usable finding.', evidenceIds: []};
  const evidenceIds = [...new Set(result.evidenceIds.filter(id => ids.has(id)))];
  const finding = {
    ...result,
    summary: redact(result.summary)
      .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
      .slice(0, 600),
    evidenceIds,
  };
  if (finding.status !== 'pass' || criteria.every(c => c.status === 'pass')) return finding;
  const related = new Set(criteria.flatMap(c => c.evidenceIds));
  const hostReason = criteria.some(c => c.oracles.some(o => o.status === 'modified'))
    ? 'a verification file changed without authorization'
    : criteria.some(c => c.status === 'fail')
      ? 'the host observed a failed or flaky check'
      : evidence.some(e => related.has(e.id) && e.stale)
        ? 'the evidence predates a workspace change'
        : evidence.some(
              e =>
                related.has(e.id) &&
                e.probe?.kind === 'command' &&
                e.probe.observation.tests?.passed === 0 &&
                e.probe.observation.tests.failed === 0,
            )
          ? 'the runner executed no tests'
          : 'the host has insufficient matching evidence';
  return {
    ...finding,
    disagreement: true,
    note: `The reviewer reported a pass, but ${hostReason}. The host verdict takes precedence.`,
  };
}

/** The caller can finish on deadline even if an injected port does not settle. */
export async function untilAborted<T>(run: () => Promise<T>, signal: AbortSignal): Promise<T | undefined> {
  if (signal.aborted) return;
  let abort: () => void = () => {};
  const cancellation = new Promise<undefined>(resolve => {
    abort = () => resolve(undefined);
    signal.addEventListener('abort', abort, {once: true});
  });
  try {
    return await Promise.race([run(), cancellation]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}
