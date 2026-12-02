/** @jsxImportSource @opentui/solid */
import {
  VERIFICATION_MODE_DESCRIPTIONS,
  projectVerificationCheckStatus,
  verificationQaModeSchema,
  type VerificationBrowserEngine,
  type VerificationCriterion,
  type VerificationMode,
  type VerificationQaFinding,
  type VerificationSnapshot,
  type VerificationVerdict,
} from '@cosmew/contracts';
import {createMemo, createSignal, For, Show} from 'solid-js';
import {useClientState} from '../../contexts/client';
import {useOverlay} from '../../contexts/overlay';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTheme} from '../../contexts/theme';
import {callClient} from '../../hooks/client-call';
import {createKeybindings, useBindingLabel} from '../../hooks/use-keymap';
import {
  Box,
  KeyHint,
  Panel,
  SectionHeader,
  Text,
  TextLine,
  safeText,
  stringCells,
  useDialogRows,
  wrapText,
} from '../../ui';
import {OptionList, type OptionItem} from '../../ui/option-list';
import {useDialogSize, useDialogTask, type DialogProps} from '../picker';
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

/** Rows shown per evidence list; `/verify report` keeps the full bounded lists. */
const LIST_ROWS = 4;

const modes = verificationModes.map(mode => ({kind: 'mode', mode}) as const);
const browserEngines: readonly VerificationBrowserEngine[] = [
  'auto',
  'chromium',
  'chrome',
  'firefox',
  'webkit',
  'msedge',
  'brave',
  'arc',
];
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
  onRecheck?: (criterionId?: string) => void;
}

export function VerificationDialog(props: VerificationDialogProps) {
  const state = useClientState();
  const overlay = useOverlay();
  const task = useDialogTask();
  const size = useDialogSize(props);
  const terminal = useTerminalSize();
  const dialogRows = useDialogRows();
  const {color} = useTheme();
  const width = () => Math.max(1, size.width - 2);
  const sectionGap = () => Number(width() >= 60 && (dialogRows() ?? terminal().rows) >= 20);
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
  const select = (choice: Choice) => {
    setExpandedId(undefined);
    setDetailOffset(0);
    setFocus(choiceId(choice));
  };
  const detailLines = createMemo(() => {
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
    const {mode, settingsMode} = snapshot();
    const saved = modeLabels[settingsMode].name;
    const active = modeLabels[mode].name;
    const scope =
      mode === settingsMode
        ? `Default · ${saved}`
        : width() < 48
          ? `Default ${saved} · Override ${active}`
          : `Default · ${saved}   │   Session override · ${active}`;
    const rows: Row[] = [{kind: 'line', text: scope}, ...modes];
    if (sectionGap()) rows.push({kind: 'gap'});
    const options = verificationOptionsLine(snapshot().options);
    const currentVerdict = verdict();
    if (!currentVerdict) {
      for (const text of [options && detailLine(options), status()]) if (text) rows.push({kind: 'line', text});
      for (const message of [
        'No verdict yet. The host checks requirements against tool results.',
        'Fix `src/x.ts` and run `bun test tests/x.test.ts`',
        'Sửa `src/x.ts` rồi chạy `bun test …`',
      ]) {
        for (const text of wrapText(message, width())) rows.push({kind: 'line', text});
      }
      return rows;
    }
    const {steps, toolCalls, tokens} = currentVerdict.budget.used;
    const cost = `${steps} ${steps === 1 ? 'request' : 'requests'} · ${toolCalls} tool ${toolCalls === 1 ? 'call' : 'calls'} · ${tokens} tokens`;
    const {correctionRounds: rounds, maxCorrectionRounds: maxRounds, exploratory, diagnostic} = currentVerdict;
    const progress = verificationProgressLine(snapshot().rounds);
    const activity = verificationQaActivityLine(currentVerdict);
    rows.push(
      {kind: 'summary', verdict: currentVerdict},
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
    const appendChoice = (choice: Choice) => {
      rows.push(choice);
      if (expanded() && expandedId() === choiceId(choice)) {
        for (const text of detailLines()) rows.push({kind: 'detail', text});
      }
    };
    if (findings().length) {
      rows.push({kind: 'section', text: 'QA Subagent'});
      for (const finding of findings()) appendChoice(finding);
    }
    for (const [title, items] of [
      ['Observed evidence', diagnostic?.symptoms ?? []],
      ['Candidate modules', diagnostic?.candidateModules ?? []],
    ] as const) {
      if (!items.length) continue;
      rows.push({kind: 'section', text: title});
      for (const text of items.slice(0, LIST_ROWS)) rows.push({kind: 'item', text});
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
  const qaKey = useBindingLabel('Verification', 'verification:cycleQa');
  const browserKey = useBindingLabel('Verification', 'verification:cycleBrowserEngine');
  const recheckKey = useBindingLabel('Verification', 'verification:recheck');
  const backKey = useBindingLabel('Verification', 'verification:back');
  const footer = createMemo(() => {
    const move = previousKey() === '↑' && nextKey() === '↓' ? '↑↓' : `${previousKey()}/${nextKey()}`;
    const enter = acceptKey() === 'enter' ? 'Enter' : acceptKey();
    const esc = backKey() === 'esc' ? 'Esc' : backKey();
    const recheck = canRecheck() && recheckKey() ? `${recheckKey()} re-check` : '';
    const items = expanded()
      ? [`${move} scroll`, recheck, `${esc} collapse`]
      : [`${move} move`, `${enter} apply/expand`, recheck, `${defaultKey()} save default`, `${esc} close`];
    const options = snapshot().options;
    if (
      size.width >= 100 ||
      options?.qaSubagent !== undefined ||
      options?.qaBrowser ||
      options?.qaBlocking !== undefined ||
      options?.qaModel ||
      options?.isolateProbesToQa !== undefined
    ) {
      const qa = qaKey();
      const browser = browserKey();
      const qaHints = [qa && `${qa} QA`, browser && `${browser} browser`].filter(Boolean).join(' · ');
      if (qaHints) items.push(qaHints);
    }
    // Pack whole hints per line so a narrow panel never splits `Esc close` across lines.
    const lines: string[] = [];
    for (const item of items.filter(Boolean)) {
      const last = lines.at(-1);
      if (last !== undefined && stringCells(`${last} · ${item}`) <= width())
        lines[lines.length - 1] = `${last} · ${item}`;
      else lines.push(...wrapText(item, width()));
    }
    return lines;
  });
  const height = () =>
    Math.max(1, (dialogRows() ?? terminal().rows) - 2 - footer().length - sectionGap() - Number(!!task.message()));
  const selectedRow = createMemo(() => rows().indexOf(selected()));
  const lastStart = () => Math.max(0, rows().length - height());
  // Keep the highlighted row in view and reveal a few lines immediately on expansion.
  const start = createMemo((previous: number) => {
    if (selected().kind === 'mode') return 0;
    const at = selectedRow();
    const detailRows = detailLines().length;
    const preview = Math.min(selected().kind === 'finding' ? detailRows : Math.min(3, detailRows), height() - 1);
    return Math.max(0, at + preview - height() + 1, Math.min(previous, at, lastStart()));
  }, 0);
  const detailScrollLimit = () => Math.max(0, selectedRow() + detailLines().length - height() + 1 - start());
  const offset = () => start() + Math.min(detailOffset(), detailScrollLimit());
  const visible = () => rows().slice(offset(), offset() + height());
  const move = (direction: -1 | 1) => {
    if (expanded()) {
      setDetailOffset(Math.max(0, Math.min(detailScrollLimit(), offset() - start() + direction)));
      return;
    }
    const list = choices();
    const next = Math.max(0, Math.min(list.length - 1, list.indexOf(selected()) + direction));
    select(list[next]!);
  };
  const apply = (mode: VerificationMode, scope: 'session' | 'user') =>
    void task.run(async () => {
      await callClient(state.client, 'setVerificationMode', mode, scope);
    });
  const recheck = () => {
    if (!canRecheck()) return;
    const choice = selected();
    const criterionId = choice.kind === 'requirement' ? choice.criterion.id : undefined;
    if (props.onRecheck) props.onRecheck(criterionId);
    else
      void task.run(async () => {
        await callClient(state.client, 'recheckVerification', criterionId);
      });
  };
  createKeybindings({
    Verification: {
      'verification:previous': () => move(-1),
      'verification:next': () => move(1),
      'verification:accept': () => {
        const choice = selected();
        if (choice.kind === 'mode') apply(choice.mode, 'session');
        else {
          setDetailOffset(0);
          setExpandedId(expanded() ? undefined : choiceId(choice));
        }
      },
      'verification:saveDefault': () => {
        const choice = selected();
        // The SDK persists the active session options together with the selected mode.
        if (choice.kind === 'mode') apply(choice.mode, 'user');
      },
      'verification:cycleQa': () =>
        void task.run(async () => {
          const qaModes = verificationQaModeSchema.options;
          // Cycle the session override independently of any auto-activated QA on the turn.
          const current = snapshot().options?.qaSubagent ?? 'off';
          await callClient(state.client, 'setVerificationOptions', {
            qaSubagent: qaModes[(qaModes.indexOf(current) + 1) % qaModes.length]!,
          });
        }),
      'verification:cycleBrowserEngine': () =>
        void task.run(async () => {
          const {engine = 'auto', ...browser} = snapshot().options?.qaBrowser ?? {};
          const next = browserEngines[(browserEngines.indexOf(engine) + 1) % browserEngines.length]!;
          await callClient(state.client, 'setVerificationOptions', {
            qaBrowser: next === 'auto' && !Object.keys(browser).length ? null : {...browser, engine: next},
          });
        }),
      'verification:recheck': recheck,
      'verification:back': () => {
        if (expanded()) select(selected());
        else (props.onClose ?? overlay.close)();
      },
    },
  });

  const muted = () => color('foregroundMuted');
  const renderChoice = (choice: Choice, item: OptionItem) => (
    <OptionList
      singleLine
      cursor={selected() === choice ? 0 : -1}
      onCursorChange={() => select(choice)}
      onWheel={move}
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
  return (
    <Panel width={size.width} title="Verification" focused ruleStyle="dialog">
      <Box flexDirection="column" width="100%" minWidth={0}>
        <For each={visible()}>{renderRow}</For>
      </Box>
      <Box flexDirection="column" width="100%" minWidth={0} paddingTop={sectionGap()}>
        <Show when={task.message()}>
          <TextLine color={color('warning')} wrap="truncate-end">
            {oneLine(task.message())}
          </TextLine>
        </Show>
        <For each={footer()}>{label => <KeyHint keys="" label={label} />}</For>
      </Box>
    </Panel>
  );
}
