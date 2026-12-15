/** @jsxImportSource @opentui/solid */
import {createSignal, For, Show} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {useInputEnabled} from '../../contexts/input-scope';
import {createKeybindings} from '../../contexts/keymap';
import {useTheme} from '../../contexts/theme';
import {useTranslateText} from '../../contexts/ui-language';
import {
  isPrimaryMouseClick,
  OpenDialogFooter,
  OpenDialogHeader,
  OpenDialogLayout,
  openDialogInset,
  type OpenDialogFooterAction,
} from './open-dialog';
import {Box, Text} from '../primitives/primitives';
import {safeText, wrapText} from '../primitives/text-line';
import {useUiTheme, type UiThemeToken} from '../tokens/ui-theme';

export interface OpenDialogConfirmProps {
  title: string;
  subtitle?: string;
  message: string;
  details?: readonly string[];
  children?: JSX.Element;
  confirmLabel?: string;
  cancelLabel?: string;
  confirmTone?: UiThemeToken;
  defaultFocus?: 'confirm' | 'cancel';
  busy?: boolean;
  busyText?: string;
  width: number;
  embedded?: boolean;
  isActive?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

function resolveDefaultFocus(
  defaultFocus: 'confirm' | 'cancel' | undefined,
  confirmTone: UiThemeToken | undefined,
): 'confirm' | 'cancel' {
  if (defaultFocus) return defaultFocus;
  if (confirmTone === 'error' || confirmTone === 'warning' || confirmTone === 'bypass') return 'cancel';
  return 'confirm';
}

/** Full-viewport confirmation dialog with OpenCode's left/right button focus, keyboard shortcuts, and 1-click mouse support. */
export function OpenDialogConfirm(props: OpenDialogConfirmProps) {
  const tr = useTranslateText();
  const theme = useTheme();
  const ui = useUiTheme();
  const enabled = useInputEnabled(() => props.isActive !== false && !props.busy);
  const [active, setActive] = createSignal<'cancel' | 'confirm'>(
    resolveDefaultFocus(props.defaultFocus, props.confirmTone),
  );
  const [hovered, setHovered] = createSignal<'cancel' | 'confirm' | undefined>();

  const inset = () => openDialogInset(props.width);
  const contentWidth = () => Math.max(16, props.width - inset() * 2);

  const choose = (choice: 'cancel' | 'confirm') => {
    if (props.busy) return;
    if (choice === 'confirm') props.onConfirm();
    else props.onCancel();
  };

  const toggle = () => setActive(current => (current === 'confirm' ? 'cancel' : 'confirm'));

  createKeybindings(
    {
      Select: {
        'select:accept': () => choose(active()),
        'select:cancel': () => choose('cancel'),
      },
    },
    {
      isActive: () => props.isActive !== false && !props.busy,
      onKey: (input, key) => {
        if (key.eventType === 'release') return;
        if (key.leftArrow || key.rightArrow || key.tab) {
          toggle();
          return true;
        }
        const lower = input.toLowerCase();
        if (!key.ctrl && !key.meta && !key.super) {
          if (lower === 'y') {
            choose('confirm');
            return true;
          }
          if (lower === 'n') {
            choose('cancel');
            return true;
          }
        }
        return false;
      },
    },
  );

  // While busy, allow a parent studio's Select-level cancel handler (rank 6) to abort in-flight work,
  // while blocking SolidShell's Chat-level useOverlayDismissals (rank 3) from dismissing the overlay mid-save.
  createKeybindings(
    {
      Chat: {
        'chat:cancel': () => {},
      },
    },
    {
      isActive: () => Boolean(props.busy),
    },
  );

  const confirmText = () => safeText(props.confirmLabel ?? tr('Confirm', 'Xác nhận'));
  const cancelText = () => safeText(props.cancelLabel ?? tr('Cancel', 'Hủy'));
  const busyText = () => props.busyText ?? tr('Working…', 'Đang xử lý…');
  const confirmToneColor = () => ui.color(props.confirmTone ?? 'accent');

  const renderButton = (kind: 'cancel' | 'confirm') => {
    const isFocused = () => active() === kind;
    const isHovered = () => hovered() === kind;
    const label = () => (kind === 'confirm' ? confirmText() : cancelText());
    const bg = () => {
      if (!theme.colors) return undefined;
      if (isFocused()) return kind === 'confirm' ? confirmToneColor() : theme.color('selection');
      if (isHovered()) return theme.color('backgroundElevated');
      return theme.color('backgroundPanel');
    };
    const fg = () => {
      if (isFocused()) {
        if (!theme.colors) return undefined;
        return kind === 'confirm' ? theme.color('accentForeground') : theme.color('foreground');
      }
      return kind === 'confirm' ? confirmToneColor() : theme.color('foregroundMuted');
    };
    return (
      <Box
        paddingLeft={2}
        paddingRight={2}
        backgroundColor={bg()}
        onMouseOver={() => {
          setHovered(kind);
          setActive(kind);
        }}
        onMouseOut={() => {
          if (hovered() === kind) setHovered(undefined);
        }}
        onMouseUp={event => {
          if (!isPrimaryMouseClick(event)) return;
          event.stopPropagation();
          if (enabled()) choose(kind);
        }}
      >
        <Text bold={isFocused()} inverse={Boolean(isFocused() && !theme.colors)} color={fg()}>
          {theme.colors ? label() : isFocused() ? `[${label()}]` : ` ${label()} `}
        </Text>
      </Box>
    );
  };

  const footerPrimary = (): OpenDialogFooterAction[] => {
    if (props.busy) return [{id: 'busy', title: busyText(), disabled: true}];
    const focused = active();
    return [
      {id: 'cancel', title: cancelText().toLowerCase(), keybind: 'esc', onTrigger: () => choose('cancel')},
      {
        id: focused,
        title: (focused === 'confirm' ? confirmText() : cancelText()).toLowerCase(),
        keybind: 'enter',
        tone: focused === 'confirm' ? (props.confirmTone ?? 'accent') : undefined,
        onTrigger: () => choose(focused),
      },
    ];
  };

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
          isActive={!props.busy}
          onClose={() => choose('cancel')}
        />
      }
      footer={
        <OpenDialogFooter
          width={props.width}
          inset={inset()}
          isActive={!props.busy}
          secondary={[{id: 'switch', title: tr('switch', 'đổi nút'), keybind: '←/→', onTrigger: toggle}]}
          primary={footerPrimary()}
        />
      }
    >
      <Box
        flexDirection="column"
        width="100%"
        minWidth={0}
        paddingTop={1}
        paddingLeft={inset()}
        paddingRight={inset()}
        gap={1}
      >
        <For each={wrapText(safeText(props.message), contentWidth())}>
          {line => <Text color={theme.color('foreground')}>{line}</Text>}
        </For>

        <Show when={(props.details?.length ?? 0) > 0}>
          <Box
            flexDirection="column"
            width="100%"
            minWidth={0}
            paddingLeft={2}
            paddingRight={2}
            paddingTop={1}
            paddingBottom={1}
            backgroundColor={theme.colors ? theme.color('backgroundPanel') : undefined}
          >
            <For each={props.details ?? []}>
              {detail => (
                <For each={wrapText(safeText(detail), Math.max(12, contentWidth() - 4))}>
                  {line => <Text color={theme.color('foregroundMuted')}>{line}</Text>}
                </For>
              )}
            </For>
          </Box>
        </Show>

        {props.children}

        <Show when={!props.busy} fallback={<Text color={ui.color('accent')}>{`… ${safeText(busyText())}`}</Text>}>
          <Box flexDirection="row" gap={2} paddingTop={1}>
            {renderButton('cancel')}
            {renderButton('confirm')}
          </Box>
        </Show>
      </Box>
    </OpenDialogLayout>
  );
}
