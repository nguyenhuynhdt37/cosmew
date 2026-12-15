/** @jsxImportSource @opentui/solid */
import {For, Show} from 'solid-js';
import {useInputEnabled} from '../../contexts/input-scope';
import {createKeybindings} from '../../contexts/keymap';
import {useTheme} from '../../contexts/theme';
import {useTranslateText} from '../../contexts/ui-language';
import {Box, Text} from '../primitives/primitives';
import {safeText, TextLine} from '../primitives/text-line';
import {useUiTheme} from '../tokens/ui-theme';
import type {InspectorActionItem, MasterDetailFocusController} from './master-detail-types';

export function MasterDetailKeys(props: {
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
