/** @jsxImportSource @opentui/solid */
import {
  VERIFICATION_MODE_DESCRIPTIONS,
  type VerificationCriterion,
  type VerificationMode,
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
  modeLabels,
  requirementDetails,
  stopLabels,
  verdictLabels,
  verdictNotes,
  verificationModes,
} from './presentation';

type Choice = {kind: 'mode'; mode: VerificationMode} | {kind: 'requirement'; criterion: VerificationCriterion};
type Row =
  | Choice
  | {kind: 'summary'; verdict: VerificationVerdict}
  | {kind: 'line' | 'detail'; text: string}
  | {kind: 'section'; text: string}
  | {kind: 'gap'};

const modes = verificationModes.map(mode => ({kind: 'mode', mode}) as const);
const choiceId = (choice: Choice) =>
  choice.kind === 'mode' ? `mode:${choice.mode}` : `requirement:${choice.criterion.id}`;
const oneLine = (text: string) => safeText(text).replace(/\s+/g, ' ').trim();
const requirementLabel = (criterion: VerificationCriterion) =>
  [
    criterion.flaky && 'Flaky',
    (!criterion.binding || criterion.modelProposedCheck) && 'Model proposal',
    oneLine(criterion.text),
  ]
    .filter(Boolean)
    .join(' · ');

export function VerificationDialog(props: DialogProps & {onClose?: () => void}) {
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
  const requirements = createMemo(() =>
    (verdict()?.criteria ?? []).map(criterion => ({kind: 'requirement', criterion}) as const),
  );
  const choices = createMemo((): Choice[] => [...modes, ...requirements()]);
  const [focus, setFocus] = createSignal(`mode:${snapshot().mode}`);
  const selected = createMemo(
    () =>
      choices().find(choice => choiceId(choice) === focus()) ?? modes.find(choice => choice.mode === snapshot().mode)!,
  );
  const [expandedId, setExpandedId] = createSignal<string>();
  const expanded = () => selected().kind === 'requirement' && expandedId() === choiceId(selected());
  const [detailOffset, setDetailOffset] = createSignal(0);
  const select = (choice: Choice) => {
    setExpandedId(undefined);
    setDetailOffset(0);
    setFocus(choiceId(choice));
  };
  const detailLines = createMemo(() => {
    const choice = selected();
    if (!expanded() || choice.kind !== 'requirement') return [];
    const {criterion} = choice;
    const evidence = new Map(verdict()?.evidence.map(item => [item.id, item]));
    const details = requirementDetails(criterion, evidence);
    const icon = verdictLabels[criterion.status].icon;
    if (2 + stringCells(`${icon} ${requirementLabel(criterion)}`) > width()) details.unshift(oneLine(criterion.text));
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
    const currentVerdict = verdict();
    if (!currentVerdict) {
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
      ...verdictNotes(currentVerdict).map(text => ({kind: 'line', text}) as const),
    );
    if (requirements().length) rows.push({kind: 'section', text: 'Requirements'});
    for (const requirement of requirements()) {
      rows.push(requirement);
      if (expandedId() === choiceId(requirement) && expanded()) {
        rows.push(...detailLines().map(text => ({kind: 'detail', text}) as const));
      }
    }
    return rows;
  });

  const previousKey = useBindingLabel('Verification', 'verification:previous');
  const nextKey = useBindingLabel('Verification', 'verification:next');
  const acceptKey = useBindingLabel('Verification', 'verification:accept');
  const defaultKey = useBindingLabel('Verification', 'verification:saveDefault');
  const backKey = useBindingLabel('Verification', 'verification:back');
  const footer = createMemo(() => {
    const move = previousKey() === '↑' && nextKey() === '↓' ? '↑↓' : `${previousKey()}/${nextKey()}`;
    const enter = acceptKey() === 'enter' ? 'Enter' : acceptKey();
    const esc = backKey() === 'esc' ? 'Esc' : backKey();
    if (expanded()) return wrapText(`${move} scroll · ${esc} collapse`, width());
    const groups = [`${move} move · ${enter} apply/expand`, `${defaultKey()} save default · ${esc} close`];
    const hint = groups.join(' · ');
    return stringCells(hint) <= width() ? [hint] : groups.flatMap(group => wrapText(group, width()));
  });
  const height = () =>
    Math.max(1, (dialogRows() ?? terminal().rows) - 2 - footer().length - sectionGap() - Number(!!task.message()));
  const selectedRow = createMemo(() => rows().indexOf(selected()));
  const lastStart = () => Math.max(0, rows().length - height());
  // Keep the highlighted row in view and reveal a few lines immediately on expansion.
  const start = createMemo((previous: number) => {
    if (selected().kind === 'mode') return 0;
    const at = selectedRow();
    const preview = Math.min(3, detailLines().length, height() - 1);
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
        if (choice.kind === 'mode') apply(choice.mode, 'user');
      },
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
