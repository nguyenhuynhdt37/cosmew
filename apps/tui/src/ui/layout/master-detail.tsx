/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createSignal, For, Show, type Accessor} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {useInputEnabled} from '../../contexts/input-scope';
import {createKeybindings} from '../../contexts/keymap';
import {useTheme} from '../../contexts/theme';
import {useTranslateText} from '../../contexts/ui-language';
import {useDialogFullScreen} from '../dialog/dialog-layout';
import {Box, Text} from '../primitives/primitives';
import {safeText, TextLine} from '../primitives/text-line';
import {useUiTheme, type UiThemeToken} from '../tokens/ui-theme';

export const MASTER_DETAIL_MIN_WIDTH = 84;
export const MASTER_DETAIL_MIN_ROWS = 18;

export function canSplitMasterDetail(
  width: number,
  rows?: number,
  minWidth = MASTER_DETAIL_MIN_WIDTH,
  minRows = MASTER_DETAIL_MIN_ROWS,
): boolean {
  return width >= minWidth && (rows === undefined || rows >= minRows);
}

export interface InspectorActionItem {
  id: string;
  label: string;
  hint?: string;
  tone?: UiThemeToken;
  disabled?: boolean;
  onTrigger: () => void;
}

export interface MasterDetailFocusController {
  detailFocused: Accessor<boolean>;
  actionCursor: Accessor<number>;
  setDetailFocused: (focused: boolean) => void;
  setActionCursor: (index: number) => void;
  focusDetail: (initialCursor?: number) => void;
  focusMaster: () => void;
  invokeAction: (index: number) => void;
}

export function useMasterDetailFocus(options: {
  enabled: Accessor<boolean>;
  actions: Accessor<readonly InspectorActionItem[]>;
  isInputBusy?: Accessor<boolean>;
}): MasterDetailFocusController {
  const [detailFocused, setDetailFocusedSignal] = createSignal(false);
  const [actionCursor, setActionCursorSignal] = createSignal(0);

  const setDetailFocused = (focused: boolean) => {
    setDetailFocusedSignal(focused);
  };
  const setActionCursor = (index: number) => {
    const max = Math.max(0, options.actions().length - 1);
    setActionCursorSignal(Math.max(0, Math.min(max, index)));
  };
  const focusDetail = (initialCursor = 0) => {
    if (!options.enabled() || options.actions().length === 0 || options.isInputBusy?.()) return;
    setActionCursor(initialCursor);
    setDetailFocusedSignal(true);
  };
  const focusMaster = () => {
    setDetailFocusedSignal(false);
  };
  const invokeAction = (index: number) => {
    if (!options.enabled() || options.isInputBusy?.()) return;
    const item = options.actions()[index];
    if (!item || item.disabled) return;
    setActionCursor(index);
    setDetailFocusedSignal(true);
    item.onTrigger();
  };

  createEffect(() => {
    const count = options.actions().length;
    if (!options.enabled() || count === 0) {
      setDetailFocusedSignal(false);
      setActionCursorSignal(0);
      return;
    }
    setActionCursorSignal(current => Math.min(current, count - 1));
  });

  return {
    detailFocused,
    actionCursor,
    setDetailFocused,
    setActionCursor,
    focusDetail,
    focusMaster,
    invokeAction,
  };
}

function MasterDetailKeys(props: {
  enabled: boolean;
  arrowFocus: boolean;
  focus: MasterDetailFocusController;
  actions: readonly InspectorActionItem[];
  onTriggerDefault?: () => void;
}) {
  const stepAction = (delta: number) => {
    const count = props.actions.length;
    if (!count) return;
    props.focus.setActionCursor(Math.max(0, Math.min(count - 1, props.focus.actionCursor() + delta)));
  };

  createKeybindings(
    {
      Select: {
        'select:previous': stroke => {
          if (stroke.key === 'j' || stroke.key === 'k') return false;
          stepAction(-1);
        },
        'select:next': stroke => {
          if (stroke.key === 'j' || stroke.key === 'k') return false;
          stepAction(1);
        },
        'select:accept': () => {
          const item = props.actions[props.focus.actionCursor()];
          if (item && !item.disabled) item.onTrigger();
        },
        'select:cancel': () => {
          props.focus.focusMaster();
        },
      },
    },
    {isActive: () => props.enabled && props.focus.detailFocused()},
  );

  createKeybindings(
    {},
    {
      isActive: () => props.enabled,
      onKey: (_input, key, stroke) => {
        if (key.eventType === 'release' || key.ctrl || key.super) return;
        const alt = Boolean(stroke?.alt || key.meta);
        const canEnterWithRight = (props.arrowFocus && !alt) || alt;
        if (!props.focus.detailFocused()) {
          if (key.rightArrow && canEnterWithRight && props.actions.length > 0) {
            props.focus.focusDetail(0);
            return true;
          }
          if (!props.arrowFocus && alt && key.return && props.onTriggerDefault) {
            props.onTriggerDefault();
            return true;
          }
          return;
        }
        if (key.leftArrow && ((props.arrowFocus && !alt) || alt)) {
          props.focus.focusMaster();
          return true;
        }
      },
    },
  );

  return null;
}

export interface MasterDetailPaneProps {
  width: number;
  rows?: number;
  fillHeight?: boolean;
  minSplitWidth?: number;
  minSplitRows?: number;
  masterRatio?: number;
  masterMin?: number;
  masterMax?: number;
  detailFocused?: boolean;
  arrowFocus?: boolean;
  focus?: MasterDetailFocusController;
  actions?: readonly InspectorActionItem[];
  onFocusMaster?: () => void;
  onFocusDetail?: () => void;
  master: (masterWidth: number, split: boolean) => JSX.Element;
  detail: (detailWidth: number) => JSX.Element;
  compactDetail?: (fullWidth: number) => JSX.Element;
}

/** Responsive two-column studio layout with optional interactive focus control. */
export function MasterDetailPane(props: MasterDetailPaneProps) {
  const ui = useUiTheme();
  const fullScreen = useDialogFullScreen();
  const expandHeight = () => props.fillHeight ?? fullScreen();
  const split = createMemo(() =>
    canSplitMasterDetail(
      props.width,
      props.rows,
      props.minSplitWidth ?? MASTER_DETAIL_MIN_WIDTH,
      props.minSplitRows ?? MASTER_DETAIL_MIN_ROWS,
    ),
  );
  const masterWidth = createMemo(() =>
    Math.max(
      props.masterMin ?? 32,
      Math.min(props.masterMax ?? 54, Math.floor(props.width * (props.masterRatio ?? 0.44))),
    ),
  );
  const detailBoxWidth = createMemo(() => Math.max(20, props.width - masterWidth() - 1));
  const detailContentWidth = createMemo(() => Math.max(16, detailBoxWidth() - 4));
  const detailFocused = () => props.detailFocused ?? props.focus?.detailFocused() ?? false;
  const focusEnabled = () => Boolean(split() && props.focus && (props.actions?.length ?? 0) > 0);

  return (
    <>
      <Show
        when={split()}
        fallback={
          <Box flexDirection="column" width="100%" minWidth={0}>
            {props.master(props.width, false)}
            {props.compactDetail?.(props.width)}
          </Box>
        }
      >
        <Box
          flexDirection="row"
          columnGap={1}
          width="100%"
          minWidth={0}
          flexGrow={expandHeight() ? 1 : undefined}
          minHeight={expandHeight() ? 0 : undefined}
        >
          <Box
            flexDirection="column"
            width={masterWidth()}
            minWidth={0}
            minHeight={expandHeight() ? 0 : undefined}
            flexShrink={0}
            onMouseDown={() => {
              (props.onFocusMaster ?? props.focus?.focusMaster)?.();
            }}
          >
            {props.master(masterWidth(), true)}
          </Box>
          <Box
            flexDirection="column"
            width={detailBoxWidth()}
            minWidth={0}
            minHeight={expandHeight() ? 0 : undefined}
            flexGrow={1}
            paddingLeft={2}
            paddingRight={1}
            borderLeft
            borderStyle="single"
            borderColor={detailFocused() ? ui.color('selected') : ui.color('dim')}
            onMouseDown={() => {
              if (props.onFocusDetail) props.onFocusDetail();
              else props.focus?.focusDetail(0);
            }}
          >
            {props.detail(detailContentWidth())}
          </Box>
        </Box>
      </Show>
      <Show when={props.focus}>
        {controller => (
          <MasterDetailKeys
            enabled={focusEnabled()}
            arrowFocus={props.arrowFocus ?? true}
            focus={controller()}
            actions={props.actions ?? []}
          />
        )}
      </Show>
    </>
  );
}

export function InspectorActions(props: {
  actions: readonly InspectorActionItem[];
  focused: boolean;
  cursor: number;
  onInvoke: (index: number) => void;
  title?: string;
  arrowHint?: boolean;
}) {
  const theme = useTheme();
  const ui = useUiTheme();
  const enabled = useInputEnabled();
  const tr = useTranslateText();

  return (
    <Show when={props.actions.length > 0}>
      <Box flexDirection="column" minWidth={0} marginTop={1}>
        <TextLine color={theme.color('foregroundMuted')}>
          {props.title ??
            (props.arrowHint === false
              ? tr('Actions (click or Alt+→):', 'Thao tác (nhấp hoặc Alt+→):')
              : tr('Actions (click or → then Enter):', 'Thao tác (nhấp hoặc nhấn → rồi Enter):'))}
        </TextLine>
        <For each={props.actions}>
          {(action, at) => {
            const highlighted = () => props.focused && props.cursor === at();
            return (
              <Box
                minWidth={0}
                onMouseDown={event => {
                  event.stopPropagation();
                  if (enabled() && !action.disabled) props.onInvoke(at());
                }}
              >
                <Text
                  bold={highlighted()}
                  dimColor={action.disabled}
                  color={
                    action.disabled
                      ? theme.color('foregroundMuted')
                      : highlighted()
                        ? ui.color('selected')
                        : action.tone
                          ? ui.color(action.tone)
                          : undefined
                  }
                  wrap="truncate-end"
                >
                  {`${highlighted() ? '❯ ' : '  '}${safeText(action.label)}${action.hint ? ` (${safeText(action.hint)})` : ''}`}
                </Text>
              </Box>
            );
          }}
        </For>
      </Box>
    </Show>
  );
}
