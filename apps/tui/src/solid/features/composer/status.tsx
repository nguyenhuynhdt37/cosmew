/** @jsxImportSource @opentui/solid */
import {For, Match, Show, Switch} from 'solid-js';
import {CONTEXT_COMPACTION_FRACTION, type PermissionMode} from '@cosmew/contracts';
import {textWidth} from '../../../input/text';
import {
  contextCells,
  contextLeft,
  footerSuffix,
  formatTokens,
  modeLine,
  modeParts,
  shortcutWidths,
} from '../../../ink/features/status';
import {useTheme} from '../../contexts/theme';
import {Box, Text, TextLine, useUiTheme} from '../../ui';

export {contextCells, contextLeft, footerSuffix, formatTokens, modeLine, modeParts, shortcutWidths};

export interface ComposerFooterProps {
  mode: PermissionMode;
  /** `!` shell prompt: the footer says so instead of showing the permission mode. */
  bash?: boolean;
  busy?: boolean;
  agents?: number;
  shells?: number;
  message?: string;
  remaining?: number | null;
  context?: {usedTokens: number; modelLimitTokens: number | null};
  transcriptHint?: string;
  shortcuts?: readonly (readonly string[])[];
  width: number;
}

export function ComposerFooter(props: ComposerFooterProps) {
  const ui = useUiTheme();
  const theme = useTheme();
  const contentWidth = () => Math.max(1, props.width - 2);
  const widths = () => shortcutWidths(contentWidth());
  const modeInfo = () => modeParts(props.mode);
  const labelColor = () =>
    props.mode === 'bypassPermissions'
      ? ui.color('bypass')
      : props.mode === 'plan'
        ? ui.color('planMode')
        : props.mode === 'acceptEdits'
          ? theme.color('warning')
          : ui.color('dim');
  const details = () => {
    const suffix = footerSuffix({busy: props.busy, agents: props.agents, shells: props.shells});
    if (props.transcriptHint) suffix.push(props.transcriptHint);
    return modeInfo().hint + suffix.map(part => ` · ${part}`).join('');
  };
  const meterState = () => {
    const ctx = props.context;
    const modelLimit = ctx?.modelLimitTokens;
    const percent = ctx && modelLimit ? (ctx.usedTokens / modelLimit) * 100 : null;
    const ratio = ctx ? `~${formatTokens(ctx.usedTokens)}/${formatTokens(modelLimit)}` : '';
    const fullMeter =
      percent == null ? `Context ${ratio}` : `Context [${contextCells(percent)}] ${ratio} · ${Math.round(percent)}%`;
    const available = contentWidth() - 3 - textWidth(modeInfo().label + details());
    const meter = [fullMeter, `Ctx ${ratio}`, ratio].find(text => textWidth(text) <= available) ?? ratio;
    const stacked = !!ctx && textWidth(modeInfo().label + ratio) > contentWidth() - 3;
    const meterColor =
      percent != null && percent >= 100
        ? theme.color('error')
        : percent != null && percent >= CONTEXT_COMPACTION_FRACTION * 100
          ? theme.color('warning')
          : ui.color('dim');
    return {meter, stacked, meterColor};
  };

  return (
    <Switch
      fallback={
        <Box
          paddingLeft={2}
          paddingRight={props.context ? 2 : 0}
          width={props.width}
          flexDirection={meterState().stacked ? 'column' : 'row'}
        >
          <Box flexGrow={1} minWidth={0}>
            <Text wrap="truncate-end" flexGrow={1} minWidth={0}>
              <Text color={labelColor()}>{modeInfo().label}</Text>
              <Text color={ui.color('dim')}>{details()}</Text>
            </Text>
          </Box>
          <Show when={props.context}>
            <Box
              paddingLeft={meterState().stacked ? 0 : 1}
              flexShrink={0}
              width={Math.min(contentWidth(), textWidth(meterState().meter)) + (meterState().stacked ? 0 : 1)}
              alignSelf={meterState().stacked ? 'flex-end' : undefined}
            >
              <Text color={meterState().meterColor} wrap="truncate-end">
                {meterState().meter}
              </Text>
            </Box>
          </Show>
        </Box>
      }
    >
      <Match when={props.shortcuts}>
        {columns => (
          <Box width={props.width} paddingLeft={2}>
            <For each={columns()}>
              {(column, index) => (
                <Box width={widths()[index()] ?? 0} flexDirection="column" minWidth={0}>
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
        )}
      </Match>
      <Match when={props.message}>
        {message => (
          <Box paddingLeft={2} width={props.width}>
            <TextLine width={contentWidth()}>{message()}</TextLine>
          </Box>
        )}
      </Match>
      <Match when={props.remaining != null && !props.context}>
        <Box width={props.width} paddingLeft={2} justifyContent="flex-end">
          <Text color={ui.color('dim')}>{`Context left until auto-compact: ${props.remaining}%`}</Text>
        </Box>
      </Match>
      <Match when={props.bash}>
        <Box paddingLeft={2} width={props.width}>
          <TextLine width={contentWidth()} color={ui.color('bashMode')}>
            ! for shell mode
          </TextLine>
        </Box>
      </Match>
    </Switch>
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
