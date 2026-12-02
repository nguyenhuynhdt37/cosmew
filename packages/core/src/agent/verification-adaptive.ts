import {
  VERIFICATION_PROBE_LABELS,
  type Lesson,
  type VerificationCriterion,
  type VerificationEvidence,
  type VerificationProbePriority,
  type VerificationRisk,
} from '@cosmew/contracts';
import {authorizationDenial} from './runtime-verification';

const COST_ORDER: VerificationProbePriority[] = [
  'ledger',
  'diagnostics',
  'command',
  'http',
  'terminal',
  'browser',
  'desktop',
  'mobile',
  'reviewer',
];
export const UNRESOLVED_PROSE = 'The explicit checks passed. The remaining wording has no mechanical check.';
const RISK_ORDER: VerificationRisk[] = ['low', 'medium', 'high'];
const SOURCE_SENSITIVITY =
  /(?:^|[\/_.-])(?:security|policy|policies|permission(?:s)?|auth|authentication|authorization|persistence|contracts?|migration(?:s)?|exports?)(?:[\/_.-]|$)|(?:^|\/)(?:index\.(?:[cm]?[jt]sx?)|package\.json)$/i;

type Signals = {
  paths: readonly string[];
  lessons: (paths: readonly string[], commands: readonly string[]) => readonly Lesson['kind'][];
};

function concrete(c: VerificationCriterion): boolean {
  const runtime = c.runtime;
  if (c.commands?.length || c.writePath) return true;
  if (runtime?.kind === 'terminal') return !!runtime.command && !!runtime.assertions.length;
  if (runtime?.kind === 'http') return !!(runtime.url || runtime.path) && !!runtime.assertions.length;
  if (runtime?.kind === 'browser') return !!runtime.url && !!runtime.text;
  if (runtime?.kind === 'desktop') return !!(runtime.app || runtime.window) && !!runtime.text;
  if (runtime?.kind === 'mobile') return !!(runtime.app || runtime.device) && !!runtime.text;
  return runtime?.kind === 'command' && !!runtime.command && !!runtime.text;
}

const runtimeReasons = {
  command: 'The requested command output needs a runtime check.',
  http: 'The requested HTTP response depends on a running service.',
  terminal: 'The requested terminal behavior depends on input and screen output.',
  browser: 'The requested browser behavior depends on a live page.',
  desktop: 'The requested desktop behavior depends on an app or window observation.',
  mobile: 'The requested mobile behavior depends on an app or device observation.',
} as const;

function level(score: number): VerificationRisk {
  return score >= 3 ? 'high' : score >= 2 ? 'medium' : 'low';
}

function priorities(probes: Iterable<VerificationProbePriority>): VerificationProbePriority[] {
  const selected = new Set(probes);
  return COST_ORDER.filter(probe => selected.has(probe));
}

export function adaptiveAssessment(
  criteria: VerificationCriterion[],
  evidence: Map<string, VerificationEvidence>,
  signals: Signals,
  reviewerAvailable: boolean,
) {
  const breadth = new Set(signals.paths).size;
  const breadthScore = breadth >= 8 ? 3 : breadth >= 4 ? 2 : 0;
  const breadthReason = `${breadth} tracked files changed in this turn.`;
  const sensitiveWrites = signals.paths.some(path => SOURCE_SENSITIVITY.test(path));
  const touchedLessons = signals.lessons(signals.paths, []);
  const turnReasons = [
    ...(sensitiveWrites ? ['This turn changed a security-sensitive file or public interface.'] : []),
    ...(breadthScore ? [breadthReason] : []),
    ...(touchedLessons.length ? ['A past lesson matches files changed in this turn.'] : []),
  ];
  let risk = level(Math.max(sensitiveWrites || touchedLessons.length ? 3 : 0, breadthScore));
  const ranked = criteria.map(c => {
    if (!c.binding) return c;
    const mechanical = concrete(c);
    const paths = [...(c.writePaths ?? (c.writePath ? [c.writePath] : [])), ...c.oracles.map(o => o.path)];
    const lessons = signals.lessons(
      [...new Set([...paths, ...(mechanical && !c.writePath ? signals.paths : [])])],
      [...(c.commands ?? []), ...(c.runtime && 'command' in c.runtime && c.runtime.command ? [c.runtime.command] : [])],
    );
    const relevantSensitive = paths.some(path => SOURCE_SENSITIVITY.test(path)) || (mechanical && sensitiveWrites);
    const modifiedOracle = c.oracles.some(oracle => oracle.status === 'modified');
    const observed = c.evidenceIds.flatMap(id => evidence.get(id) ?? []);
    const authorizationBlock = observed.some(item => authorizationDenial(item.probe));
    const outdated = observed.some(item => item.kind === 'check' && item.stale);
    const incomplete = observed.some(
      item =>
        item.probe?.kind === 'command' &&
        item.probe.observation.tests?.passed === 0 &&
        item.probe.observation.tests.failed === 0,
    );
    let score = (c.commands?.length ? 1 : 0) + (c.runtime ? (c.runtime.kind === 'command' ? 2 : 3) : 0);
    const reasons: string[] = c.runtime ? [runtimeReasons[c.runtime.kind]] : [];
    if (mechanical && relevantSensitive) {
      score += 3;
      reasons.push('The check concerns a security-sensitive file or public interface.');
    }
    if (mechanical && breadthScore) {
      score += breadthScore;
      reasons.push(breadthReason);
    }
    if (lessons.length) {
      score += 3;
      reasons.push('An active lesson from past work matches this requirement.');
    }
    if (modifiedOracle) {
      score += 3;
      reasons.push('A test, fixture or runner changed without an explicit request.');
    }
    if (c.flaky) {
      score += 3;
      reasons.push('The check gave conflicting results without a tracked write.');
    }
    if (c.status === 'pass') reasons.push('Existing evidence satisfies this requirement.');
    else if (outdated || incomplete) {
      score++;
      reasons.push(outdated ? 'The previous check predates a write.' : 'The runner did not execute any tests.');
    }
    const criterionRisk = level(score);
    if (RISK_ORDER.indexOf(criterionRisk) > RISK_ORDER.indexOf(risk)) risk = criterionRisk;
    const requiresFreshEvidence = mechanical && criterionRisk !== 'low' && c.reason !== UNRESOLVED_PROSE;
    const probes = new Set<VerificationProbePriority>(['ledger']);
    if (c.status !== 'pass' && !authorizationBlock) {
      if (c.writePath || lessons.includes('freshReadBeforeEdit')) probes.add('diagnostics');
      if (c.commands?.length || lessons.includes('requireSuccessfulCheckBeforeDone')) probes.add('command');
      if (c.runtime) probes.add(c.runtime.kind);
      if (
        reviewerAvailable &&
        (modifiedOracle || (requiresFreshEvidence && criterionRisk === 'high' && c.status !== 'blocked'))
      )
        probes.add('reviewer');
    }
    return {
      ...c,
      risk: criterionRisk,
      riskReasons: reasons.length ? reasons : ['No higher-risk check was identified for this requirement.'],
      probePriority: priorities(probes),
      requiresFreshEvidence,
    };
  });
  const reasons = [...turnReasons, ...ranked.flatMap(c => (c.risk === risk ? (c.riskReasons ?? []) : []))];
  return {
    criteria: ranked,
    risk,
    riskReasons: [...new Set(reasons.length ? reasons : ['No higher-risk check was identified.'])].slice(0, 6),
    probePriority: priorities(['ledger', ...ranked.flatMap(c => c.probePriority ?? [])]),
  };
}

export function adaptiveInstruction(
  verdict: Pick<ReturnType<typeof adaptiveAssessment>, 'risk' | 'probePriority'>,
): string {
  return (
    `Adaptive risk is ${verdict.risk}. Check order: ` +
    verdict.probePriority.map(probe => VERIFICATION_PROBE_LABELS[probe]).join(' → ') +
    '.'
  );
}
