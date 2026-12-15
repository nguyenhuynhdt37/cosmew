/** @jsxImportSource @opentui/solid */
import {For, Show} from 'solid-js';
import {Box, Text} from '../primitives/primitives';
import {useInputEnabled} from '../../contexts/input-scope';
import {useUiTheme} from '../tokens/ui-theme';
import {safeText} from '../primitives/text-line';
export interface PanelTabsProps {
  title?: string;
  tabs: readonly string[];
  selected: string;
  onSelect?: (tab: string) => void;
  onClose?: () => void;
  isActive?: boolean;
  compact?: boolean;
  labels?: Readonly<Record<string, string>>;
  badges?: Readonly<Record<string, string | undefined>>;
}
export function PanelTabs(props: PanelTabsProps) {
  const ui = useUiTheme();
  const enabled = useInputEnabled(() => props.isActive !== false);
  const tabAccent = () => ui.readableRule();
  return (
    <Box flexDirection="row" justifyContent="space-between" minWidth={0}>
      <Box flexWrap="wrap" flexShrink={1} minWidth={0}>
        {props.title ? (
          <Text bold color={tabAccent()}>
            {safeText(props.title)}
          </Text>
        ) : null}
        <For each={props.tabs}>
          {(tab, at) => (
            <Box
              marginLeft={props.title || at() ? 1 : 0}
              onMouseDown={() => {
                if (enabled()) props.onSelect?.(tab);
              }}
            >
              <Text
                bold={tab === props.selected}
                inverse={tab === props.selected && !ui.colors}
                color={tab === props.selected ? (ui.colors ? ui.tokens.background : undefined) : undefined}
                backgroundColor={tab === props.selected ? tabAccent() : undefined}
              >
                {(() => {
                  const base = props.compact ? (props.labels?.[tab] ?? tab) : tab;
                  const badge = props.badges?.[tab];
                  const text = safeText(badge ? `${base} ${badge}` : base);
                  if (tab === props.selected && (props.compact || !ui.colors)) return `[${text}]`;
                  return props.compact ? text : ` ${text} `;
                })()}
              </Text>
            </Box>
          )}
        </For>
      </Box>
      <Show when={props.onClose}>
        <Box
          flexShrink={0}
          paddingLeft={1}
          onMouseDown={() => {
            if (enabled()) props.onClose?.();
          }}
        >
          <Text color={ui.color('dim')}>✕ Esc</Text>
        </Box>
      </Show>
    </Box>
  );
}
