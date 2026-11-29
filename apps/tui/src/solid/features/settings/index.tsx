/** @jsxImportSource @opentui/solid */
import type {AppearanceConfig} from '@cosmew/contracts';
import {useWorkspaceReportClient} from '../../hooks/workspace-report';
import {callClient, isRemoteClient} from '../../hooks/client-call';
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
import {describeDialogError, useDialogRefresh, useDialogSize, useDialogTask, type DialogProps} from '../picker';
import {reportRows, usageSummaryRows} from '../../../core/features/usage/logic';
import {
  configurationRows,
  isInlineValueAction,
  SETTINGS_SECTIONS,
  SETTINGS_TABS,
  stepAgentMode,
  stepAppearanceSetting,
  stepBudget,
  statusFields,
  statsFields,
  usageMeters,
  type BudgetAction,
  type ConfigurationAction,
  type ConfigurationOverrides,
  type SettingsSection,
  type SettingsTab,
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
  const [cursor, setCursor] = createSignal(0);
  const [scope, setScope] = createSignal<'global' | 'project'>('global');
  const [details, setDetails] = createSignal(false);
  const [offset, setOffset] = createSignal(0);
  const [overrides, setOverrides] = createSignal<ConfigurationOverrides>({});
  const [appearanceOverride, setAppearanceOverride] = createSignal<AppearanceConfig | undefined>(undefined);
  const [inlineMessage, setInlineMessage] = createSignal<{text: string; tone: 'error' | 'warning'} | undefined>(
    undefined,
  );
  let mounted = true;
  const mutationTokens = new Map<string, number>();
  const deferredSaves = new Map<string, {timer: ReturnType<typeof setTimeout>; flush: () => void}>();
  const nextToken = (key: string) => {
    const token = (mutationTokens.get(key) ?? 0) + 1;
    mutationTokens.set(key, token);
    return token;
  };
  const isCurrent = (key: string, token: number) => mutationTokens.get(key) === token;
  const runBackground = (
    key: string,
    token: number,
    persist: () => Promise<unknown>,
    onSuccess: () => void,
    onFailure: (error: unknown) => void,
  ) => {
    const existing = deferredSaves.get(key);
    if (existing) {
      clearTimeout(existing.timer);
      deferredSaves.delete(key);
    }
    const execute = () => {
      deferredSaves.delete(key);
      let work: Promise<unknown>;
      try {
        work = Promise.resolve(persist());
      } catch (error) {
        work = Promise.reject(error);
      }
      void work.then(
        () => {
          if (!mounted || !isCurrent(key, token)) return;
          onSuccess();
          refresh();
        },
        error => {
          if (!mounted || !isCurrent(key, token)) return;
          onFailure(error);
          refresh();
        },
      );
    };
    if (isRemoteClient(client)) {
      queueMicrotask(() => {
        if (isCurrent(key, token)) execute();
      });
      return;
    }
    // In-process writes hit settings.json synchronously; paint the optimistic row first, then persist.
    const timer = setTimeout(() => {
      if (isCurrent(key, token)) execute();
    }, 0);
    deferredSaves.set(key, {timer, flush: execute});
  };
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
    mounted = false;
    quotaRequest.current?.abort();
    quotaRequest.current = null;
    // Flush queued in-process saves so pressing Enter/←/→ then Esc immediately never loses a toggle.
    for (const entry of [...deferredSaves.values()]) {
      clearTimeout(entry.timer);
      entry.flush();
    }
    deferredSaves.clear();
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
  // In Settings, only Tab / Shift+Tab switch pages; ←/→ only change the selected setting value.
  useKeybindings({
    Tabs: {
      'tabs:next': stroke => (stroke.key === 'right' ? false : switchTab(1)),
      'tabs:previous': stroke => (stroke.key === 'left' ? false : switchTab(-1)),
    },
  });
  // Consume ←/→ on non-Config tabs so arrows never switch pages anywhere in Settings.
  useKeybindings(
    {
      Settings: {
        'settings:previous': () => {},
        'settings:next': () => {},
      },
    },
    {isActive: () => tab() !== 'Config'},
  );
  useKeybindings(
    {
      Select: {
        'select:previous': () => {
          if (details() || tab() === 'Usage') {
            setOffset(n => Math.max(0, n - 1));
            return;
          }
          return false;
        },
        'select:next': () => {
          if (details() || tab() === 'Usage') {
            setOffset(n => n + 1);
            return;
          }
          return false;
        },
      },
    },
    {isActive: () => tab() !== 'Config'},
  );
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
  const activeAppearance = () => appearanceOverride() ?? engine.getActiveAppearance();
  const rows = createMemo(() => {
    revision();
    const currentOverrides = overrides();
    const appearance = activeAppearance();
    return tab() === 'Config'
      ? SETTINGS_SECTIONS.flatMap(section =>
          configurationRows(client, section, appearance, theme.mode, currentOverrides),
        )
      : [];
  });
  const fields = createMemo(() => {
    revision();
    return tab() === 'Status' ? statusFields(client) : tab() === 'Stats' ? statsFields(reportClient) : [];
  });
  const clearPreferenceOverride = (action: 'autoCompact' | 'verbose' | 'showTurnDuration') => {
    setOverrides(prev => {
      if (!prev.userPreferences || !(action in prev.userPreferences)) return prev;
      const nextPrefs = {...prev.userPreferences};
      delete nextPrefs[action];
      return {...prev, userPreferences: Object.keys(nextPrefs).length ? nextPrefs : undefined};
    });
  };
  const applyInline = (row: ReturnType<typeof rows>[number], delta: 1 | -1): boolean => {
    const action = row.action;
    if (!action) return false;
    if (action === 'autoCompact' || action === 'verbose' || action === 'showTurnDuration') {
      const current = overrides().userPreferences?.[action] ?? client.userPreferences()[action];
      const next = !current;
      const key = `pref:${action}`;
      const token = nextToken(key);
      task.setMessage('');
      setInlineMessage(undefined);
      setOverrides(prev => ({...prev, userPreferences: {...prev.userPreferences, [action]: next}}));
      runBackground(
        key,
        token,
        () => callClient(client, 'updateUserPreferences', {[action]: next}),
        () => {
          clearPreferenceOverride(action);
          const notices = client.appearanceNotices().join(' ');
          if (notices) setInlineMessage({text: notices, tone: 'warning'});
        },
        error => {
          clearPreferenceOverride(action);
          setInlineMessage({text: describeDialogError(error), tone: 'error'});
        },
      );
      return true;
    }
    if (input.isStreaming && action !== 'sandbox' && !action.startsWith('appearance-')) {
      setInlineMessage({text: 'Wait for the active turn before changing agent settings.', tone: 'warning'});
      return true;
    }
    if (action === 'editor-mode') {
      const current = overrides().editorMode ?? client.editorMode();
      const next = current === 'vim' ? 'normal' : 'vim';
      const key = 'editor-mode';
      const token = nextToken(key);
      task.setMessage('');
      setInlineMessage(undefined);
      setOverrides(prev => ({...prev, editorMode: next}));
      runBackground(
        key,
        token,
        () => callClient(client, 'setEditorMode', next),
        () => setOverrides(prev => ({...prev, editorMode: undefined})),
        error => {
          setOverrides(prev => ({...prev, editorMode: undefined}));
          setInlineMessage({text: describeDialogError(error), tone: 'error'});
        },
      );
      return true;
    }
    if (action === 'mode') {
      const current = overrides().mode ?? client.mode();
      const next = stepAgentMode(current, delta);
      const key = 'mode';
      const token = nextToken(key);
      task.setMessage('');
      setInlineMessage(undefined);
      setOverrides(prev => ({...prev, mode: next}));
      runBackground(
        key,
        token,
        () => callClient(client, 'setMode', next),
        () => setOverrides(prev => ({...prev, mode: undefined})),
        error => {
          setOverrides(prev => ({...prev, mode: undefined}));
          setInlineMessage({text: describeDialogError(error), tone: 'error'});
        },
      );
      return true;
    }
    if (action.startsWith('budget-')) {
      const current = overrides().turnBudget ? overrides().turnBudget!.value : client.turnBudget();
      const next = stepBudget(action as BudgetAction, current, delta);
      const key = 'turnBudget';
      const token = nextToken(key);
      task.setMessage('');
      setInlineMessage(undefined);
      setOverrides(prev => ({...prev, turnBudget: {value: next}}));
      runBackground(
        key,
        token,
        () => callClient(client, 'setDefaultTurnBudget', next),
        () => setOverrides(prev => ({...prev, turnBudget: undefined})),
        error => {
          setOverrides(prev => ({...prev, turnBudget: undefined}));
          setInlineMessage({text: describeDialogError(error), tone: 'error'});
        },
      );
      return true;
    }
    if (action.startsWith('appearance-')) {
      const index = Number(action.slice(11));
      const app = activeAppearance();
      const stepped = stepAppearanceSetting(index, app, delta);
      if (!stepped) return false;
      const key = 'appearance';
      const token = nextToken(key);
      const targetScope = scope();
      task.setMessage('');
      setInlineMessage(undefined);
      setAppearanceOverride(stepped.next);
      runBackground(
        key,
        token,
        () =>
          stepped.kind === 'mode'
            ? engine.setMode(stepped.mode, targetScope)
            : stepped.kind === 'animation'
              ? engine.updateAnimation(stepped.patch, targetScope)
              : engine.updateAppearance(stepped.patch, targetScope),
        () => setAppearanceOverride(undefined),
        error => {
          setAppearanceOverride(undefined);
          setInlineMessage({text: describeDialogError(error), tone: 'error'});
        },
      );
      return true;
    }
    return false;
  };
  const step = (index: number, delta: 1 | -1) => {
    const row = rows()[index];
    if (!row || row.disabled) return;
    if (!isInlineValueAction(row.action, activeAppearance())) return;
    applyInline(row, delta);
  };
  const activate = (index: number) => {
    const row = rows()[index];
    if (!row) return;
    if (row.disabled) {
      setInlineMessage({text: row.disabled, tone: 'warning'});
      return;
    }
    const action = row.action;
    if (!action) return;
    if (isInlineValueAction(action, activeAppearance())) {
      applyInline(row, 1);
      return;
    }
    void task.run(async () => {
      setInlineMessage(undefined);
      if (input.isStreaming && action !== 'sandbox' && !action.startsWith('appearance-')) {
        setInlineMessage({text: 'Wait for the active turn before changing agent settings.', tone: 'warning'});
        return;
      }
      if (action === 'sandbox') {
        router.push('sandbox', () => <SandboxDialog width={size.width} />);
        return;
      }
      if (action === 'appearance-0' || action === 'appearance-1') {
        router.push('themes', () => <ThemesDialog {...props} scope={scope()} />);
        return;
      }
      onNavigate(action);
      refresh();
    });
  };
  const statusMessage = () =>
    inlineMessage() ?? (task.message() ? {text: task.message(), tone: 'warning' as const} : undefined);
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
            isActive={tab() === 'Config'}
            cursor={cursor()}
            onCursorChange={setCursor}
            hint={false}
            onSelect={item => activate(Number(item.id))}
            onStep={(item, delta) => step(Number(item.id), delta)}
          />
          {statusMessage() ? (
            <TextLine color={color(statusMessage()!.tone === 'error' ? 'error' : 'warning')}>
              {statusMessage()!.text}
            </TextLine>
          ) : null}
          <KeyHint
            keys="↑/↓"
            label={narrow() ? 'move · ←/→ change · Esc · /' : 'move · ←/→/Enter change · Esc to go back · / search'}
          />
          <KeyHint
            keys={narrow() ? 'Tab' : 'Tab/Shift+Tab'}
            label={narrow() ? 'pages · Ctrl+G scope' : 'pages · Ctrl+G appearance scope'}
          />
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
            keys={narrow() ? 'Tab' : 'Tab/Shift+Tab'}
            label={`pages · Esc to close${!narrow() && (tab() === 'Usage' || details()) ? ` · d ${details() ? 'summary' : 'details'}` : ''}`}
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
