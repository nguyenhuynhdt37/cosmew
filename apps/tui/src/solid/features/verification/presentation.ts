import {
  type StoredVerificationMode,
  type VerificationCriterion,
  type VerificationEvidence,
  type VerificationMode,
  type VerificationOracle,
  type VerificationProbe,
  type VerificationVerdict,
} from '@cosmew/contracts';

export const verificationModes = ['off', 'strict'] as const satisfies readonly VerificationMode[];
export const modeLabels = {
  off: {name: 'Off', cost: 'No extra requests'},
  light: {name: 'Light', cost: 'Legacy'},
  adaptive: {name: 'Adaptive', cost: 'Legacy'},
  strict: {name: 'Strict', cost: 'May block'},
} as const satisfies Record<StoredVerificationMode, {name: string; cost: string}>;

export const verdictLabels = {
  pass: {icon: '✔', title: 'Passed', tone: 'success'},
  fail: {icon: '✗', title: 'Failed', tone: 'error'},
  unknown: {icon: '◌', title: 'Not verified', tone: 'foregroundMuted'},
  blocked: {icon: '⚠', title: 'Blocked', tone: 'warning'},
} as const satisfies Record<VerificationVerdict['status'], {icon: string; title: string; tone: string}>;

export const stopLabels: Record<VerificationVerdict['stopReason'], string> = {
  in_progress: 'Checks are running',
  verified: 'All required checks passed',
  reported: 'Finished with evidence gaps',
  budget: 'Verification budget reached',
  repeated_failure: 'Another attempt found the same evidence gap',
  flaky: 'Required check fluctuated between pass and fail',
  round_limit: 'Correction finished with evidence gaps',
  unavailable: 'Verification tools unavailable',
  cancelled: 'Verification cancelled',
  interrupted: 'Verification interrupted',
};

const coverageNotes = {
  partial: 'Only pinned test files were tracked for shell writes.',
  truncated: 'The Git status scan exceeded its entry limit.',
  unavailable: 'Workspace writes could not be tracked.',
};

export function verdictNotes(verdict: VerificationVerdict): string[] {
  const notes: string[] = [];
  const {workspaceCoverage: coverage, risk, riskReasons, reviewer} = verdict;
  if (coverage && coverage !== 'complete') notes.push(`Coverage · ${coverageNotes[coverage]}`);
  if (risk && risk !== 'low') notes.push(`Risk · ${risk}${riskReasons?.length ? ` · ${riskReasons.join(' ')}` : ''}`);
  if (reviewer && (reviewer.note || reviewer.disagreement || reviewer.status !== 'pass')) {
    const finding = reviewer.note ?? reviewer.summary;
    notes.push(`Review · ${reviewer.disagreement ? 'Disagrees with host · ' : ''}${finding}`);
  }
  return notes;
}

const oracleLabels: Record<VerificationOracle['status'], string> = {
  pinned: 'original test file',
  modified: 'test file changed — result not trusted',
  unavailable: 'test file unavailable',
  authorized_edit: 'test edited as you asked',
};

function probeResult(probe: Exclude<VerificationProbe, {kind: 'command'}>): string {
  switch (probe.kind) {
    case 'http':
      return [
        `${probe.target.method} ${probe.target.url}`,
        probe.observation.status === undefined ? probe.observation.error : `HTTP ${probe.observation.status}`,
        assertionsResult(probe.assertions),
      ]
        .filter(Boolean)
        .join(' · ');
    case 'terminal':
      return [probe.target.command, probe.observation.error, assertionsResult(probe.assertions)]
        .filter(Boolean)
        .join(' · ');
    case 'browser':
      return [
        probe.target.url,
        `${probe.observation.action} ${probe.observation.observed ? 'observed' : 'unconfirmed'}`,
        probe.observation.urlConfirmed ? 'URL confirmed' : 'URL unconfirmed',
      ]
        .filter(Boolean)
        .join(' · ');
    case 'desktop':
    case 'mobile': {
      const {target, observation} = probe;
      const problems = [...(observation.runtimeErrors ?? []), ...(observation.crashLogs ?? [])];
      return [
        uiTargetLabel(target),
        `${observation.action} ${observation.observed ? 'observed' : 'unconfirmed'}`,
        observation.targetConfirmed ? '' : 'target unconfirmed',
        observation.error,
        problems.length
          ? `${problems[0]!.replace(/\s+/g, ' ').trim()}${problems.length > 1 ? ` (+${problems.length - 1} more)` : ''}`
          : '',
      ]
        .filter(Boolean)
        .join(' · ');
    }
  }
}

function uiTargetLabel(target: Extract<VerificationProbe, {kind: 'desktop' | 'mobile'}>['target']): string {
  const app = target.app ?? target.bundleId;
  const place = target.window ?? target.deviceId;
  return [app, place && place !== app ? place : undefined, target.os].filter(Boolean).join(' / ') || target.tool;
}

function assertionsResult(assertions: readonly {passed: boolean}[]): string {
  return assertions.length ? `${assertions.filter(item => item.passed).length}/${assertions.length} assertions` : '';
}

const probeLabels = {http: 'HTTP', terminal: 'Terminal', browser: 'Browser', desktop: 'Desktop', mobile: 'Mobile'};

function evidenceLines(item: VerificationEvidence, hostReason: string): string[] {
  const freshness = item.stale ? 'Outdated' : 'Fresh';
  const status = item.flaky ? 'flaky' : verdictLabels[item.status].title.toLowerCase();
  const {probe} = item;
  const reason = item.status !== 'pass' && item.reason !== hostReason ? item.reason : '';
  if (probe && probe.kind !== 'command')
    return [
      [`${freshness} · ${probeLabels[probe.kind]} probe ${status}`, probeResult(probe), reason]
        .filter(Boolean)
        .join(' · '),
    ];

  const command = probe?.target.command ?? item.command;
  const exitCode = probe?.observation.exitCode ?? item.exitCode;
  const tests = probe?.observation.tests;
  const label = command ? 'Command' : item.kind === 'write' ? 'File change' : 'Check';
  return [
    [
      `${freshness} · ${label} ${status}${exitCode == null ? '' : ` (exit ${exitCode})`}`,
      command ?? item.reason,
      command && reason,
    ]
      .filter(Boolean)
      .join(' · '),
    ...(tests ? [`Tests · ${tests.passed} passed · ${tests.failed} failed · ${tests.skipped} skipped`] : []),
  ];
}

export function requirementDetails(
  criterion: VerificationCriterion,
  evidenceById: ReadonlyMap<string, VerificationEvidence>,
): string[] {
  const evidence = criterion.evidenceIds.flatMap(id => {
    const item = evidenceById.get(id);
    return item ? [item] : [];
  });
  const commands = new Set([...(criterion.commands ?? []), ...(criterion.commandGroups?.flat() ?? [])]);
  if (criterion.runtime && 'command' in criterion.runtime && criterion.runtime.command)
    commands.add(criterion.runtime.command);
  for (const item of evidence) {
    if (item.command) commands.delete(item.command);
    if (item.probe?.kind === 'command' || item.probe?.kind === 'terminal') commands.delete(item.probe.target.command);
  }

  const oracles = new Map(criterion.oracles.map(oracle => [oracle.path, oracle.status]));
  for (const path of criterion.authorizedTestEdits ?? []) if (!oracles.has(path)) oracles.set(path, 'authorized_edit');
  return [
    ...Array.from(commands, command => `Check · ${command} · awaiting evidence`),
    ...evidence.flatMap(item => evidenceLines(item, criterion.reason)),
    ...(!evidence.length && !commands.size ? ['No evidence recorded.'] : []),
    ...Array.from(oracles, ([path, status]) => `${oracleLabels[status]} · ${path}`),
    `Host · ${criterion.reason}`,
  ];
}
