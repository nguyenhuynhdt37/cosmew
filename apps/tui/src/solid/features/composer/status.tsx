/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, For, Match, Show, Switch} from 'solid-js';
import {type PermissionMode} from '@cosmew/contracts';
import {textWidth} from '../../../input/text';
import {
  compactShortcutLine,
  contextCells,
  contextLeft,
  fitShortcutWidths,
  footerSuffix,
  formatTokens,
  modeLine,
  modeParts,
  shortcutWidths,
  twoColumnShortcutRows,
} from '../status/logic';
import {compactUsage} from '../../../core/features/usage/logic';
import {useTheme} from '../../contexts/theme';
import {
  Box,
  DialogFrame,
  KeyHint,
  safeText,
  stringCells,
  Text,
  TextLine,
  truncateText,
  useUiTheme,
  wrapText,
} from '../../ui';
import {NoticeLine} from '../../ui/notices';
import {useTerminalSize} from '../../contexts/terminal-size';
import {createKeybindings} from '../../contexts/keymap';

export {contextCells, contextLeft, footerSuffix, formatTokens, modeLine, modeParts, shortcutWidths};

export interface ComposerFooterProps {
  mode: PermissionMode;
  bash?: boolean;
  busy?: boolean;
  interruptKey?: string;
  model?: string;
  effort?: string;
  fastMode?: boolean;
  costUSD?: number | null;
  showHelp?: boolean;
  agents?: number;
  shells?: number;
  message?: string;
  exitKey?: string;
  remaining?: number | null;
  context?: {usedTokens: number; modelLimitTokens: number | null; remainingUntilAutoCompact?: number | null};
  transcriptHint?: string;
  verificationChip?: string;
  goalChip?: {label: string; active: boolean};
  shortcuts?: readonly (readonly string[])[];
  width: number;
}

const statusOrder = [
  'mode',
  'model',
  'effort',
  'fast',
  'goal',
  'usage',
  'compact',
  'interrupt',
  'shell',
  'effortCommand',
  'help',
  'tasks',
  'transcript',
  'verification',
  'cycleMode',
] as const;
type StatusField = (typeof statusOrder)[number];
const compactModes: Record<PermissionMode, string> = {
  default: 'Manual',
  acceptEdits: 'Accept edits',
  plan: 'Plan',
  bypassPermissions: 'Bypass',
};

export function ComposerFooter(props: ComposerFooterProps) {
  const ui = useUiTheme();
  const theme = useTheme();
  const inset = () => (props.width <= 2 || (props.busy && props.width < 36) ? 0 : 2);
  const contentWidth = () => Math.max(1, props.width - 2);
  const mode = createMemo(() => props.mode);
  const model = createMemo(() => props.model);
  const effort = createMemo(() => props.effort);
  const fastMode = createMemo(() => !!props.fastMode);
  const compactRemaining = createMemo(() => props.remaining ?? props.context?.remainingUntilAutoCompact ?? null);
  const usage = createMemo(() => compactUsage(props.context, props.costUSD));
  const contextOnly = createMemo(() => compactUsage(props.context, null));
  const tokensOnly = createMemo(() =>
    props.context ? compactUsage({usedTokens: props.context.usedTokens, modelLimitTokens: null}, null) : '',
  );
  const agents = createMemo(() => props.agents);
  const shells = createMemo(() => props.shells);
  const modeInfo = () => modeParts(mode());
  const labelColor = () =>
    mode() === 'bypassPermissions'
      ? ui.color('bypass')
      : mode() === 'plan'
        ? ui.color('planMode')
        : mode() === 'acceptEdits'
          ? theme.color('warning')
          : ui.color('dim');
  const parts = createMemo(() => {
    const text = (value: string) => safeText(value).replace(/\s+/g, ' ').trim();
    const segments = new Map<StatusField, {label: string; color?: string; key?: string}>();
    let room = Math.max(1, props.width - inset());
    const add = (field: StatusField, choices: string[], color?: string, key?: string) => {
      const separator = segments.size ? 3 : 0;
      const label = choices.find(choice => choice && textWidth(key ? `${key} ${choice}` : choice) <= room - separator);
      if (!label) return;
      segments.set(field, {label, color, key});
      room -= separator + textWidth(key ? `${key} ${label}` : label);
    };

    const modeLabel = modeInfo().label;
    if (props.busy && props.width < 56) add('mode', [compactModes[mode()]], labelColor());
    else
      add(
        'mode',
        [props.width > 24 && props.width <= 40 ? modeLabel.replace(/^\S+ /, '') : modeLabel, compactModes[mode()]],
        labelColor(),
      );

    if (props.busy) {
      const key = text(props.interruptKey ?? 'Esc').split('/')[0]!;
      if (key && key !== 'unbound') add('interrupt', ['to interrupt'], undefined, key.replace(/^esc$/i, 'Esc'));
      if (!segments.has('interrupt')) add('interrupt', ['to interrupt'], undefined, 'Ctrl+C');
    }
    const compact = compactRemaining();
    if (props.context && compact != null && compact <= 20) {
      add('compact', [`compact in ${compact}%`, `${compact}% left`], theme.color('warning'));
    }
    if (props.verificationChip) add('verification', [text(props.verificationChip)], ui.color('dim'));
    const modelId = model();
    if (modelId && room >= 7) {
      const width = Math.max(10, Math.floor(contentWidth() / 2));
      // Leave room for help in the idle composer if both labels can be identified.
      const helpWidth = props.showHelp && !props.busy ? textWidth(' · ? help') : 0;
      const modelRoom = room - 3 - (room - 3 >= helpWidth + 8 ? helpWidth : 0);
      add('model', [truncateText(text(modelId), Math.min(width, modelRoom))]);
    }
    add('usage', [usage(), contextOnly(), tokensOnly()]);
    if (props.bash) add('shell', ['for shell mode', 'shell'], ui.color('bashMode'), '!');
    if (props.transcriptHint) add('transcript', [text(props.transcriptHint)]);
    const taskHints = footerSuffix({agents: agents(), shells: shells()});
    if (taskHints.length) add('tasks', [taskHints.join(' · '), taskHints.at(-1)!]);
    if (props.showHelp && !props.busy) add('help', ['help'], undefined, '?');

    const effortLabel = effort();
    if (effortLabel) add('effort', [`◐ ${text(effortLabel)}`], ui.color('thinking'));
    if (fastMode()) add('fast', ['⚡ fast'], theme.color('warning'));
    if (props.goalChip)
      add('goal', [text(props.goalChip.label)], props.goalChip.active ? ui.color('thinking') : theme.color('warning'));
    if (effortLabel) add('effortCommand', ['/effort'], ui.color('command'));
    if (props.width >= 80 && modeInfo().hint)
      add('cycleMode', [
        modeInfo()
          .hint.trim()
          .replace(/^\(|\)$/g, ''),
      ]);
    return statusOrder.flatMap(field => segments.get(field) ?? []);
  });

  const statusLine = () => (
    <Box width={props.width} paddingLeft={inset()} flexShrink={0} minWidth={0}>
      <Text color={ui.color('dim')} minWidth={0} wrap="truncate-end">
        <For each={parts()}>
          {(part, index) => (
            <Text>
              {index() ? ' · ' : ''}
              {part.key ? <KeyHint keys={part.key} label={part.label} /> : <Text color={part.color}>{part.label}</Text>}
            </Text>
          )}
        </For>
      </Text>
    </Box>
  );

  return (
    <Switch fallback={statusLine()}>
      <Match when={props.exitKey}>
        {key => (
          <Box paddingLeft={props.width >= 20 ? 2 : 0} width={props.width} flexShrink={0} minWidth={0}>
            <Text wrap="truncate-end" minWidth={0}>
              <KeyHint
                keys={props.width < 24 ? `Press ${key().replace('+', '-')}` : key()}
                label={props.width < 24 ? 'again' : 'again to exit'}
                essential
              />
            </Text>
          </Box>
        )}
      </Match>
      <Match when={props.shortcuts}>
        {columns => {
          const widths = createMemo(() => fitShortcutWidths(columns(), contentWidth()));
          return props.width >= 96 ? (
            <Box width={props.width} paddingLeft={2}>
              <For each={columns()}>
                {(column, index) => (
                  <Box
                    width={widths()[index()]}
                    paddingRight={index() < columns().length - 1 ? 2 : 0}
                    flexDirection="column"
                    minWidth={0}
                  >
                    <For each={column}>
                      {label => (
                        <Text color={ui.color('dim')} wrap="wrap">
                          {label}
                        </Text>
                      )}
                    </For>
                  </Box>
                )}
              </For>
            </Box>
          ) : (
            <ShortcutList columns={columns()} width={props.width} />
          );
        }}
      </Match>
      <Match when={props.message}>
        {message => {
          const pad = () => (props.width >= 4 ? 2 : 0);
          return (
            <Box flexDirection="column" width={props.width} minWidth={0}>
              <Box paddingLeft={pad()} width={props.width} minWidth={0}>
                <NoticeLine width={Math.max(1, props.width - pad())} text={message()} />
              </Box>
              {statusLine()}
            </Box>
          );
        }}
      </Match>
      <Match when={compactRemaining() != null && !props.context}>
        <Box width={props.width} paddingLeft={props.width >= 4 ? 2 : 0} justifyContent="flex-end" minWidth={0}>
          <Text
            color={ui.color('dim')}
            wrap={props.width < 20 ? 'truncate-end' : 'wrap'}
            minWidth={0}
          >{`Context left until auto-compact: ${compactRemaining()}%`}</Text>
        </Box>
      </Match>
    </Switch>
  );
}

function ShortcutList(props: {columns: readonly (readonly string[])[]; width: number}) {
  const terminal = useTerminalSize();
  const [offset, setOffset] = createSignal(0);
  const padding = () => (props.width >= 6 ? 1 : 0);
  const width = () => Math.max(1, props.width - padding() * 4);
  const rows = createMemo(() => {
    if (props.width >= 64) {
      return twoColumnShortcutRows(props.columns, width());
    }
    const compact = props.columns.flat().map(compactShortcutLine);
    // On sub-64 column terminals, promote editor shortcut above suspend on page 1 so common editing keys stay visible.
    const editIdx = compact.findIndex(line => line.includes('edit'));
    const suspendIdx = compact.findIndex(line => line.includes('suspend'));
    if (editIdx > suspendIdx && suspendIdx >= 0) {
      const [editLine] = compact.splice(editIdx, 1);
      compact.splice(suspendIdx, 0, editLine!);
    }
    const result: string[] = [];
    const columnWidth = Math.floor((width() - 2) / 2);
    const short = columnWidth >= 1 ? compact.filter(line => stringCells(line) <= columnWidth) : [];
    for (let at = 0; at < short.length; at += 2) {
      const left = short[at]!;
      result.push(short[at + 1] ? left + ' '.repeat(columnWidth + 2 - stringCells(left)) + short[at + 1] : left);
    }
    for (const line of compact)
      if (columnWidth < 1 || stringCells(line) > columnWidth) result.push(...wrapText(line, width()));
    return result;
  });
  const available = () => Math.max(2, terminal().rows - 7);
  const clipped = () => rows().length > available();
  const limit = () => available() - Number(clipped());
  const max = () => Math.max(0, rows().length - limit());
  const first = () => Math.min(offset(), max());
  const scroll = (delta: number) => void setOffset(Math.max(0, Math.min(max(), first() + delta)));
  createKeybindings(
    {},
    {
      rawFirst: true,
      onKey: (_input, key) => {
        if (!clipped() || key.eventType === 'release' || (!key.pageUp && !key.pageDown)) return;
        scroll((key.pageUp ? -1 : 1) * limit());
        return true;
      },
    },
  );
  const ui = useUiTheme();
  return (
    <Box
      width={props.width}
      paddingX={padding()}
      minWidth={0}
      flexDirection="column"
      onMouseScroll={event => {
        if (event.scroll) scroll(event.scroll.direction === 'up' ? -1 : 1);
      }}
    >
      <DialogFrame
        width={Math.max(1, props.width - padding() * 2)}
        ruleGlyph={false}
        header={{title: 'Shortcuts · Esc close'}}
        body={
          <For each={rows().slice(first(), first() + limit())}>
            {label => (
              <Text color={ui.color('dim')} wrap="truncate-end" minWidth={0}>
                {label}
              </Text>
            )}
          </For>
        }
        footer={
          clipped() ? (
            <Text wrap="truncate-end" minWidth={0}>
              <KeyHint keys="PgUp/PgDn" label={`· +${rows().length - limit()} more lines`} />
            </Text>
          ) : undefined
        }
      />
    </Box>
  );
}

/** Count reflects backend SANDBOX_DENIED outcomes in the current turn, not an OS log monitor. */
export function SandboxBanner(props: {enabled: boolean; count: number}) {
  return (
    <Show when={props.enabled && props.count > 0}>
      <TextLine>{`⧈ Sandbox blocked ${props.count} ${props.count === 1 ? 'operation' : 'operations'}`}</TextLine>
    </Show>
  );
}

/** Session analysis mode is independent of permission mode and the OS sandbox switch. */
export function SessionModeBanner(props: {mode: 'chat' | 'plan' | 'review'; width: number}) {
  const ui = useUiTheme();
  return (
    <Show when={props.mode !== 'chat'}>
      <TextLine
        width={props.width}
        color={ui.color('planMode')}
        wrap="truncate-end"
      >{`${props.mode === 'review' ? 'Review' : 'Plan'} · read-only · /chat to implement`}</TextLine>
    </Show>
  );
}
