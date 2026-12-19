/** @jsxImportSource @opentui/solid */
import {For, Show} from 'solid-js';
import type {SessionInterventionStats} from '@cosmew/contracts';
import type {CosmewClient} from '@cosmew/sdk';
import type {QuotaAccount, SettingsFieldGroup} from '../logic';
import {useTheme} from '../../../contexts/theme';
import {Box, Text} from '../../../ui/primitives/primitives';
import {safeText, TextLine} from '../../../ui/primitives/text-line';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {useSettingsCopy} from '../copy';
import {
  useFieldGroupLayout,
  useQuotaWindowModel,
  useSessionTotalsModel,
  useSettingsFieldsLayout,
  useUsageOverviewLayout,
} from '../hooks/use-settings-overview';

function FieldGroupCard(props: {group: SettingsFieldGroup; width: number}) {
  const layout = useFieldGroupLayout(props);

  return (
    <Box flexDirection="column" minWidth={0}>
      <TextLine bold color={layout.theme.color('accent')}>
        {layout.copy(props.group.title)}
      </TextLine>
      <For each={props.group.fields}>
        {([label, value]) => (
          <Box minWidth={0}>
            <Text preserveWhitespace color={layout.theme.color('foregroundMuted')} flexShrink={0}>
              {`${layout.copy(label)}: `.padEnd(layout.labelWidth())}
            </Text>
            <Text
              wrap="wrap"
              minWidth={0}
              color={label === 'Sandbox' && value === 'ON' ? layout.theme.color('success') : undefined}
            >
              {layout.formatValue(label, value)}
            </Text>
          </Box>
        )}
      </For>
    </Box>
  );
}

export function SettingsFields(props: {groups: SettingsFieldGroup[]; width: number; twoColumns?: boolean}) {
  const layout = useSettingsFieldsLayout(props);

  return (
    <Show
      when={layout.useTwoColumns()}
      fallback={
        <Box flexDirection="column" gap={1}>
          <For each={props.groups}>{group => <FieldGroupCard group={group} width={props.width} />}</For>
        </Box>
      }
    >
      <Box flexDirection="row" columnGap={3} width="100%" minWidth={0}>
        <Box flexDirection="column" gap={1} width={layout.leftWidth()} minWidth={0} flexShrink={0}>
          <For each={layout.columns().left}>{group => <FieldGroupCard group={group} width={layout.leftWidth()} />}</For>
        </Box>
        <Box
          flexDirection="column"
          gap={1}
          width={layout.rightWidth()}
          minWidth={0}
          flexShrink={0}
          borderLeft
          borderTop={false}
          borderRight={false}
          borderBottom={false}
          borderStyle="single"
          borderColor={layout.ui.color('dim')}
          paddingLeft={2}
        >
          <For each={layout.columns().right}>
            {group => <FieldGroupCard group={group} width={layout.rightContentWidth()} />}
          </For>
        </Box>
      </Box>
    </Show>
  );
}

function SessionTotals(props: {
  usage: ReturnType<CosmewClient['usage']>;
  interventions?: SessionInterventionStats;
  width: number;
  wide?: boolean;
}) {
  const model = useSessionTotalsModel(props);

  return (
    <Box flexDirection="column">
      <TextLine bold color={model.theme.color('accent')}>
        {model.copy('Session usage')}
      </TextLine>
      <Show
        when={model.hasTurns()}
        fallback={
          <TextLine color={model.theme.color('foregroundMuted')}>
            {model.copy('No usage yet in this session.')}
          </TextLine>
        }
      >
        <Box flexWrap="wrap" width="100%">
          <For each={model.metrics()}>
            {metric => (
              <Box width={Math.floor(model.spanWidth() / model.columns())} flexDirection="column" flexShrink={0}>
                <TextLine color={model.theme.color('foregroundMuted')} wrap="truncate-end">
                  {model.copy(metric.label)}
                </TextLine>
                <TextLine bold wrap="truncate-end">
                  {metric.value}
                </TextLine>
              </Box>
            )}
          </For>
        </Box>
      </Show>
      <Show when={model.interventionsText()}>
        {text => (
          <Text preserveWhitespace wrap="wrap">
            <Text color={model.theme.color('foregroundMuted')}>{`${model.copy('Interventions')}: `}</Text>
            {safeText(text())}
          </Text>
        )}
      </Show>
    </Box>
  );
}

function QuotaWindow(props: {window: QuotaAccount['windows'][number]; width: number}) {
  const q = useQuotaWindowModel(props);

  return (
    <Box flexDirection="column" paddingLeft={2}>
      <Box flexDirection={q.narrow() ? 'column' : 'row'} columnGap={2}>
        <TextLine width={q.narrow() ? undefined : q.titleWidth()}>{props.window.title}</TextLine>
        <Box flexGrow={1} minWidth={0} columnGap={1}>
          <Show when={q.percent() != null}>
            <Text
              preserveWhitespace
              width={q.barWidth()}
              flexShrink={0}
              color={q.level()}
              backgroundColor={q.ui.color('userMessage')}
            >
              {'█'.repeat(q.filled()) + '░'.repeat(q.barWidth() - q.filled())}
            </Text>
          </Show>
          <Text wrap="wrap" minWidth={0} color={props.window.historical ? q.muted() : undefined}>
            {q.valueText()}
          </Text>
        </Box>
        <Show when={!props.window.historical && (props.window.reset || props.window.percent != null)}>
          <TextLine width={q.narrow() ? undefined : 23} color={q.muted()}>
            {q.reset()}
          </TextLine>
        </Show>
      </Box>
      <TextLine color={q.muted()}>{q.metaLine()}</TextLine>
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
  interventions?: SessionInterventionStats;
  width: number;
  fullScreen?: boolean;
}) {
  const layout = useUsageOverviewLayout(props);

  return (
    <Box flexDirection="column" gap={1}>
      <SessionTotals
        usage={props.summary}
        interventions={props.interventions}
        width={props.width}
        wide={layout.wide()}
      />
      <Box flexDirection="column" gap={layout.wide() ? 1 : 0}>
        <TextLine bold color={layout.theme.color('accent')}>
          {layout.copy('Provider quota')}
        </TextLine>
        <Show
          when={props.accounts.length}
          fallback={<TextLine color={layout.muted()}>{layout.copy('No connected accounts. Use /login.')}</TextLine>}
        >
          <Show
            when={layout.splitAccounts()}
            fallback={
              <Box flexDirection="column" gap={layout.wide() ? 1 : 0} minWidth={0}>
                <For each={props.accounts}>
                  {account => <QuotaAccountCard account={account} width={props.width} framed={layout.wide()} />}
                </For>
              </Box>
            }
          >
            <Box flexDirection="row" columnGap={3} width="100%" minWidth={0}>
              <Box flexDirection="column" gap={1} width={layout.accountColWidth()} minWidth={0} flexShrink={0}>
                <For each={layout.accountColumns().left}>
                  {account => <QuotaAccountCard account={account} width={layout.accountColWidth()} framed />}
                </For>
              </Box>
              <Box flexDirection="column" gap={1} width={layout.accountColWidth()} minWidth={0} flexShrink={0}>
                <For each={layout.accountColumns().right}>
                  {account => <QuotaAccountCard account={account} width={layout.accountColWidth()} framed />}
                </For>
              </Box>
            </Box>
          </Show>
        </Show>
      </Box>
    </Box>
  );
}
