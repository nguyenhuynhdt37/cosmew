/** @jsxImportSource @opentui/solid */
import {createMemo, For, Show} from 'solid-js';
import type {CosmewClient} from '@cosmew/sdk';
import {compactTokens} from '../usage/logic';
import type {QuotaAccount, SettingsFieldGroup} from './logic';
import {useTheme} from '../../contexts/theme';
import {Box, Text} from '../../ui/primitives/primitives';
import {safeText, TextLine, truncatePath} from '../../ui/primitives/text-line';
import {useUiTheme} from '../../ui/tokens/ui-theme';
import {useSettingsCopy} from './copy';

function distributeFieldGroups(groups: readonly SettingsFieldGroup[]): {
  left: SettingsFieldGroup[];
  right: SettingsFieldGroup[];
} {
  const left: SettingsFieldGroup[] = [];
  const right: SettingsFieldGroup[] = [];
  let leftWeight = 0;
  let rightWeight = 0;
  for (const group of groups) {
    const weight = group.fields.length + 2;
    if (leftWeight <= rightWeight) {
      left.push(group);
      leftWeight += weight;
    } else {
      right.push(group);
      rightWeight += weight;
    }
  }
  return {left, right};
}

function FieldGroupCard(props: {group: SettingsFieldGroup; width: number}) {
  const theme = useTheme();
  const copy = useSettingsCopy();
  const labelWidth = createMemo(() =>
    Math.min(24, Math.max(19, ...props.group.fields.map(([label]) => copy(label).length + 2))),
  );
  return (
    <Box flexDirection="column" minWidth={0}>
      <TextLine bold color={theme.color('accent')}>
        {copy(props.group.title)}
      </TextLine>
      <For each={props.group.fields}>
        {([label, value]) => (
          <Box minWidth={0}>
            <Text preserveWhitespace color={theme.color('foregroundMuted')} flexShrink={0}>
              {`${copy(label)}: `.padEnd(labelWidth())}
            </Text>
            <Text
              wrap="wrap"
              minWidth={0}
              color={label === 'Sandbox' && value === 'ON' ? theme.color('success') : undefined}
            >
              {label === 'Workspace'
                ? truncatePath(safeText(value), Math.max(4, props.width - labelWidth()))
                : safeText(
                    ['Provider', 'Account', 'Model', 'Session ID', 'Settings diagnostics'].includes(label)
                      ? value
                      : copy(value),
                  )}
            </Text>
          </Box>
        )}
      </For>
    </Box>
  );
}

export function SettingsFields(props: {groups: SettingsFieldGroup[]; width: number; twoColumns?: boolean}) {
  const ui = useUiTheme();
  const useTwoColumns = createMemo(() => Boolean(props.twoColumns && props.groups.length >= 2 && props.width >= 60));
  const columns = createMemo(() => distributeFieldGroups(props.groups));
  const leftWidth = createMemo(() => Math.max(20, Math.floor((props.width - 3) / 2)));
  const rightWidth = createMemo(() => Math.max(20, props.width - leftWidth() - 3));
  const rightContentWidth = createMemo(() => Math.max(16, rightWidth() - 3));

  return (
    <Show
      when={useTwoColumns()}
      fallback={
        <Box flexDirection="column" gap={1}>
          <For each={props.groups}>{group => <FieldGroupCard group={group} width={props.width} />}</For>
        </Box>
      }
    >
      <Box flexDirection="row" columnGap={3} width="100%" minWidth={0}>
        <Box flexDirection="column" gap={1} width={leftWidth()} minWidth={0} flexShrink={0}>
          <For each={columns().left}>{group => <FieldGroupCard group={group} width={leftWidth()} />}</For>
        </Box>
        <Box
          flexDirection="column"
          gap={1}
          width={rightWidth()}
          minWidth={0}
          flexShrink={0}
          borderLeft
          borderTop={false}
          borderRight={false}
          borderBottom={false}
          borderStyle="single"
          borderColor={ui.color('dim')}
          paddingLeft={2}
        >
          <For each={columns().right}>{group => <FieldGroupCard group={group} width={rightContentWidth()} />}</For>
        </Box>
      </Box>
    </Show>
  );
}

function SessionTotals(props: {usage: ReturnType<CosmewClient['usage']>; width: number; wide?: boolean}) {
  const theme = useTheme();
  const copy = useSettingsCopy();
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
  const spanWidth = () => (props.wide ? Math.min(props.width, 132) : Math.min(props.width, 92));
  return (
    <Box flexDirection="column">
      <TextLine bold color={theme.color('accent')}>
        {copy('Session usage')}
      </TextLine>
      <Show
        when={props.usage.turns + props.usage.historicalTurns > 0}
        fallback={<TextLine color={theme.color('foregroundMuted')}>{copy('No usage yet in this session.')}</TextLine>}
      >
        <Box flexWrap="wrap" width="100%">
          <For each={metrics()}>
            {metric => (
              <Box width={Math.floor(spanWidth() / columns())} flexDirection="column" flexShrink={0}>
                <TextLine color={theme.color('foregroundMuted')} wrap="truncate-end">
                  {copy(metric.label)}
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
  const copy = useSettingsCopy();
  const ui = useUiTheme();
  const muted = () => theme.color('foregroundMuted');
  const narrow = () => props.width < 76;
  const titleWidth = () => Math.min(36, Math.floor(props.width / 3));
  const barWidth = () => (narrow() ? 8 : props.width >= 96 ? 16 : 12);
  const percent = () => props.window.percent;
  const filled = () => Math.round((Math.min(100, Math.max(0, percent() ?? 0)) / 100) * barWidth());
  const level = () => theme.color((percent() ?? 0) >= 100 ? 'error' : (percent() ?? 0) >= 80 ? 'warning' : 'accent');
  const reset = () => (props.window.reset ? `${copy('Reset')} ${props.window.reset}` : copy('Reset unknown'));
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
            {safeText(props.window.historical ? `${copy('Last reported')} ${props.window.value}` : props.window.value)}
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
          ? [props.window.kind, copy('Current quota unknown'), props.window.reset && reset()]
              .filter(Boolean)
              .join(' · ')
          : props.window.kind}
      </TextLine>
    </Box>
  );
}

function QuotaAccountCard(props: {account: QuotaAccount; width: number; framed: boolean}) {
  const theme = useTheme();
  const copy = useSettingsCopy();
  const ui = useUiTheme();
  const muted = () => theme.color('foregroundMuted');
  const windowWidth = () => Math.max(20, props.width - (props.framed ? 5 : 2));
  return (
    <Box
      flexDirection="column"
      minWidth={0}
      paddingBottom={!props.framed && props.account.windows.length ? 1 : 0}
      borderLeft={props.framed}
      borderTop={false}
      borderRight={false}
      borderBottom={false}
      borderStyle={props.framed ? 'single' : undefined}
      borderColor={props.framed ? ui.color(props.account.windows.length ? 'accent' : 'dim') : undefined}
      paddingLeft={props.framed ? 2 : 0}
    >
      <Text preserveWhitespace wrap="wrap">
        <Text bold>{safeText(props.account.provider)}</Text>
        {props.account.provider === props.account.alias ? '' : ` / ${safeText(props.account.alias)}`}
        {props.account.status && props.width >= 64 ? (
          <Text color={muted()}>{` · ${safeText(copy(props.account.status))}`}</Text>
        ) : null}
      </Text>
      <Show when={props.width < 64 && props.account.status}>
        {status => (
          <Box paddingLeft={2}>
            <TextLine color={muted()}>{copy(status())}</TextLine>
          </Box>
        )}
      </Show>
      <For each={props.account.windows}>{window => <QuotaWindow window={window} width={windowWidth()} />}</For>
    </Box>
  );
}

export function UsageOverview(props: {
  accounts: QuotaAccount[];
  summary: ReturnType<CosmewClient['usage']>;
  width: number;
  fullScreen?: boolean;
}) {
  const theme = useTheme();
  const copy = useSettingsCopy();
  const muted = () => theme.color('foregroundMuted');
  const wide = createMemo(() => props.width >= 96 && (Boolean(props.fullScreen) || props.accounts.length >= 2));
  const splitAccounts = createMemo(() => wide() && props.accounts.length >= 2 && props.width >= 156);
  const accountColWidth = createMemo(() => Math.max(32, Math.floor((props.width - 3) / 2)));
  const accountColumns = createMemo(() => {
    const left: QuotaAccount[] = [];
    const right: QuotaAccount[] = [];
    props.accounts.forEach((account, index) => {
      if (index % 2 === 0) left.push(account);
      else right.push(account);
    });
    return {left, right};
  });

  return (
    <Box flexDirection="column" gap={1}>
      <SessionTotals usage={props.summary} width={props.width} wide={wide()} />
      <Box flexDirection="column" gap={wide() ? 1 : 0}>
        <TextLine bold color={theme.color('accent')}>
          {copy('Provider quota')}
        </TextLine>
        <Show
          when={props.accounts.length}
          fallback={<TextLine color={muted()}>{copy('No connected accounts. Use /login.')}</TextLine>}
        >
          <Show
            when={splitAccounts()}
            fallback={
              <Box flexDirection="column" gap={wide() ? 1 : 0} minWidth={0}>
                <For each={props.accounts}>
                  {account => <QuotaAccountCard account={account} width={props.width} framed={wide()} />}
                </For>
              </Box>
            }
          >
            <Box flexDirection="row" columnGap={3} width="100%" minWidth={0}>
              <Box flexDirection="column" gap={1} width={accountColWidth()} minWidth={0} flexShrink={0}>
                <For each={accountColumns().left}>
                  {account => <QuotaAccountCard account={account} width={accountColWidth()} framed />}
                </For>
              </Box>
              <Box flexDirection="column" gap={1} width={accountColWidth()} minWidth={0} flexShrink={0}>
                <For each={accountColumns().right}>
                  {account => <QuotaAccountCard account={account} width={accountColWidth()} framed />}
                </For>
              </Box>
            </Box>
          </Show>
        </Show>
      </Box>
    </Box>
  );
}
