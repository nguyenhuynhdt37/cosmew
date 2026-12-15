/** @jsxImportSource @opentui/solid */
import {children, For, Show} from 'solid-js';
import type {MouseEvent} from '@opentui/core';
import type {JSX} from '@opentui/solid';
import {useInputEnabled} from '../../contexts/input-scope';
import {useTheme} from '../../contexts/theme';
import {textRoles} from '../tokens/design';
import {markPanelControl} from '../primitives/panel-controls';
import {Box, Text} from '../primitives/primitives';
import {safeText} from '../primitives/text-line';
import {useUiTheme, type UiThemeToken} from '../tokens/ui-theme';

function isPrimaryClick(event: MouseEvent): boolean {
  return event.button === 0 && !event.modifiers?.shift && !event.modifiers?.alt && !event.modifiers?.ctrl;
}

export interface BreadcrumbBarProps {
  backLabel: string;
  onBack: () => void;
  current?: string;
  extra?: JSX.Element;
  isActive?: boolean;
  compact?: boolean;
}

export function BreadcrumbBar(props: BreadcrumbBarProps) {
  const theme = useTheme();
  const ui = useUiTheme();
  const enabled = useInputEnabled(() => props.isActive !== false);
  const resolvedExtra = children(() => props.extra);

  return (
    <Box flexDirection="row" justifyContent="space-between" minWidth={0}>
      <Box flexDirection="row" flexShrink={1} minWidth={0}>
        <Box
          flexShrink={props.current ? 0 : 1}
          minWidth={0}
          onMouseDown={event => {
            if (!isPrimaryClick(event)) return;
            event.stopPropagation();
            if (enabled()) props.onBack();
          }}
        >
          <Text bold color={ui.color('accent')} wrap="truncate-end">
            {`← ${safeText(props.backLabel)}`}
          </Text>
        </Box>
        <Show when={props.current}>
          {current => (
            <Text flexShrink={1} minWidth={0} color={theme.color('foregroundMuted')} wrap="truncate-end">
              {` / ${safeText(current())}`}
            </Text>
          )}
        </Show>
      </Box>
      <Show when={resolvedExtra()}>
        <Box flexShrink={0} paddingLeft={props.compact ? 1 : 2}>
          {resolvedExtra()}
        </Box>
      </Show>
    </Box>
  );
}

export interface ActionPill {
  id: string;
  label: string;
  active?: boolean;
  disabled?: boolean;
  tone?: UiThemeToken;
  hint?: string;
  onTrigger: () => void;
}

export interface PillBarProps {
  items: readonly ActionPill[];
  isActive?: boolean;
  compact?: boolean;
  gap?: number;
  wrap?: boolean;
}

export function PillBar(props: PillBarProps) {
  const theme = useTheme();
  const ui = useUiTheme();
  const enabled = useInputEnabled(() => props.isActive !== false);
  const activeBg = () => ui.readableRule();

  return (
    <Show when={props.items.length > 0}>
      <Box
        flexDirection="row"
        flexWrap={props.wrap !== false ? 'wrap' : 'no-wrap'}
        columnGap={props.gap ?? 1}
        minWidth={0}
      >
        <For each={props.items}>
          {item => {
            const label = () => {
              const base =
                !props.compact && item.hint ? `${safeText(item.label)} (${safeText(item.hint)})` : safeText(item.label);
              if (item.active) return props.compact || !ui.colors ? `[${base}]` : ` ${base} `;
              return props.compact ? base : `[${base}]`;
            };
            const pillColor = () => {
              if (item.active) return ui.colors ? ui.tokens.background : undefined;
              if (item.disabled) return theme.color('foregroundMuted');
              return item.tone ? ui.color(item.tone) : theme.color('foreground');
            };
            return (
              <Box
                flexShrink={0}
                maxWidth="100%"
                minWidth={0}
                onMouseDown={event => {
                  if (!isPrimaryClick(event)) return;
                  event.stopPropagation();
                  if (enabled() && !item.disabled) item.onTrigger();
                }}
              >
                <Text
                  bold={item.active}
                  inverse={Boolean(item.active && !ui.colors)}
                  dimColor={item.disabled}
                  color={pillColor()}
                  backgroundColor={item.active ? activeBg() : undefined}
                  wrap="truncate-end"
                >
                  {label()}
                </Text>
              </Box>
            );
          }}
        </For>
      </Box>
    </Show>
  );
}

export interface FooterActionItem {
  id: string;
  keys?: string;
  label: string;
  disabled?: boolean;
  tone?: UiThemeToken;
  onTrigger?: () => void;
}

export interface ClickableFooterBarProps {
  items: readonly FooterActionItem[];
  isActive?: boolean;
  separator?: string;
  wrap?: boolean;
}

export function ClickableFooterBar(props: ClickableFooterBarProps) {
  const theme = useTheme();
  const ui = useUiTheme();
  const enabled = useInputEnabled(() => props.isActive !== false);
  const hintColor = () => theme.color(textRoles.hint.token);
  const separator = () => safeText(props.separator ?? ' · ');

  return (
    <Show when={props.items.length > 0}>
      <Box ref={markPanelControl} flexDirection="row" flexWrap={props.wrap ? 'wrap' : 'no-wrap'} minWidth={0}>
        <For each={props.items}>
          {(item, at) => {
            const text = () =>
              [item.keys, item.label]
                .filter((part): part is string => Boolean(part))
                .map(safeText)
                .join(' ');
            const itemColor = () => {
              if (item.disabled) return theme.color('foregroundMuted');
              return item.tone ? ui.color(item.tone) : hintColor();
            };
            return (
              <>
                <Show when={at() > 0}>
                  <Text flexShrink={0} color={hintColor()}>
                    {separator()}
                  </Text>
                </Show>
                <Show
                  when={Boolean(item.onTrigger)}
                  fallback={
                    <Text
                      flexShrink={0}
                      maxWidth="100%"
                      minWidth={0}
                      color={itemColor()}
                      dimColor={item.disabled}
                      wrap="truncate-end"
                    >
                      {text()}
                    </Text>
                  }
                >
                  <Box
                    flexShrink={0}
                    maxWidth="100%"
                    minWidth={0}
                    onMouseDown={event => {
                      if (!isPrimaryClick(event)) return;
                      event.stopPropagation();
                      if (enabled() && !item.disabled) item.onTrigger?.();
                    }}
                  >
                    <Text color={itemColor()} dimColor={item.disabled} wrap="truncate-end">
                      {text()}
                    </Text>
                  </Box>
                </Show>
              </>
            );
          }}
        </For>
      </Box>
    </Show>
  );
}
