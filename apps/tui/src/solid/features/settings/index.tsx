/** @jsxImportSource @opentui/solid */
import {useWorkspaceReportClient} from '../../hooks/workspace-report';
import {callClient} from '../../hooks/client-call';
import {useOverlay} from '../../contexts/overlay';
import {ThemesDialog} from '../themes';
import {SandboxDialog} from '../sandbox';
import {createEffect, createMemo, createSignal, onCleanup} from 'solid-js';
import {Box, Text} from '../../ui';
import {useClient} from '../../contexts/client';
import {createKeybindings as useKeybindings} from '../../contexts/keymap';
const useTextInput = (handler: NonNullable<import('../../contexts/keymap').KeybindingOptions['onKey']>) =>
  useKeybindings(
    {},
    {
      onKey: handler,
    },
  );
import {useTheme} from '../../contexts/theme';
import {useTerminalSize} from '../../contexts/terminal-size';
import {KeyHint, ListPicker, Panel, safeText, TextLine, truncatePath, useUiTheme} from '../../ui';
import {PanelTabs} from '../../ui/panel-tabs';
import {useDialogRefresh, useDialogSize, useDialogTask, type DialogProps} from '../picker';
import {reportRows, usageSummaryRows} from '../../../core/features/usage/logic';
import {
  configurationRows,
  SETTINGS_SECTIONS,
  SETTINGS_TABS,
  clampStep,
  statusFields,
  statsFields,
  usageMeters,
  type SettingsSection,
  type SettingsTab,
  type ConfigurationAction,
} from '../../../core/features/settings/logic';
export {configurationRows, SETTINGS_SECTIONS, settingsRows, clampStep} from '../../../core/features/settings/logic';
export interface SettingsDialogProps extends DialogProps {
  onNavigate?: (action: ConfigurationAction) => void;
  isStreaming?: boolean;
  /** Kept for the host: every section is one searchable list now (spec 7). */
  initialSection?: SettingsSection;
  onSectionChange?: (section: SettingsSection) => void;
  /** Tab shown first: `/config` Config, `/status` Status, `/usage` Usage, `/cost` Stats. */
  initialTab?: SettingsTab;
}
export function SettingsDialog(input: SettingsDialogProps) {
  const props = input;
  const onNavigate = (action: ConfigurationAction) => input.onNavigate?.(action);
  const initialTab = input.initialTab ?? 'Config';
  const client = useClient();
  const reportClient = useWorkspaceReportClient();
  const router = useOverlay();
  const theme = useTheme();
  const engine = theme.engine;
  const color = theme.color;
  const ui = useUiTheme();
  const terminal = useTerminalSize();
  const size = useDialogSize(props);
  const {refresh, revision} = useDialogRefresh();
  const task = useDialogTask();
  const [tab, setTab] = createSignal<SettingsTab>(initialTab);
  const [focus, setFocus] = createSignal<'tabs' | 'list'>(initialTab === 'Config' ? 'list' : 'tabs');
  const [cursor, setCursor] = createSignal(0);
  const [scope, setScope] = createSignal<'global' | 'project'>('global');
  const [details, setDetails] = createSignal(false);
  const [offset, setOffset] = createSignal(0);
  const quotaRequest: {
    current: AbortController | null;
  } = {
    current: null,
  };
  const refreshQuota = () => {
    if (quotaRequest.current) return;
    const abort = new AbortController();
    quotaRequest.current = abort;
    void client
      .refreshLimits(abort.signal)
      .catch(() => {})
      .finally(() => {
        if (quotaRequest.current === abort) quotaRequest.current = null;
        if (!abort.signal.aborted) refresh();
      });
  };
  onCleanup(() => {
    quotaRequest.current?.abort();
    quotaRequest.current = null;
  });
  createEffect(() => {
    if (tab() === 'Usage') refreshQuota();
  });
  createEffect(() => {
    if (tab() !== 'Usage') return;
    const timer = setInterval(refresh, 30_000);
    onCleanup(() => clearInterval(timer));
  });
  const switchTab = (delta: number) => {
    const next = SETTINGS_TABS[(SETTINGS_TABS.indexOf(tab()) + delta + SETTINGS_TABS.length) % SETTINGS_TABS.length]!;
    setTab(next);
    setFocus('tabs');
    setDetails(false);
    setOffset(0);
  };
  useTextInput((input, key) => {
    if (key.eventType === 'release') return;
    if (key.ctrl && input === 'g') setScope(s => (s === 'global' ? 'project' : 'global'));
    else if (!key.ctrl && !key.meta && input.toLowerCase() === 'd' && (tab() === 'Status' || tab() === 'Usage')) {
      setDetails(v => !v);
      setOffset(0);
    } else if (!key.ctrl && !key.meta && input.toLowerCase() === 'r' && tab() === 'Usage') refreshQuota();
  });
  // Tabs: Tab/Shift+Tab always; ←/→ when the tab row has focus or the tab is not the editable Config list.
  const arrowsSwitch = () => focus() === 'tabs' || tab() !== 'Config';
  useKeybindings({
    Tabs: {
      'tabs:next': stroke => (stroke.key === 'right' && !arrowsSwitch() ? false : switchTab(1)),
      'tabs:previous': stroke => (stroke.key === 'left' && !arrowsSwitch() ? false : switchTab(-1)),
    },
  });
  // Keep the list's own Select handler reachable. When the settings parent does not own the key, it must decline
  // rather than consume it; otherwise Up/Down stop moving once the list has focus.
  createEffect(() => {
    tab();
    focus();
    useKeybindings({
      Select: {
        'select:previous': stroke => {
          if (tab() === 'Config' && ['j', 'k'].includes(stroke.key)) return false;
          if (tab() === 'Config' && focus() === 'list') {
            if (cursor() === 0) {
              setFocus('tabs');
              return;
            }
            return false;
          }
          if (details() || tab() === 'Usage') {
            setOffset(n => Math.max(0, n - 1));
            return;
          }
          return false;
        },
        'select:next': stroke => {
          if (tab() === 'Config' && ['j', 'k'].includes(stroke.key)) return false;
          if (tab() === 'Config' && focus() === 'tabs') {
            setFocus('list');
            return;
          }
          if (details() || tab() === 'Usage') {
            setOffset(n => n + 1);
            return;
          }
          return false;
        },
      },
    });
  });
  const usage = createMemo(() => {
    revision();
    return tab() === 'Usage' && !details()
      ? {
          meters: usageMeters(client),
          summary: usageSummaryRows(client.usage()),
        }
      : null;
  });
  const detail = createMemo(() => {
    revision();
    return details() && (tab() === 'Status' || tab() === 'Usage')
      ? reportRows(client as Parameters<typeof reportRows>[0], tab() === 'Status' ? 'status' : 'usage', '', true)
      : null;
  });
  const rows = createMemo(() => {
    revision();
    return tab() === 'Config'
      ? SETTINGS_SECTIONS.flatMap(section =>
          configurationRows(client, section, engine.getActiveAppearance(), theme.mode),
        )
      : [];
  });
  const fields = createMemo(() => {
    revision();
    return tab() === 'Status' ? statusFields(client) : tab() === 'Stats' ? statsFields(reportClient) : [];
  });
  const activate = (index: number) =>
    void task.run(async () => {
      const row = rows()[index];
      if (!row) return;
      if (row.disabled) {
        task.setMessage(row.disabled);
        return;
      }
      const action = row.action;
      if (!action) return;
      if (action === 'autoCompact' || action === 'verbose' || action === 'showTurnDuration') {
        await callClient(client, 'updateUserPreferences', {
          [action]: !client.userPreferences()[action],
        });
        task.setMessage(client.appearanceNotices().join(' '));
        refresh();
        return;
      }
      if (input.isStreaming && action !== 'sandbox' && !action.startsWith('appearance-')) {
        task.setMessage('Wait for the active turn before changing agent settings.');
        return;
      }
      if (action === 'sandbox') {
        router.push('sandbox', () => <SandboxDialog width={size.width} />);
        return;
      }
      if (action === 'mode') await callClient(client, 'cycleMode');
      else if (action.startsWith('budget-')) {
        const choices = {
          'budget-steps': {
            key: 'maxSteps',
            values: [undefined, 8, 16, 32, 64],
          },
          'budget-calls': {
            key: 'maxToolCalls',
            values: [undefined, 16, 32, 64, 128],
          },
          'budget-tokens': {
            key: 'maxTokens',
            values: [undefined, 10000, 50000, 100000],
          },
          'budget-time': {
            key: 'maxDurationMs',
            values: [undefined, 60000, 300000, 900000],
          },
          'budget-cost': {
            key: 'maxCostUSD',
            values: [undefined, 1, 5, 10, 50],
          },
        } as const;
        const preset = choices[action as keyof typeof choices];
        const budget = {
          ...client.turnBudget(),
        };
        const at = (preset.values as readonly (number | undefined)[]).indexOf(budget[preset.key]);
        const value = preset.values[(at + 1) % preset.values.length];
        if (value === undefined) delete budget[preset.key];
        else budget[preset.key] = value;
        await callClient(client, 'setDefaultTurnBudget', budget);
      } else if (action.startsWith('appearance-')) {
        const app = engine.getActiveAppearance();
        const a = app.animations;
        switch (Number(action.slice(11))) {
          case 0: {
            router.push('themes', () => <ThemesDialog {...props} scope={scope()} />);
            break;
          }
          case 1: {
            if (engine.getCommittedAppearance().syncWithSystem) {
              router.push('themes', () => <ThemesDialog {...props} scope={scope()} />);
              break;
            }
            const values = ['dark', 'light', 'system'] as const;
            await engine.setMode(values[(values.indexOf(app.mode) + 1) % 3]!, scope());
            break;
          }
          case 3:
            await engine.updateAnimation(
              {
                enabled: !a.enabled,
              },
              scope(),
            );
            break;
          case 4:
            await engine.updateAnimation(
              {
                motion: a.motion === 'smooth' ? 'grid' : 'smooth',
              },
              scope(),
            );
            break;
          case 5:
            await engine.updateAnimation(
              {
                speed: a.speed >= 16 ? 0.1 : clampStep(a.speed, 0.25, 0.1, 16),
              },
              scope(),
            );
            break;
          case 6:
            await engine.updateAnimation(
              {
                cellSize: (a.cellSize % 4) + 1,
              },
              scope(),
            );
            break;
          case 7:
            await engine.updateAnimation(
              {
                veil: a.veil >= 0.95 ? 0 : clampStep(a.veil, 0.05, 0, 0.95),
              },
              scope(),
            );
            break;
          case 8:
            await engine.updateAnimation(
              {
                reducedMotion: !a.reducedMotion,
              },
              scope(),
            );
            break;
          case 9:
            await engine.updateAnimation(
              {
                pauseUnfocused: !a.pauseUnfocused,
              },
              scope(),
            );
            break;
          case 10:
            await engine.updateAnimation(
              {
                reactiveEffects: !a.reactiveEffects,
              },
              scope(),
            );
            break;
          case 11:
            await engine.updateAppearance(
              {
                syntaxHighlighting: !app.syntaxHighlighting,
              },
              scope(),
            );
            break;
          case 12:
            await engine.updateAppearance(
              {
                sidebar: !app.sidebar,
              },
              scope(),
            );
            break;
        }
      } else onNavigate(action);
      refresh();
    });
  const muted = () => color('foregroundMuted');
  const valueTone = (row: ReturnType<typeof rows>[number]) => {
    if (row.action === 'sandbox') return row.value === 'Enabled' ? 'success' : 'warning';
    if (row.disabled || ['OFF', 'DISABLED', 'COLLAPSED'].includes(row.value)) return 'dim';
    if (['ON', 'ENABLED', 'VISIBLE'].includes(row.value)) return 'success';
    return 'command';
  };
  const narrow = () => size.width < 64;
  const listRows = () =>
    Math.max(3, Math.min(30, (terminal().rows || 24) - (tab() === 'Config' && !narrow() ? 13 : 11)));
  const lines = (fields: readonly (readonly [string, string])[]) => {
    // Two cells after the longest label (reference Stats pads to 24), never narrower than the status tab's 19.
    const pad = narrow() ? 0 : Math.max(19, ...fields.map(([label]) => (label ? label.length + 3 : 0)));
    return fields.map(([label, value]) =>
      label ? (
        <Text preserveWhitespace wrap="truncate-end">
          <Text bold color={color('markdownHeading')}>
            {`${label}: `.padEnd(pad)}
          </Text>
          <Text color={value === 'Not reported' ? muted() : ui.color('command')}>
            {label === 'Workspace'
              ? truncatePath(safeText(value), size.width - Math.max(pad, label.length + 2) - 4)
              : safeText(value)}
          </Text>
        </Text>
      ) : (
        <Text> </Text>
      ),
    );
  };
  return (
    <Panel width={size.width} title="Settings">
      <PanelTabs
        compact={narrow()}
        tabs={SETTINGS_TABS}
        selected={tab()}
        onSelect={value => {
          setTab(value as SettingsTab);
          setFocus('tabs');
          setDetails(false);
          setOffset(0);
        }}
      />
      {!narrow() ? <Box height={1} /> : null}
      {tab() === 'Config' ? (
        <>
          <TextLine
            color={muted()}
          >{`Appearance scope: ${scope() === 'project' ? 'project (session only)' : scope()}`}</TextLine>
          <ListPicker
            settingsKeys
            keepDescriptions
            items={rows().map((r, index) => ({
              id: String(index),
              label: r.label,
              description: r.value,
              descriptionTone: valueTone(r),
            }))}
            placeholder="Search settings…"
            visibleRows={listRows()}
            isActive={focus() === 'list'}
            cursor={cursor()}
            onCursorChange={setCursor}
            hint={false}
            onSelect={item => activate(Number(item.id))}
          />
          {task.message() ? <TextLine color={color('warning')}>{task.message()}</TextLine> : null}
          <KeyHint keys="↑/↓" label="move · Esc to go back · / search" />
          <KeyHint keys="Ctrl+G" label="appearance scope · Tab switch" />
        </>
      ) : (
        <>
          {detail() ? (
            <DetailRows rows={detail()!} offset={offset()} room={listRows()} />
          ) : tab() === 'Status' ? (
            lines(fields())
          ) : tab() === 'Stats' ? (
            lines(fields())
          ) : usage() ? (
            <UsageMeters
              meters={usage()!.meters}
              summary={usage()!.summary}
              offset={offset()}
              room={listRows()}
              width={size.width}
              rule={ui.color('rule')}
              track={ui.color('userMessage')}
            />
          ) : null}
          <KeyHint
            keys="←/→"
            label={`switch · Esc to close${!narrow() && (tab() === 'Usage' || details()) ? ` · d ${details() ? 'summary' : 'details'}` : ''}`}
          />
          {tab() === 'Usage' ? (
            <KeyHint
              keys="↑/↓"
              label={`scroll · r refresh quota${narrow() ? ` · d ${details() ? 'summary' : 'details'}` : ''}`}
            />
          ) : null}
          {tab() === 'Status' && narrow() && details() ? <KeyHint keys="d" label="summary · ↑/↓ scroll" /> : null}
        </>
      )}
    </Panel>
  );
}
function DetailRows(props: {rows: string[]; offset: number; room: number}) {
  const shown = () => {
    const start = Math.min(props.offset, Math.max(0, props.rows.length - props.room));
    return props.rows.slice(start, start + props.room);
  };
  return (
    <>
      {shown().map(row => (
        <TextLine>{row}</TextLine>
      ))}
    </>
  );
}
/** Keep the normal Usage view within the terminal and show bars only for current windows. */
function UsageMeters(props: {
  meters: ReturnType<typeof usageMeters>;
  summary: string[];
  offset: number;
  room: number;
  width: number;
  rule?: string;
  track?: string;
}) {
  const theme = useTheme();
  const shown = () => {
    const bar = Math.max(4, Math.min(16, props.width - 12));
    const rows = [
      ...props.summary.map(line => <TextLine>{line}</TextLine>),
      <TextLine bold>Provider quota</TextLine>,
      ...(props.meters.length
        ? props.meters.flatMap(meter => {
            if (props.width < 64 && meter.percent == null) {
              return [
                <TextLine wrap="truncate-end">{meter.text}</TextLine>,
                <TextLine color={theme.color('foregroundMuted')} wrap="truncate-end">
                  {meter.label}
                </TextLine>,
              ];
            }
            const cells = meter.percent == null ? null : Math.round((Math.min(100, meter.percent) / 100) * bar);
            return [
              <Text wrap="truncate-end">
                <Text bold>{safeText(meter.label)}</Text>
                {' · '}
                {cells === null ? null : (
                  <Text color={props.rule} backgroundColor={props.track}>
                    {'█'.repeat(cells) + ' '.repeat(bar - cells)}
                  </Text>
                )}
                {cells === null ? '' : '  '}
                {safeText(meter.text)}
              </Text>,
              ...(meter.reset
                ? [
                    <TextLine color={theme.color('foregroundMuted')} wrap="truncate-end">
                      {meter.historical
                        ? 'Current quota unknown · historical value above'
                        : 'Last reported by provider'}
                    </TextLine>,
                  ]
                : []),
            ];
          })
        : [<TextLine>No connected accounts.</TextLine>]),
    ];
    const start = Math.min(props.offset, Math.max(0, rows.length - props.room));
    return rows.slice(start, start + props.room);
  };
  return <>{shown()}</>;
}
