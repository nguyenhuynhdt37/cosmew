/** @jsxImportSource @opentui/solid */
import {
  MODEL_PROPOSED_CHECK_LABEL,
  VERIFICATION_MODE_DESCRIPTIONS,
  VERIFICATION_PROBE_LABELS,
  authorizedTestPassLabel,
  type VerificationVerdict,
} from '@cosmew/contracts';
import {createMemo, Show} from 'solid-js';
import {useClientState} from '../../contexts/client';
import {Box, ListPicker, Panel, TextLine} from '../../ui';
import {useDialogSize, type DialogProps} from '../picker';
import type {PickerItem} from '../../../core/ui/list-picker-types';
import {
  verificationOptionsLine,
  verificationProgressLine,
  verificationQaActivityLine,
  verificationQaFindingLocation,
  verificationStatusLine,
} from '../../../core/features/verification/logic';

/** Rows that belong to a criterion carry its id so Enter can re-check just that criterion. */
type VerificationRow = PickerItem & {criterionId?: string};

export interface VerificationDialogProps extends DialogProps {
  onRecheck?: (criterionId: string) => void;
}

const statusLabels: Record<VerificationVerdict['status'], string> = {
  pass: 'Passed',
  fail: 'Failed',
  unknown: 'Insufficient evidence',
  blocked: 'Check unavailable',
};
const probeLabels = {
  command: 'Command',
  http: 'HTTP',
  terminal: 'Terminal',
  browser: 'Browser',
  desktop: 'Desktop UI',
  mobile: 'Mobile UI',
} as const;
const evidenceIcons = {pass: '✔', fail: '✗', unknown: '◌', blocked: '⚠'} as const;
/** QA findings shown in the panel; `/verify report` keeps the full bounded list. */
const QA_FINDING_ROWS = 4;

const coverageNotes = {
  partial: 'Shell write coverage is limited to pinned oracle files.',
  truncated: 'The Git status scan exceeded its entry limit.',
  unavailable: 'The workspace fingerprint could not be collected.',
} as const;

const stopLabels: Record<VerificationVerdict['stopReason'], string> = {
  in_progress: 'Checking',
  verified: 'Verified',
  reported: 'Finished with evidence gaps',
  budget: 'Verification budget reached',
  repeated_failure: 'Same evidence gap after another attempt',
  flaky: 'Verification stopped after a flaky check',
  round_limit: 'Correction finished with evidence gaps',
  unavailable: 'Verification tools unavailable',
  cancelled: 'Cancelled',
  interrupted: 'Interrupted',
};

export function VerificationDialog(props: VerificationDialogProps) {
  const state = useClientState();
  const size = useDialogSize(props);
  const snapshot = createMemo(() => {
    state.revision();
    return state.client.verification();
  });
  const options = createMemo(() => verificationOptionsLine(snapshot().options));
  const progress = createMemo(() => verificationProgressLine(snapshot().rounds));
  const qaActivity = createMemo(() => verificationQaActivityLine(snapshot().verdict));
  const rows = createMemo((): VerificationRow[] => {
    const verdict = snapshot().verdict;
    if (!verdict) return [];
    const evidence = new Map(verdict.evidence.map(item => [item.id, item]));
    const coverage = verdict.workspaceCoverage;
    const diagnostics = verdict.diagnostic;
    const overview = [
      ...(coverage && coverage !== 'complete'
        ? [
            {
              id: 'coverage',
              label: `Shell write coverage · ${coverage}`,
              description: coverageNotes[coverage],
              group: 'Verification overview',
            },
          ]
        : []),
      ...(verdict.risk
        ? [
            {
              id: 'risk',
              label: `Adaptive risk is ${verdict.risk}`,
              description: verdict.riskReasons?.join(' ') ?? '',
              group: 'Verification overview',
            },
            {
              id: 'priority',
              label: 'Check order',
              description: verdict.probePriority?.map(probe => VERIFICATION_PROBE_LABELS[probe]).join(' → ') ?? '',
              group: 'Verification overview',
            },
          ]
        : []),
      ...(verdict.reviewer
        ? [
            {
              id: 'review',
              label: `Independent review · ${verdict.reviewer.status}`,
              description: verdict.reviewer.summary,
              group: 'Verification overview',
            },
            ...(verdict.reviewer.note
              ? [
                  {
                    id: 'review-note',
                    label: verdict.reviewer.disagreement ? 'Reviewer and host disagree' : 'Review scope',
                    description: verdict.reviewer.note,
                    group: 'Verification overview',
                  },
                ]
              : []),
          ]
        : []),
      ...(verdict.exploratory
        ? [
            {
              id: 'exploratory',
              label: `Exploratory verification · ${verdict.exploratory.status}`,
              description: verdict.exploratory.summary,
              group: 'Verification overview',
            },
          ]
        : []),
    ];
    const qaFindings = (verdict.exploratory?.findings ?? []).slice(0, QA_FINDING_ROWS).map((finding, index) => ({
      id: `qa-finding:${index}`,
      label: `[${finding.severity}] ${finding.scenario.replace(/\s+/g, ' ')}`,
      description: [finding.symptom.replace(/\s+/g, ' '), verificationQaFindingLocation(finding)]
        .filter(Boolean)
        .join(' · '),
      group: 'QA Subagent',
    }));
    return [
      ...overview,
      ...qaFindings,
      ...(diagnostics?.symptoms.slice(0, 4).map((symptom, index) => ({
        id: `symptom:${index}`,
        label: symptom.replace(/\s+/g, ' '),
        description: '',
        group: 'Observed evidence',
      })) ?? []),
      ...(diagnostics?.candidateModules.slice(0, 4).map((path, index) => ({
        id: `candidate-module:${index}`,
        label: path,
        description: '',
        group: 'Candidate modules',
      })) ?? []),
      ...verdict.criteria.flatMap(criterion => {
        const group = criterion.binding ? `Requirement ${criterion.sourceId}` : `Proposal from ${criterion.sourceId}`;
        const criterionRows: VerificationRow[] = [
          {id: criterion.id, label: criterion.text.replace(/\s+/g, ' '), description: '', group},
          ...criterion.evidenceIds.flatMap(id => {
            const item = evidence.get(id);
            return item
              ? [
                  {
                    id: `${criterion.id}:${id}`,
                    label: item.flaky
                      ? 'Flaky result'
                      : item.probe
                        ? `${item.stale ? '⚠' : evidenceIcons[item.status]} ${probeLabels[item.probe.kind]}${item.stale ? ' · outdated' : ''}`
                        : item.stale
                          ? 'Outdated evidence'
                          : 'Evidence',
                    description: item.reason,
                    group,
                  },
                ]
              : [];
          }),
          ...criterion.oracles
            .filter(o => o.status !== 'pinned')
            .map(oracle => ({
              id: `${criterion.id}:${oracle.path}`,
              label:
                oracle.status === 'modified'
                  ? 'Modified oracle (untrusted)'
                  : oracle.status === 'authorized_edit'
                    ? 'Authorized test edit'
                    : 'Oracle unavailable',
              description: oracle.path,
              group,
            })),
          {
            id: `${criterion.id}:verdict`,
            label: criterion.authorizedTestEdits?.length
              ? authorizedTestPassLabel(criterion.authorizedTestEdits)
              : criterion.modelProposedCheck
                ? MODEL_PROPOSED_CHECK_LABEL
                : criterion.status === 'blocked' && criterion.runtime?.kind === 'browser'
                  ? '⚠ Browser'
                  : criterion.flaky
                    ? 'Flaky check'
                    : statusLabels[criterion.status],
            description: [criterion.reason, ...(criterion.riskReasons ?? [])].join(' '),
            group,
          },
        ];
        return criterionRows.map(row => ({...row, criterionId: criterion.id}));
      }),
    ];
  });
  return (
    <Panel width={size.width} title="Verification" ruleStyle="dialog">
      <TextLine wrap="truncate-end">
        {`${snapshot().mode.toUpperCase()} · ${VERIFICATION_MODE_DESCRIPTIONS[snapshot().mode]}`}
      </TextLine>
      <Show when={options()}>{line => <TextLine wrap="truncate-end">{line()}</TextLine>}</Show>
      <Show when={snapshot().verdict} fallback={<TextLine>No verdict for this session yet.</TextLine>}>
        {verdict => (
          <>
            <TextLine wrap="truncate-end">
              {`${verdict().status === 'pass' && verdict().criteria.some(c => c.authorizedTestEdits?.length) ? 'Passed' : stopLabels[verdict().stopReason]} (${verdict().mode}) · ${verdict().passed}/${verdict().required} user requirements passed`}
            </TextLine>
            <TextLine wrap="truncate-end">{verificationStatusLine(snapshot())}</TextLine>
            <TextLine wrap="truncate-end">
              {`${verdict().budget.used.steps} extra requests · ${verdict().budget.used.toolCalls} extra tool calls · ${verdict().budget.used.tokens} reported tokens`}
            </TextLine>
            <Show when={verdict().correctionRounds}>
              {rounds => (
                <TextLine wrap="truncate-end">
                  {`Rounds: ${rounds()}${verdict().maxCorrectionRounds !== undefined ? `/${verdict().maxCorrectionRounds}` : ''}`}
                </TextLine>
              )}
            </Show>
            <Show when={progress()}>{line => <TextLine wrap="truncate-end">{line()}</TextLine>}</Show>
            <Show when={qaActivity()}>{line => <TextLine wrap="truncate-end">{line()}</TextLine>}</Show>
            <Show when={rows().length}>
              <Box height={1} />
              <ListPicker
                items={rows()}
                filterable={false}
                visibleRows={Math.max(
                  1,
                  // Header, status, budget and hint lines plus each optional line above the list.
                  size.visibleRows -
                    4 -
                    (verdict().correctionRounds ? 1 : 0) -
                    (progress() ? 1 : 0) -
                    (qaActivity() ? 1 : 0) -
                    (options() ? 1 : 0),
                )}
                keepDescriptions
                hint={false}
                onSelect={item => {
                  if (item.criterionId) props.onRecheck?.(item.criterionId);
                }}
              />
            </Show>
          </>
        )}
      </Show>
      <TextLine>/verify off|light|strict|adaptive changes this session · /settings sets default · Esc closes</TextLine>
    </Panel>
  );
}
