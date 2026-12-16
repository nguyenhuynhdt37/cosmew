/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, For, Show} from 'solid-js';
import {useInputEnabled} from '../../contexts/input-scope';
import {createKeybindings} from '../../contexts/keymap';
import {useTheme} from '../../contexts/theme';
import {useTranslateText} from '../../contexts/ui-language';
import {
  OpenDialogFooter,
  OpenDialogHeader,
  OpenDialogLayout,
  openDialogInset,
  useOpenDialogBodyRows,
  type OpenDialogFooterAction,
} from './open-dialog';
import {Box, Text} from '../primitives/primitives';
import {safeText, wrapText} from '../primitives/text-line';
import {useUiTheme, type UiThemeToken} from '../tokens/ui-theme';

export interface OpenDialogErrorAction {
  id: string;
  title: string;
  keybind?: string;
  chord?: string;
  tone?: UiThemeToken;
  disabled?: boolean;
  onTrigger: () => void;
}

export interface OpenDialogErrorLine {
  text: string;
  tone?: UiThemeToken;
  bold?: boolean;
}

export interface OpenDialogErrorDetailsProps {
  title: string;
  subtitle?: string;
  summary?: string;
  summaryTone?: UiThemeToken;
  lines: readonly (string | OpenDialogErrorLine)[];
  actions?: readonly OpenDialogErrorAction[];
  width: number;
  embedded?: boolean;
  isActive?: boolean;
  onClose: () => void;
}

function matchChord(
  chord: string | undefined,
  input: string,
  key: {ctrl?: boolean; meta?: boolean; shift?: boolean},
): boolean {
  if (!chord) return false;
  const parts = chord.toLowerCase().split('+');
  const main = parts[parts.length - 1] ?? '';
  const needCtrl = parts.includes('ctrl');
  const needMeta = parts.includes('alt') || parts.includes('meta');
  const needShift = parts.includes('shift');
  if (Boolean(key.ctrl) !== needCtrl) return false;
  if (Boolean(key.meta) !== needMeta) return false;
  if (needShift && !key.shift) return false;
  return input.toLowerCase() === main;
}

/** Trình xem chi tiết / log / doctor / kết quả test cuộn được toàn viewport giống DialogErrorDetails của OpenCode. */
export function OpenDialogErrorDetails(props: OpenDialogErrorDetailsProps) {
  const tr = useTranslateText();
  const theme = useTheme();
  const ui = useUiTheme();
  const enabled = useInputEnabled(() => props.isActive !== false);
  const inset = () => openDialogInset(props.width);
  const innerWidth = () => Math.max(16, props.width - inset() * 2);
  const [scrollOffset, setScrollOffset] = createSignal(0);

  const wrappedLines = createMemo<OpenDialogErrorLine[]>(() => {
    const result: OpenDialogErrorLine[] = [];
    if (props.summary) {
      for (const part of wrapText(safeText(props.summary), innerWidth())) {
        result.push({text: part, tone: props.summaryTone ?? 'error', bold: true});
      }
      result.push({text: ''});
    }
    for (const entry of props.lines) {
      const lineObj = typeof entry === 'string' ? {text: entry} : entry;
      const clean = safeText(lineObj.text);
      if (!clean) {
        result.push({text: '', tone: lineObj.tone, bold: lineObj.bold});
        continue;
      }
      for (const wrapped of wrapText(clean, innerWidth())) {
        result.push({text: wrapped, tone: lineObj.tone, bold: lineObj.bold});
      }
    }
    return result;
  });

  function Body() {
    const bodyRows = useOpenDialogBodyRows();
    const listHeight = () => Math.max(3, bodyRows() - 2);
    const maxScroll = () => Math.max(0, wrappedLines().length - listHeight());
    const clampedStart = () => Math.max(0, Math.min(scrollOffset(), maxScroll()));
    const visible = () => wrappedLines().slice(clampedStart(), clampedStart() + listHeight());
    const scrollBy = (delta: number) => {
      setScrollOffset(Math.max(0, Math.min(maxScroll(), clampedStart() + delta)));
    };

    createKeybindings(
      {
        Select: {
          'select:previous': () => {
            scrollBy(-1);
          },
          'select:next': () => {
            scrollBy(1);
          },
          'select:pageUp': () => {
            scrollBy(-Math.max(1, listHeight() - 2));
          },
          'select:pageDown': () => {
            scrollBy(Math.max(1, listHeight() - 2));
          },
          'select:first': () => {
            setScrollOffset(0);
          },
          'select:last': () => {
            setScrollOffset(maxScroll());
          },
          'select:cancel': () => {
            props.onClose();
          },
        },
      },
      {
        isActive: () => props.isActive !== false,
        onKey: (input, key) => {
          if (key.eventType === 'release') return false;
          if (key.return && props.actions?.length === 1 && !props.actions[0]!.disabled) {
            props.actions[0]!.onTrigger();
            return true;
          }
          for (const action of props.actions ?? []) {
            if (!action.disabled && matchChord(action.chord, input, key)) {
              action.onTrigger();
              return true;
            }
          }
          return false;
        },
      },
    );

    return (
      <Box
        flexDirection="column"
        width="100%"
        minWidth={0}
        paddingTop={1}
        paddingLeft={inset()}
        paddingRight={inset()}
        onMouseScroll={event => {
          if (enabled() && event.scroll) scrollBy(event.scroll.direction === 'up' ? -2 : 2);
        }}
      >
        <For each={visible()}>
          {line => (
            <Text
              bold={line.bold}
              color={line.tone ? ui.color(line.tone) : theme.color('foregroundMuted')}
              wrap="truncate-end"
            >
              {line.text || ' '}
            </Text>
          )}
        </For>
        <Show when={maxScroll() > 0}>
          <Text color={theme.color('foregroundSubtle')}>
            {`${clampedStart() + 1}–${Math.min(wrappedLines().length, clampedStart() + listHeight())} ${tr('of', 'trên')} ${wrappedLines().length} ${tr('lines · ↑/↓ scroll', 'dòng · ↑/↓ cuộn')}`}
          </Text>
        </Show>
      </Box>
    );
  }

  const secondaryFooter = (): OpenDialogFooterAction[] =>
    (props.actions ?? []).map(action => ({
      id: action.id,
      title: action.title,
      keybind: action.keybind,
      tone: action.tone,
      disabled: action.disabled,
      onTrigger: action.onTrigger,
    }));

  return (
    <OpenDialogLayout
      width={props.width}
      embedded={props.embedded}
      header={
        <OpenDialogHeader
          title={props.title}
          subtitle={props.subtitle}
          closeLabel={tr('esc back', 'esc quay lại')}
          width={props.width}
          isActive={props.isActive}
          onClose={props.onClose}
        />
      }
      footer={
        <OpenDialogFooter
          width={props.width}
          inset={inset()}
          isActive={props.isActive}
          secondary={secondaryFooter()}
          primary={[{id: 'back', title: tr('back', 'quay lại'), keybind: 'esc', onTrigger: props.onClose}]}
        />
      }
    >
      <Body />
    </OpenDialogLayout>
  );
}
