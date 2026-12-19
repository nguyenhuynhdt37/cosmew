import {createMemo} from 'solid-js';
import type {SessionInterventionStats} from '@cosmew/contracts';
import type {CosmewClient} from '@cosmew/sdk';
import {compactTokens, formatInterventions, hasInterventions} from '../../usage/logic';
import type {QuotaAccount, SettingsFieldGroup} from '../logic';
import {useTheme} from '../../../contexts/theme';
import {safeText, truncatePath} from '../../../ui/primitives/text-line';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {useSettingsCopy} from '../copy';

const VERBATIM_FIELD_LABELS = new Set([
  'Provider',
  'Account',
  'Model',
  'Session ID',
  'Settings diagnostics',
  'Interventions',
]);

export function distributeFieldGroups(groups: readonly SettingsFieldGroup[]): {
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

export function useFieldGroupLayout(props: {group: SettingsFieldGroup; width: number}) {
  const theme = useTheme();
  const copy = useSettingsCopy();
  const labelWidth = createMemo(() =>
    Math.min(24, Math.max(19, ...props.group.fields.map(([label]) => copy(label).length + 2))),
  );
  const formatValue = (label: string, value: string) =>
    label === 'Workspace'
      ? truncatePath(safeText(value), Math.max(4, props.width - labelWidth()))
      : safeText(VERBATIM_FIELD_LABELS.has(label) ? value : copy(value));

  return {theme, copy, labelWidth, formatValue};
}

export function useSettingsFieldsLayout(props: {groups: SettingsFieldGroup[]; width: number; twoColumns?: boolean}) {
  const ui = useUiTheme();
  const useTwoColumns = createMemo(() => Boolean(props.twoColumns && props.groups.length >= 2 && props.width >= 60));
  const columns = createMemo(() => distributeFieldGroups(props.groups));
  const leftWidth = createMemo(() => Math.max(20, Math.floor((props.width - 3) / 2)));
  const rightWidth = createMemo(() => Math.max(20, props.width - leftWidth() - 3));
  const rightContentWidth = createMemo(() => Math.max(16, rightWidth() - 3));

  return {ui, useTwoColumns, columns, leftWidth, rightWidth, rightContentWidth};
}

export function useSessionTotalsModel(props: {
  usage: ReturnType<CosmewClient['usage']>;
  interventions?: SessionInterventionStats;
  width: number;
  wide?: boolean;
}) {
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
  const hasTurns = () => props.usage.turns + props.usage.historicalTurns > 0;
  const interventionsText = () =>
    props.interventions && (hasTurns() || hasInterventions(props.interventions))
      ? formatInterventions(props.interventions)
      : undefined;

  return {theme, copy, metrics, columns, spanWidth, hasTurns, interventionsText};
}

export function useQuotaWindowModel(props: {window: QuotaAccount['windows'][number]; width: number}) {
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
  const valueText = () =>
    safeText(props.window.historical ? `${copy('Last reported')} ${props.window.value}` : props.window.value);
  const metaLine = () =>
    props.window.historical
      ? [props.window.kind, copy('Current quota unknown'), props.window.reset && reset()].filter(Boolean).join(' · ')
      : props.window.kind;

  return {theme, copy, ui, muted, narrow, titleWidth, barWidth, percent, filled, level, reset, valueText, metaLine};
}

export function useUsageOverviewLayout(props: {accounts: QuotaAccount[]; width: number; fullScreen?: boolean}) {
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

  return {theme, copy, muted, wide, splitAccounts, accountColWidth, accountColumns};
}
