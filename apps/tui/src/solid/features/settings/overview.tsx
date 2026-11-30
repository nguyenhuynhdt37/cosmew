/** @jsxImportSource @opentui/solid */
import {For, Show} from 'solid-js';
import type {CosmewClient} from '@cosmew/sdk';
import {compactTokens} from '../../../core/features/usage/logic';
import type {QuotaAccount, SettingsFieldGroup} from '../../../core/features/settings/logic';
import {useTheme} from '../../contexts/theme';
import {Box, safeText, Text, TextLine, truncatePath, useUiTheme} from '../../ui';

export function SettingsFields(props: {groups: SettingsFieldGroup[]; width: number}) {
  const theme = useTheme();
  const labelWidth = (group: SettingsFieldGroup) =>
    Math.min(24, Math.max(19, ...group.fields.map(([label]) => label.length + 2)));
  return (
    <Box flexDirection="column" gap={1}>
      <For each={props.groups}>
        {group => (
          <Box flexDirection="column">
            <TextLine bold color={theme.color('accent')}>
              {group.title}
            </TextLine>
            <For each={group.fields}>
              {([label, value]) => (
                <Box minWidth={0}>
                  <Text preserveWhitespace color={theme.color('foregroundMuted')} flexShrink={0}>
                    {`${label}: `.padEnd(labelWidth(group))}
                  </Text>
                  <Text
                    wrap="wrap"
                    minWidth={0}
                    color={label === 'Sandbox' && value === 'ON' ? theme.color('success') : undefined}
                  >
                    {label === 'Workspace'
                      ? truncatePath(safeText(value), Math.max(4, props.width - labelWidth(group)))
                      : safeText(value)}
                  </Text>
                </Box>
              )}
            </For>
          </Box>
        )}
      </For>
    </Box>
  );
}

function SessionTotals(props: {usage: ReturnType<CosmewClient['usage']>; width: number}) {
  const theme = useTheme();
  const tokens = (value: number | null | undefined) => (value == null ? '—' : compactTokens(value));
  const dollars = (value: number | null | undefined) =>
    value == null ? '—' : value > 0 && value < 0.01 ? '<$0.01' : `$${value.toFixed(2)}`;
  const metrics = () => [
    {label: 'Input tokens', value: tokens(props.usage.inputTokens)},
    {label: 'Output tokens', value: tokens(props.usage.outputTokens)},
    {label: 'API estimate', value: dollars(props.usage.estimatedCostUSD)},
    ...(props.usage.reportedCostUSD == null
      ? []
      : [{label: 'Reported USD', value: dollars(props.usage.reportedCostUSD)}]),
  ];
  const columns = () => (props.width < 62 ? 2 : metrics().length);
  return (
    <Box flexDirection="column">
      <TextLine bold color={theme.color('accent')}>
        Session usage
      </TextLine>
      <Show
        when={props.usage.turns + props.usage.historicalTurns > 0}
        fallback={<TextLine color={theme.color('foregroundMuted')}>No usage yet in this session.</TextLine>}
      >
        <Box flexWrap="wrap" width="100%">
          <For each={metrics()}>
            {metric => (
              <Box width={Math.floor(Math.min(props.width, 92) / columns())} flexDirection="column" flexShrink={0}>
                <TextLine color={theme.color('foregroundMuted')} wrap="truncate-end">
                  {metric.label}
                </TextLine>
                <TextLine bold wrap="truncate-end">
                  {metric.value}
                </TextLine>
              </Box>
            )}
          </For>
        </Box>
      </Show>
    </Box>
  );
}

function QuotaWindow(props: {window: QuotaAccount['windows'][number]; width: number}) {
  const theme = useTheme();
  const ui = useUiTheme();
  const muted = () => theme.color('foregroundMuted');
  const narrow = () => props.width < 76;
  const titleWidth = () => Math.min(36, Math.floor(props.width / 3));
  const barWidth = () => (narrow() ? 8 : 12);
  const percent = () => props.window.percent;
  const filled = () => Math.round((Math.min(100, Math.max(0, percent() ?? 0)) / 100) * barWidth());
  const level = () => theme.color((percent() ?? 0) >= 100 ? 'error' : (percent() ?? 0) >= 80 ? 'warning' : 'accent');
  const reset = () => (props.window.reset ? `Reset ${props.window.reset}` : 'Reset unknown');
  return (
    <Box flexDirection="column" paddingLeft={2}>
      <Box flexDirection={narrow() ? 'column' : 'row'} columnGap={2}>
        <TextLine width={narrow() ? undefined : titleWidth()}>{props.window.title}</TextLine>
        <Box flexGrow={1} minWidth={0} columnGap={1}>
          <Show when={percent() != null}>
            <Text
              preserveWhitespace
              width={barWidth()}
              flexShrink={0}
              color={level()}
              backgroundColor={ui.color('userMessage')}
            >
              {'█'.repeat(filled()) + '░'.repeat(barWidth() - filled())}
            </Text>
          </Show>
          <Text wrap="wrap" minWidth={0} color={props.window.historical ? muted() : undefined}>
            {safeText(props.window.historical ? `Last reported ${props.window.value}` : props.window.value)}
          </Text>
        </Box>
        <Show when={!props.window.historical && (props.window.reset || props.window.percent != null)}>
          <TextLine width={narrow() ? undefined : 23} color={muted()}>
            {reset()}
          </TextLine>
        </Show>
      </Box>
      <TextLine color={muted()}>
        {props.window.historical
          ? [props.window.kind, 'Current quota unknown', props.window.reset && reset()].filter(Boolean).join(' · ')
          : props.window.kind}
      </TextLine>
    </Box>
  );
}

export function UsageOverview(props: {
  accounts: QuotaAccount[];
  summary: ReturnType<CosmewClient['usage']>;
  width: number;
}) {
  const theme = useTheme();
  const muted = () => theme.color('foregroundMuted');
  return (
    <Box flexDirection="column" gap={1}>
      <SessionTotals usage={props.summary} width={props.width} />
      <Box flexDirection="column">
        <TextLine bold color={theme.color('accent')}>
          Provider quota
        </TextLine>
        <Show
          when={props.accounts.length}
          fallback={<TextLine color={muted()}>No connected accounts. Use /login.</TextLine>}
        >
          <For each={props.accounts}>
            {account => (
              <Box flexDirection="column" paddingBottom={account.windows.length ? 1 : 0}>
                <Text preserveWhitespace wrap="wrap">
                  <Text bold>{safeText(account.provider)}</Text>
                  {account.provider === account.alias ? '' : ` / ${safeText(account.alias)}`}
                  {account.status && props.width >= 64 ? (
                    <Text color={muted()}>{` · ${safeText(account.status)}`}</Text>
                  ) : null}
                </Text>
                <Show when={props.width < 64 && account.status}>
                  {status => (
                    <Box paddingLeft={2}>
                      <TextLine color={muted()}>{status()}</TextLine>
                    </Box>
                  )}
                </Show>
                <For each={account.windows}>{window => <QuotaWindow window={window} width={props.width - 2} />}</For>
              </Box>
            )}
          </For>
        </Show>
      </Box>
    </Box>
  );
}
