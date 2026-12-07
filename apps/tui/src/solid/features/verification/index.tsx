/** @jsxImportSource @opentui/solid */
import {
  VERIFICATION_MODE_DESCRIPTIONS,
  projectVerificationCheckStatus,
  type VerificationCriterion,
  type VerificationMode,
  type VerificationQaFinding,
  type VerificationSnapshot,
  type VerificationVerdict,
} from '@cosmew/contracts';
import {createMemo, createSignal, For, Show} from 'solid-js';
import {useClientState} from '../../contexts/client';
import {useInputEnabled} from '../../contexts/input-scope';
import {useOverlay} from '../../contexts/overlay';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTheme} from '../../contexts/theme';
import {callClient} from '../../hooks/client-call';
import {createKeybindings, useBindingLabel} from '../../hooks/use-keymap';
import {
  Box,
  ClickableFooterBar,
  InspectorActions,
  MasterDetailPane,
  Panel,
  PillBar,
  SectionHeader,
  StudioMetaGrid,
  StudioSection,
  Text,
  TextLine,
  canSplitMasterDetail,
  safeText,
  stringCells,
  useDialogFullScreen,
  useDialogRows,
  useMasterDetailFocus,
  wrapText,
  type ActionPill,
  type FooterActionItem,
  type InspectorActionItem,
  type StudioMetaRow,
} from '../../ui';
import {OptionList, type OptionItem} from '../../ui/option-list';
import {describeDialogError, useDialogSize, useDialogTask, type DialogProps} from '../picker';
import {
  verificationOptionsLine,
  verificationProgressLine,
  verificationQaActivityLine,
  verificationQaFindingLocation,
  verificationStatusLine,
} from '../../../core/features/verification/logic';
import {
  modeLabels,
  requirementDetails,
  stopLabels,
  verdictLabels,
  verdictNotes,
  verificationModes,
} from './presentation';

type Choice =
  | {kind: 'mode'; mode: VerificationMode}
  | {kind: 'requirement'; criterion: VerificationCriterion}
  | {kind: 'finding'; finding: VerificationQaFinding; index: number};
type Row =
  | Choice
  | {kind: 'summary'; verdict: VerificationVerdict}
  | {kind: 'line' | 'detail' | 'item'; text: string}
  | {kind: 'section'; text: string}
  | {kind: 'gap'};

type InspectorLine =
  | {kind: 'heading'; text: string}
  | {kind: 'body' | 'muted' | 'warning' | 'success' | 'item'; text: string}
  | {kind: 'gap'};

/** Rows shown per evidence list; `/verify report` keeps the full bounded lists. */
const LIST_ROWS = 4;
const SPLIT_MIN_WIDTH = 90;
const SPLIT_MIN_ROWS = 18;
const SPLIT_MASTER_RATIO = 0.46;
const SPLIT_MASTER_MIN = 42;
const SPLIT_MASTER_MAX = 56;

const modes = verificationModes.map(mode => ({kind: 'mode', mode}) as const);
const isChoiceRow = (row: Row): row is Choice =>
  row.kind === 'mode' || row.kind === 'requirement' || row.kind === 'finding';
function choiceId(choice: Choice): string {
  switch (choice.kind) {
    case 'mode':
      return `mode:${choice.mode}`;
    case 'requirement':
      return `requirement:${choice.criterion.id}`;
    case 'finding':
      return `finding:${choice.index}`;
  }
}
const oneLine = (text: string) => safeText(text).replace(/\s+/g, ' ').trim();
/** `Status: ✔ 2/2` from the shared report helpers reads `Status · ✔ 2/2` in the panel. */
const detailLine = (line: string) => line.replace(/^([A-Za-z][A-Za-z ]*): /, '$1 · ');
const requirementLabel = (criterion: VerificationCriterion) =>
  [
    criterion.flaky && 'Flaky',
    (!criterion.binding || criterion.modelProposedCheck) && 'Model proposal',
    oneLine(criterion.text),
  ]
    .filter(Boolean)
    .join(' · ');

/**
 * The check-status line appears only when it adds something to the verdict card: a freshness
 * result after resume or re-check, a resumed mode change, or a state that needs action.
 * A plain current verdict keeps the compact card.
 */
function statusLine(snapshot: VerificationSnapshot): string | undefined {
  const modeChanged = !!snapshot.resumedFromMode && snapshot.resumedFromMode !== snapshot.mode;
  const resumed = modeChanged ? `Resumed from ${modeLabels[snapshot.resumedFromMode!].name}` : '';
  if (!snapshot.verdict) return modeChanged ? `Status · Unchecked · ${resumed}` : undefined;
  const {needsAction} = projectVerificationCheckStatus(snapshot);
  if (!needsAction && !snapshot.freshness && !modeChanged) return undefined;
  return [detailLine(verificationStatusLine(snapshot)), resumed].filter(Boolean).join(' · ');
}

export interface VerificationDialogProps extends DialogProps {
  onClose?: () => void;
  /** Re-check one requirement, or every check when no requirement is highlighted. */
  onRecheck?: (criterionId?: string) => unknown;
}

export function VerificationDialog(props: VerificationDialogProps) {
  const state = useClientState();
  const overlay = useOverlay();
  const enabled = useInputEnabled();
  const task = useDialogTask();
  const size = useDialogSize(props);
  const terminal = useTerminalSize();
  const dialogRows = useDialogRows();
  const fullScreen = useDialogFullScreen();
  const {color} = useTheme();
  const width = () => Math.max(1, size.width - 2);
  const availableRows = () => dialogRows() ?? terminal().rows;
  const split = () => canSplitMasterDetail(width(), availableRows(), SPLIT_MIN_WIDTH, SPLIT_MIN_ROWS);
  const masterWidth = () =>
    Math.max(SPLIT_MASTER_MIN, Math.min(SPLIT_MASTER_MAX, Math.floor(width() * SPLIT_MASTER_RATIO)));
  const detailContentWidth = () => Math.max(16, Math.max(20, width() - masterWidth() - 1) - 4);
  const sectionGap = () => Number(width() >= 60 && availableRows() >= 20);
  const snapshot = createMemo(() => {
    state.revision();
    return state.client.verification();
  });
  const verdict = () => snapshot().verdict;
  const status = createMemo(() => statusLine(snapshot()));
  const requirements = createMemo(() =>
    (verdict()?.criteria ?? []).map(criterion => ({kind: 'requirement', criterion}) as const),
  );
  const findings = createMemo(() =>
    (verdict()?.exploratory?.findings ?? [])
      .slice(0, LIST_ROWS)
      .map((finding, index) => ({kind: 'finding', finding, index}) as const),
  );
  const choices = createMemo((): Choice[] => [...modes, ...findings(), ...requirements()]);
  const [focus, setFocus] = createSignal(`mode:${snapshot().mode}`);
  const selected = createMemo(
    () =>
      choices().find(choice => choiceId(choice) === focus()) ?? modes.find(choice => choice.mode === snapshot().mode)!,
  );
  const [expandedId, setExpandedId] = createSignal<string>();
  const expanded = () => selected().kind !== 'mode' && expandedId() === choiceId(selected());
  const [detailOffset, setDetailOffset] = createSignal(0);
  const [rechecking, setRechecking] = createSignal(false);
  const select = (choice: Choice) => {
    setExpandedId(undefined);
    setDetailOffset(0);
    setFocus(choiceId(choice));
  };
  const detailLines = createMemo(() => {
    if (split()) return [];
    const choice = selected();
    if (!expanded() || choice.kind === 'mode') return [];
    let details: string[];
    if (choice.kind === 'finding') {
      const {finding} = choice;
      const location = verificationQaFindingLocation(finding);
      details = [
        `Scenario · ${finding.scenario}`,
        `Severity · ${finding.severity}`,
        ...(location ? [`Location · ${location}`] : []),
        ...(finding.file && finding.candidateModule && finding.candidateModule !== finding.file
          ? [`Candidate module · ${finding.candidateModule}`]
          : []),
        `Symptom · ${finding.symptom}`,
      ];
    } else {
      const {criterion} = choice;
      const evidence = new Map(verdict()?.evidence.map(item => [item.id, item]));
      details = requirementDetails(criterion, evidence);
      const icon = verdictLabels[criterion.status].icon;
      if (2 + stringCells(`${icon} ${requirementLabel(criterion)}`) > width()) details.unshift(oneLine(criterion.text));
    }
    return details.flatMap(line => wrapText(oneLine(line), Math.max(1, width() - 4)));
  });

  const rows = createMemo((): Row[] => {
    const isSplit = split();
    const listWidth = isSplit ? masterWidth() : width();
    const {mode, settingsMode} = snapshot();
    const saved = modeLabels[settingsMode].name;
    const active = modeLabels[mode].name;
    const scope =
      mode === settingsMode
        ? `Default · ${saved}`
        : listWidth < 42
          ? `Default ${saved} · Override ${active}`
          : listWidth < 48
            ? `Default · ${saved} │ Session override · ${active}`
            : `Default · ${saved}   │   Session override · ${active}`;
    const rows: Row[] = [{kind: 'line', text: scope}, ...modes];
    if (sectionGap()) rows.push({kind: 'gap'});
    const options = verificationOptionsLine(snapshot().options);
    const currentVerdict = verdict();
    if (!currentVerdict) {
      if (!isSplit) {
        for (const text of [options && detailLine(options), status()]) if (text) rows.push({kind: 'line', text});
      }
      const guidance =
        mode === 'off'
          ? [
              'No verdict yet. The host checks requirements against tool results.',
              'Select a mode above to enable checks.',
            ]
          : ['No verdict yet. The host checks requirements against tool results.', 'Run a turn or use /verify status.'];
      for (const message of guidance) {
        for (const text of wrapText(message, listWidth)) rows.push({kind: 'line', text});
      }
      return rows;
    }
    const {steps, toolCalls, tokens} = currentVerdict.budget.used;
    const cost = `${steps} ${steps === 1 ? 'request' : 'requests'} · ${toolCalls} tool ${toolCalls === 1 ? 'call' : 'calls'} · ${tokens} tokens`;
    const {correctionRounds: rounds, maxCorrectionRounds: maxRounds, exploratory, diagnostic} = currentVerdict;
    const progress = verificationProgressLine(snapshot().rounds);
    const activity = verificationQaActivityLine(currentVerdict);
    rows.push({kind: 'summary', verdict: currentVerdict});
    if (isSplit) {
      if (activity) rows.push({kind: 'line', text: detailLine(activity)});
    } else {
      rows.push(
        {
          kind: 'line',
          text: [
            stopLabels[currentVerdict.stopReason],
            currentVerdict.mode !== mode && modeLabels[currentVerdict.mode].name,
          ]
            .filter(Boolean)
            .join(' · '),
        },
        {kind: 'line', text: width() < 48 ? `+${cost}` : `Extra · ${cost}`},
      );
      for (const text of [
        options && detailLine(options),
        status(),
        rounds ? `Rounds: ${rounds}${maxRounds !== undefined ? `/${maxRounds}` : ''}` : undefined,
        progress && detailLine(progress),
        activity && detailLine(activity),
        ...verdictNotes(currentVerdict),
        exploratory && `Exploratory verification · ${exploratory.status} · ${exploratory.summary}`,
      ])
        if (text) rows.push({kind: 'line', text});
    }
    const appendChoice = (choice: Choice) => {
      rows.push(choice);
      if (!isSplit && expanded() && expandedId() === choiceId(choice)) {
        for (const text of detailLines()) rows.push({kind: 'detail', text});
      }
    };
    const allFindings = currentVerdict.exploratory?.findings ?? [];
    if (findings().length) {
      rows.push({kind: 'section', text: 'QA Subagent'});
      for (const finding of findings()) appendChoice(finding);
      if (allFindings.length > LIST_ROWS) {
        rows.push({kind: 'item', text: `… +${allFindings.length - LIST_ROWS} more`});
      }
    }
    if (!isSplit) {
      for (const [title, items] of [
        ['Observed evidence', diagnostic?.symptoms ?? []],
        ['Candidate modules', diagnostic?.candidateModules ?? []],
      ] as const) {
        if (!items.length) continue;
        rows.push({kind: 'section', text: title});
        for (const text of items.slice(0, LIST_ROWS)) rows.push({kind: 'item', text});
        if (items.length > LIST_ROWS) {
          rows.push({kind: 'item', text: `… +${items.length - LIST_ROWS} more`});
        }
      }
    }
    if (requirements().length) rows.push({kind: 'section', text: 'Requirements'});
    for (const requirement of requirements()) appendChoice(requirement);
    return rows;
  });

  // `c` is offered on a highlighted requirement, or on any verdict whose status asks for a re-check.
  const canRecheck = () =>
    !!verdict() &&
    verdict()!.stopReason !== 'in_progress' &&
    (selected().kind === 'requirement' || projectVerificationCheckStatus(snapshot()).needsAction);
  const previousKey = useBindingLabel('Verification', 'verification:previous');
  const nextKey = useBindingLabel('Verification', 'verification:next');
  const acceptKey = useBindingLabel('Verification', 'verification:accept');
  const defaultKey = useBindingLabel('Verification', 'verification:saveDefault');
  const recheckKey = useBindingLabel('Verification', 'verification:recheck');
  const backKey = useBindingLabel('Verification', 'verification:back');

  const apply = (mode: VerificationMode, scope: 'session' | 'user') => {
    void task.run(async () => {
      await callClient(state.client, 'setVerificationMode', mode, scope);
    });
  };
  const saveDefault = () => {
    const choice = selected();
    const targetMode = choice.kind === 'mode' ? choice.mode : snapshot().mode;
    apply(targetMode, 'user');
  };
  const closeDialog = () => {
    (props.onClose ?? overlay.close)();
  };
  const acceptSelected = () => {
    const choice = selected();
    if (choice.kind === 'mode') apply(choice.mode, 'session');
    else {
      setDetailOffset(0);
      setExpandedId(expanded() ? undefined : choiceId(choice));
    }
  };
  const recheck = () => {
    if (!canRecheck() || task.busy() || rechecking()) return;
    const choice = selected();
    const criterionId = choice.kind === 'requirement' ? choice.criterion.id : undefined;
    if (props.onRecheck) {
      setRechecking(true);
      let result: unknown;
      try {
        result = props.onRecheck(criterionId);
      } catch (error) {
        setRechecking(false);
        task.setMessage(describeDialogError(error));
        return;
      }
      if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
        void task.run(async () => {
          try {
            await result;
          } finally {
            setRechecking(false);
          }
        });
      } else {
        setRechecking(false);
      }
      return;
    }
    setRechecking(true);
    void task.run(async signal => {
      try {
        await callClient(state.client, 'recheckVerification', criterionId, signal);
      } finally {
        setRechecking(false);
      }
    });
  };

  const inspectorActions = createMemo<InspectorActionItem[]>(() => {
    if (!split()) return [];
    const choice = selected();
    if (choice.kind === 'mode') {
      const modeName = modeLabels[choice.mode].name;
      const isCurrent = snapshot().mode === choice.mode;
      const isSaved = snapshot().settingsMode === choice.mode;
      const enter = acceptKey() === 'enter' ? 'Enter' : acceptKey();
      return [
        {
          id: `apply:${choice.mode}`,
          label: isCurrent ? `Apply ${modeName} (active)` : `Apply ${modeName}`,
          hint: enter !== 'unbound' ? enter : undefined,
          tone: 'accent',
          disabled: task.busy(),
          onTrigger: () => {
            apply(choice.mode, 'session');
            paneFocus.focusMaster();
          },
        },
        {
          id: `default:${choice.mode}`,
          label: isSaved ? `Save ${modeName} as default (saved)` : `Save ${modeName} as default`,
          hint: defaultKey() !== 'unbound' ? defaultKey() : undefined,
          disabled: task.busy(),
          onTrigger: () => {
            apply(choice.mode, 'user');
            paneFocus.focusMaster();
          },
        },
      ];
    }
    if (choice.kind === 'requirement' && canRecheck()) {
      return [
        {
          id: `recheck:${choice.criterion.id}`,
          label: 'Re-check criterion',
          hint: recheckKey() !== 'unbound' ? recheckKey() : undefined,
          tone: 'path',
          disabled: rechecking() || task.busy(),
          onTrigger: () => {
            recheck();
            paneFocus.focusMaster();
          },
        },
      ];
    }
    return [];
  });

  const paneFocus = useMasterDetailFocus({
    enabled: () => split() && inspectorActions().length > 0,
    actions: inspectorActions,
    isInputBusy: () => task.busy(),
  });

  const toolbarPills = createMemo<ActionPill[]>(() => {
    if (!split()) return [];
    const activeMode = snapshot().mode;
    const pills: ActionPill[] = verificationModes.map(mode => ({
      id: `mode:${mode}`,
      label: modeLabels[mode].name,
      active: activeMode === mode,
      disabled: task.busy(),
      onTrigger: () => {
        apply(mode, 'session');
        paneFocus.focusMaster();
      },
    }));
    pills.push({
      id: 'save-default',
      label: '★ Save default',
      hint: defaultKey() !== 'unbound' ? defaultKey() : undefined,
      tone: 'accent',
      disabled: task.busy(),
      onTrigger: () => {
        saveDefault();
        paneFocus.focusMaster();
      },
    });
    if (canRecheck()) {
      pills.push({
        id: 'recheck',
        label: '↻ Re-check',
        hint: recheckKey() !== 'unbound' ? recheckKey() : undefined,
        tone: 'path',
        disabled: rechecking() || task.busy(),
        onTrigger: () => {
          recheck();
          paneFocus.focusMaster();
        },
      });
    }
    return pills;
  });

  const inspectorMeta = createMemo<{title: string; rows: StudioMetaRow[]} | undefined>(() => {
    if (!split()) return undefined;
    const choice = selected();
    if (choice.kind === 'mode') {
      const currentSnapshot = snapshot();
      const currentVerdict = verdict();
      const isCurrent = currentSnapshot.mode === choice.mode;
      const isSaved = currentSnapshot.settingsMode === choice.mode;
      const scopeValue =
        isCurrent && isSaved
          ? 'Active for session · Saved default'
          : isCurrent
            ? 'Active for session (override)'
            : isSaved
              ? 'Saved default'
              : 'Available';
      const rows: StudioMetaRow[] = [
        {label: 'Mode', value: modeLabels[choice.mode].name, tone: isCurrent ? 'success' : 'accent'},
        {label: 'Cost', value: modeLabels[choice.mode].cost},
        {label: 'Scope', value: scopeValue, tone: isCurrent ? 'success' : isSaved ? 'info' : 'foregroundMuted'},
      ];
      if (currentVerdict) {
        const badge = verdictLabels[currentVerdict.status];
        rows.push({
          label: 'Verdict',
          value: `${badge.icon} ${badge.title} (${currentVerdict.passed}/${currentVerdict.required})`,
          tone: badge.tone,
        });
      }
      return {title: 'Mode details', rows};
    }
    if (choice.kind === 'requirement') {
      const {criterion} = choice;
      const badge = verdictLabels[criterion.status];
      const rows: StudioMetaRow[] = [
        {label: 'Result', value: `${badge.icon} ${badge.title}`, tone: badge.tone},
        {
          label: 'Binding',
          value: criterion.binding && !criterion.modelProposedCheck ? 'Required' : 'Model proposal',
          tone: criterion.binding && !criterion.modelProposedCheck ? 'info' : 'warning',
        },
        {
          label: 'Evidence',
          value: `${criterion.evidenceIds.length} ${criterion.evidenceIds.length === 1 ? 'check' : 'checks'}`,
          tone: 'info',
        },
      ];
      if (criterion.flaky) rows.push({label: 'Stability', value: 'Flaky', tone: 'warning'});
      return {title: 'Requirement details', rows};
    }
    const {finding, index} = choice;
    const totalFindings = verdict()?.exploratory?.findings?.length ?? findings().length;
    const rows: StudioMetaRow[] = [
      {label: 'Finding', value: `#${index + 1} of ${Math.max(1, totalFindings)}`},
      {
        label: 'Impact',
        value: finding.severity === 'blocking' ? 'Blocking (needs fix)' : 'Advisory',
        tone: finding.severity === 'blocking' ? 'warning' : 'info',
      },
    ];
    if (finding.evidenceId) rows.push({label: 'Evidence ID', value: finding.evidenceId});
    if (finding.file) {
      rows.push({label: 'Source file', value: finding.line ? `${finding.file}:${finding.line}` : finding.file});
    }
    return {title: 'Finding details', rows};
  });

  const dividerRows = () => (fullScreen() && availableRows() >= 18 ? 1 : 0);
  const footerGap = () => (fullScreen() ? 0 : sectionGap());

  const inspectorLines = createMemo((): InspectorLine[] => {
    if (!split()) return [];
    const choice = selected();
    const wrapWidth = Math.max(16, detailContentWidth() - 2);
    const pushWrapped = (
      out: InspectorLine[],
      text: string,
      kind: Exclude<InspectorLine['kind'], 'heading' | 'gap'>,
    ) => {
      const targetWidth = kind === 'item' ? Math.max(14, wrapWidth - 2) : wrapWidth;
      for (const line of wrapText(oneLine(text), targetWidth)) out.push({kind, text: line});
    };
    const out: InspectorLine[] = [];
    if (choice.kind === 'requirement') {
      const {criterion} = choice;
      const tags = [
        criterion.flaky && 'Flaky',
        (!criterion.binding || criterion.modelProposedCheck) && 'Model proposal',
      ].filter(Boolean);
      if (tags.length) pushWrapped(out, tags.join(' · '), 'warning');
      pushWrapped(out, criterion.text, 'body');
      out.push({kind: 'gap'});
      const evidence = new Map(verdict()?.evidence.map(item => [item.id, item]));
      for (const detail of requirementDetails(criterion, evidence)) {
        const lineKind =
          detail.startsWith('Outdated') || detail.includes('test file changed')
            ? 'warning'
            : detail.startsWith('Fresh')
              ? 'body'
              : 'muted';
        pushWrapped(out, detail, lineKind);
      }
      return out;
    }
    if (choice.kind === 'finding') {
      const {finding} = choice;
      const location = verificationQaFindingLocation(finding);
      pushWrapped(out, `Scenario · ${finding.scenario}`, 'body');
      pushWrapped(out, `Severity · ${finding.severity}`, finding.severity === 'blocking' ? 'warning' : 'muted');
      if (location) pushWrapped(out, `Location · ${location}`, 'muted');
      if (finding.file && finding.candidateModule && finding.candidateModule !== finding.file) {
        pushWrapped(out, `Candidate module · ${finding.candidateModule}`, 'muted');
      }
      pushWrapped(out, `Symptom · ${finding.symptom}`, 'body');
      return out;
    }
    // choice.kind === 'mode'
    const currentSnapshot = snapshot();
    const currentVerdict = verdict();
    pushWrapped(out, VERIFICATION_MODE_DESCRIPTIONS[choice.mode], 'body');
    const options = verificationOptionsLine(currentSnapshot.options);
    if (!currentVerdict) {
      if (options) pushWrapped(out, detailLine(options), 'muted');
      const statusText = status();
      if (statusText) pushWrapped(out, statusText, 'muted');
      out.push({kind: 'gap'});
      pushWrapped(
        out,
        choice.mode === 'off'
          ? 'No verdict yet. The host checks requirements against tool results.'
          : 'No verdict yet. Run a turn or use /verify status after enabling checks.',
        'muted',
      );
      return out;
    }
    const {steps, toolCalls, tokens} = currentVerdict.budget.used;
    const cost = `${steps} ${steps === 1 ? 'request' : 'requests'} · ${toolCalls} tool ${toolCalls === 1 ? 'call' : 'calls'} · ${tokens} tokens`;
    const {correctionRounds: rounds, maxCorrectionRounds: maxRounds, exploratory, diagnostic} = currentVerdict;
    const progress = verificationProgressLine(currentSnapshot.rounds);
    const activity = verificationQaActivityLine(currentVerdict);
    const stopText = [
      stopLabels[currentVerdict.stopReason],
      currentVerdict.mode !== currentSnapshot.mode && modeLabels[currentVerdict.mode].name,
    ]
      .filter(Boolean)
      .join(' · ');
    if (stopText) pushWrapped(out, stopText, 'muted');
    pushWrapped(out, `Extra · ${cost}`, 'muted');
    for (const text of [
      options && detailLine(options),
      status(),
      rounds ? `Rounds: ${rounds}${maxRounds !== undefined ? `/${maxRounds}` : ''}` : undefined,
      progress && detailLine(progress),
      activity && detailLine(activity),
      ...verdictNotes(currentVerdict),
      exploratory &&
        (exploratory.summary
          ? `Exploratory verification · ${exploratory.status} ·`
          : `Exploratory verification · ${exploratory.status}`),
      exploratory?.summary || undefined,
    ]) {
      if (text) pushWrapped(out, text, 'muted');
    }
    for (const [title, items] of [
      ['Observed evidence', diagnostic?.symptoms ?? []],
      ['Candidate modules', diagnostic?.candidateModules ?? []],
    ] as const) {
      if (!items.length) continue;
      out.push({kind: 'heading', text: title});
      for (const item of items.slice(0, LIST_ROWS)) pushWrapped(out, item, 'item');
      if (items.length > LIST_ROWS) {
        out.push({kind: 'item', text: `… +${items.length - LIST_ROWS} more`});
      }
    }
    return out;
  });

  const footerItems = createMemo((): FooterActionItem[] => {
    const moveLabel = previousKey() === '↑' && nextKey() === '↓' ? '↑↓' : `${previousKey()}/${nextKey()}`;
    const enter = acceptKey() === 'enter' ? 'Enter' : acceptKey();
    const esc = backKey() === 'esc' ? 'Esc' : backKey();
    const recheckItem: FooterActionItem | undefined =
      canRecheck() && recheckKey()
        ? {
            id: 'recheck',
            keys: recheckKey(),
            label: 're-check',
            disabled: rechecking() || task.busy(),
            onTrigger: recheck,
          }
        : undefined;
    if (expanded()) {
      return [
        {id: 'scroll', keys: moveLabel, label: 'scroll'},
        ...(recheckItem ? [recheckItem] : []),
        {id: 'collapse', keys: esc, label: 'collapse', onTrigger: () => select(selected())},
      ];
    }
    return [
      {id: 'move', keys: moveLabel, label: 'move'},
      {id: 'accept', keys: enter, label: 'apply/expand', disabled: task.busy(), onTrigger: acceptSelected},
      ...(recheckItem ? [recheckItem] : []),
      {id: 'save-default', keys: defaultKey(), label: 'save default', disabled: task.busy(), onTrigger: saveDefault},
      {id: 'close', keys: esc, label: 'close', onTrigger: closeDialog},
    ];
  });

  const footerRows = createMemo((): FooterActionItem[][] => {
    // Pack whole hints per line so a narrow panel never splits `Esc close` across lines.
    const lines: FooterActionItem[][] = [];
    let currentWidth = 0;
    for (const item of footerItems()) {
      const label = [item.keys, item.label].filter(Boolean).join(' ');
      const itemWidth = stringCells(label);
      const last = lines.at(-1);
      if (last && currentWidth + 3 + itemWidth <= width()) {
        last.push(item);
        currentWidth += 3 + itemWidth;
      } else {
        lines.push([item]);
        currentWidth = itemWidth;
      }
    }
    return lines;
  });

  const toolbarRows = () => (split() ? 1 : 0);
  const height = () =>
    Math.max(
      1,
      availableRows() -
        2 -
        toolbarRows() -
        footerRows().length -
        dividerRows() -
        footerGap() -
        Number(rechecking() || !!task.message()),
    );
  const inspectorInnerHeight = () => Math.max(1, height() - 2);
  const showInspectorMeta = () => Boolean(split() && inspectorMeta() && inspectorInnerHeight() >= 14);
  const showMetaDivider = () => inspectorInnerHeight() >= 18;
  const inspectorMetaHeight = () => {
    const meta = showInspectorMeta() ? inspectorMeta() : undefined;
    if (!meta) return 0;
    return 1 + Number(showMetaDivider()) + meta.rows.length + 1;
  };
  const inspectorActionsHeight = () => (inspectorActions().length > 0 ? inspectorActions().length + 2 : 0);
  const inspectorBodyHeight = () =>
    Math.max(1, inspectorInnerHeight() - 1 - inspectorMetaHeight() - inspectorActionsHeight());
  const selectedRow = createMemo(() => {
    const targetId = choiceId(selected());
    return rows().findIndex(row => isChoiceRow(row) && choiceId(row) === targetId);
  });
  const lastStart = () => Math.max(0, rows().length - height());
  // Keep the highlighted row (and its immediate section heading when stepping up) visible.
  const start = createMemo((previous: number) => {
    const at = selectedRow();
    if (at < 0) return 0;
    if (selected().kind === 'mode' && at < height()) return 0;
    const detailRows = split() ? 0 : detailLines().length;
    const preview = Math.min(selected().kind === 'finding' ? detailRows : Math.min(3, detailRows), height() - 1);
    const headerRow = at > 0 && rows()[at - 1]?.kind === 'section' ? at - 1 : at;
    return Math.max(0, at + preview - height() + 1, Math.min(previous, headerRow, lastStart()));
  }, 0);
  const detailScrollLimit = () =>
    split()
      ? Math.max(0, inspectorLines().length - inspectorBodyHeight())
      : Math.max(0, selectedRow() + detailLines().length - height() + 1 - start());
  const offset = () => (split() ? start() : start() + Math.min(detailOffset(), detailScrollLimit()));
  const visible = () => rows().slice(offset(), offset() + height());
  const visibleInspectorLines = createMemo(() => {
    const list = inspectorLines();
    const limit = inspectorBodyHeight();
    const clamped = Math.max(0, Math.min(detailOffset(), Math.max(0, list.length - limit)));
    return list.slice(clamped, clamped + limit);
  });
  const move = (direction: -1 | 1) => {
    if (expanded()) {
      if (split()) {
        setDetailOffset(current => Math.max(0, Math.min(detailScrollLimit(), current + direction)));
      } else {
        setDetailOffset(Math.max(0, Math.min(detailScrollLimit(), offset() - start() + direction)));
      }
      return;
    }
    const list = choices();
    const currentId = choiceId(selected());
    const currentIndex = list.findIndex(choice => choiceId(choice) === currentId);
    const next = Math.max(0, Math.min(list.length - 1, currentIndex + direction));
    select(list[next]!);
  };

  createKeybindings(
    {
      Verification: {
        'verification:previous': () => {
          move(-1);
        },
        'verification:next': () => {
          move(1);
        },
        'verification:accept': () => {
          acceptSelected();
        },
        'verification:saveDefault': () => {
          const choice = selected();
          // The SDK persists the active session options together with the selected mode.
          if (choice.kind === 'mode') apply(choice.mode, 'user');
        },
        'verification:recheck': () => {
          recheck();
        },
        'verification:back': () => {
          if (expanded()) select(selected());
          else closeDialog();
        },
      },
    },
    {isActive: () => !split() || !paneFocus.detailFocused()},
  );

  const muted = () => color('foregroundMuted');
  let lastWheelEvent: unknown;
  const handleWheel = (direction: -1 | 1, event?: unknown) => {
    if (!enabled()) return;
    if (event && event === lastWheelEvent) return;
    if (event) lastWheelEvent = event;
    move(direction);
  };
  const renderChoice = (choice: Choice, item: OptionItem) => (
    <OptionList
      singleLine
      cursor={choiceId(selected()) === choiceId(choice) ? 0 : -1}
      onCursorChange={() => {
        paneFocus.focusMaster();
        select(choice);
      }}
      onWheel={direction => handleWheel(direction)}
      items={[{...item, numbered: false}]}
    />
  );
  const renderRow = (row: Row) => {
    switch (row.kind) {
      case 'mode': {
        const {name, cost} = modeLabels[row.mode];
        return renderChoice(row, {
          id: row.mode,
          label: name,
          content: () => (
            <>
              <Text color={color('success')}>{snapshot().mode === row.mode ? '✓ ' : '  '}</Text>
              {name}
              <Text color={muted()}>{` · ${cost} · ${VERIFICATION_MODE_DESCRIPTIONS[row.mode]}`}</Text>
            </>
          ),
        });
      }
      case 'requirement': {
        const criterion = row.criterion;
        const {icon, tone} = verdictLabels[criterion.status];
        const label = requirementLabel(criterion);
        return renderChoice(row, {
          id: criterion.id,
          label,
          content: () => (
            <>
              <Text color={color(tone)}>{`${icon} `}</Text>
              {label}
            </>
          ),
        });
      }
      case 'summary': {
        const {status, passed, required} = row.verdict;
        const {icon, title, tone} = verdictLabels[status];
        return <SectionHeader title={`${icon} ${title} · ${passed}/${required} requirements`} accent={color(tone)} />;
      }
      case 'section':
        return <SectionHeader title={row.text} />;
      case 'gap':
        return <Box height={1} flexShrink={0} />;
      case 'finding': {
        const {severity, scenario, symptom} = row.finding;
        const title = `[${severity}] ${oneLine(scenario)}`;
        const detail = [oneLine(symptom), oneLine(verificationQaFindingLocation(row.finding))].filter(Boolean);
        return renderChoice(row, {
          id: choiceId(row),
          label: [title, ...detail].join(' · '),
          content: () => (
            <>
              <Text color={color(severity === 'blocking' ? 'warning' : 'foregroundMuted')}>{`[${severity}] `}</Text>
              <Text>{oneLine(scenario)}</Text>
              <Text color={muted()}>{detail.length ? ` · ${detail.join(' · ')}` : ''}</Text>
            </>
          ),
        });
      }
      case 'item':
        return (
          <Box paddingLeft={2}>
            <TextLine color={muted()} wrap="truncate-end">
              {oneLine(row.text)}
            </TextLine>
          </Box>
        );
      case 'detail':
        return (
          <Box paddingLeft={4}>
            <TextLine color={muted()} wrap="truncate-end">
              {row.text}
            </TextLine>
          </Box>
        );
      case 'line':
        return (
          <TextLine color={muted()} wrap="truncate-end">
            {oneLine(row.text)}
          </TextLine>
        );
    }
  };

  const renderInspectorHeader = () => {
    const choice = selected();
    if (choice.kind === 'requirement') {
      const {icon, title, tone} = verdictLabels[choice.criterion.status];
      return <SectionHeader title={`${icon} ${title}`} accent={color(tone)} />;
    }
    if (choice.kind === 'finding') {
      const tone = choice.finding.severity === 'blocking' ? 'warning' : 'foregroundMuted';
      return <SectionHeader title={`QA Finding · [${choice.finding.severity}]`} accent={color(tone)} />;
    }
    const {name, cost} = modeLabels[choice.mode];
    const tone = snapshot().mode === choice.mode ? 'success' : 'accent';
    return <SectionHeader title={`${name} · ${cost}`} accent={color(tone)} />;
  };

  const renderInspectorLine = (line: InspectorLine) => {
    switch (line.kind) {
      case 'gap':
        return <Box height={1} flexShrink={0} />;
      case 'heading':
        return <SectionHeader title={line.text} />;
      case 'item':
        return (
          <Box paddingLeft={2} minWidth={0}>
            <TextLine color={muted()} wrap="truncate-end">
              {line.text}
            </TextLine>
          </Box>
        );
      case 'warning':
        return (
          <TextLine color={color('warning')} wrap="truncate-end">
            {line.text}
          </TextLine>
        );
      case 'success':
        return (
          <TextLine color={color('success')} wrap="truncate-end">
            {line.text}
          </TextLine>
        );
      case 'muted':
        return (
          <TextLine color={muted()} wrap="truncate-end">
            {line.text}
          </TextLine>
        );
      case 'body':
        return <TextLine wrap="truncate-end">{line.text}</TextLine>;
    }
  };

  const renderMasterList = () => (
    <Box
      flexDirection="column"
      width="100%"
      minWidth={0}
      onMouseScroll={event => {
        if (enabled() && event.scroll) handleWheel(event.scroll.direction === 'up' ? -1 : 1, event);
      }}
    >
      <For each={visible()}>{renderRow}</For>
    </Box>
  );

  return (
    <Panel
      width={size.width}
      title="Verification"
      focused
      ruleStyle="dialog"
      onClose={closeDialog}
      footer={
        <Box flexDirection="column" width="100%" minWidth={0} paddingTop={footerGap()}>
          <Show when={rechecking() || task.message()}>
            <TextLine color={color(rechecking() ? 'info' : 'warning')} wrap="truncate-end">
              {rechecking() ? 'Re-checking…' : oneLine(task.message())}
            </TextLine>
          </Show>
          <For each={footerRows()}>{line => <ClickableFooterBar items={line} isActive={enabled()} />}</For>
        </Box>
      }
    >
      <Box
        flexDirection="column"
        width="100%"
        minWidth={0}
        flexGrow={fullScreen() ? 1 : undefined}
        minHeight={fullScreen() ? 0 : undefined}
      >
        <Show when={split()}>
          <Box flexDirection="column" width="100%" minWidth={0} flexShrink={0}>
            <PillBar wrap={false} items={toolbarPills()} isActive={enabled() && !task.busy()} />
          </Box>
        </Show>
        <MasterDetailPane
          width={width()}
          rows={availableRows()}
          minSplitWidth={SPLIT_MIN_WIDTH}
          minSplitRows={SPLIT_MIN_ROWS}
          masterRatio={SPLIT_MASTER_RATIO}
          masterMin={SPLIT_MASTER_MIN}
          masterMax={SPLIT_MASTER_MAX}
          arrowFocus={false}
          focus={paneFocus}
          actions={inspectorActions()}
          master={() => renderMasterList()}
          detail={detailWidth => (
            <Box
              flexDirection="column"
              width={detailWidth}
              maxHeight={inspectorInnerHeight()}
              overflow="hidden"
              minWidth={0}
              onMouseScroll={event => {
                if (!enabled() || !event.scroll) return;
                if (expanded()) {
                  handleWheel(event.scroll.direction === 'up' ? -1 : 1, event);
                } else {
                  setDetailOffset(current =>
                    Math.max(0, Math.min(detailScrollLimit(), current + (event.scroll!.direction === 'up' ? -1 : 1))),
                  );
                }
              }}
            >
              {renderInspectorHeader()}
              <Show when={showInspectorMeta() ? inspectorMeta() : undefined}>
                {meta => (
                  <StudioSection title={meta().title} width={detailWidth} divider={showMetaDivider()}>
                    <StudioMetaGrid width={detailWidth} rows={meta().rows} />
                  </StudioSection>
                )}
              </Show>
              <Box flexDirection="column" minWidth={0} marginTop={showInspectorMeta() ? 1 : 0}>
                <For each={visibleInspectorLines()}>{renderInspectorLine}</For>
              </Box>
              <InspectorActions
                actions={inspectorActions()}
                focused={paneFocus.detailFocused()}
                cursor={paneFocus.actionCursor()}
                onInvoke={idx => paneFocus.invokeAction(idx)}
                arrowHint={false}
              />
            </Box>
          )}
        />
      </Box>
    </Panel>
  );
}
