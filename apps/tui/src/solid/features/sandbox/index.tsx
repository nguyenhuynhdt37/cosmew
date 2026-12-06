/** @jsxImportSource @opentui/solid */
import {callClient} from '../../hooks/client-call';
import {PanelTabs} from '../../ui/panel-tabs';
import {OptionList} from '../../ui/option-list';
import {createEffect, createMemo, createSignal, For, onCleanup, Show} from 'solid-js';
import type {SandboxDependenciesReport} from '@cosmew/contracts';
import {Box, DialogBody, DialogFrame, KeyHint, Text, TextLine} from '../../ui';
import {useClient, useClientState} from '../../contexts/client';
import {createKeybindings as useKeybindings} from '../../contexts/keymap';
import {useTheme} from '../../contexts/theme';
import {useDialogSize, useDialogTask, type DialogProps} from '../picker';
import {SANDBOX_TABS, SANDBOX_MODES, activeSandboxMode, dependencyEntries} from '../../../core/features/sandbox/logic';

export function SandboxDialog(props: DialogProps) {
  const client = useClient();
  const {color} = useTheme();
  const state = useClientState();
  const size = useDialogSize(props);
  const task = useDialogTask();
  const sandbox = createMemo(() => {
    state.revision();
    return client.permissionSettings().sandbox;
  });
  const [tab, setTab] = createSignal(0);
  const [cursor, setCursor] = createSignal(activeSandboxMode(sandbox()));
  const [error, setError] = createSignal('');
  const [depReport, setDepReport] = createSignal<SandboxDependenciesReport | null>(null);
  const [depStatus, setDepStatus] = createSignal<'loading' | 'ready' | 'error'>('loading');

  createEffect(() => {
    if (tab() !== 1) return;
    let active = true;
    setDepStatus('loading');
    void client
      .sandboxDependencies()
      .then(report => {
        if (active) {
          setDepReport(report);
          setDepStatus('ready');
        }
      })
      .catch(() => {
        if (active) setDepStatus('error');
      });
    onCleanup(() => {
      active = false;
    });
  });

  const moveTab = (delta: number) => {
    if (task.busy()) return;
    setTab(at => (at + delta + SANDBOX_TABS.length) % SANDBOX_TABS.length);
    setCursor(0);
  };
  const count = () => (tab() === 0 ? 3 : tab() === 2 ? 2 : 1);
  const applySelection = () => {
    const activeTab = tab();
    const activeCursor = cursor();
    if (activeTab !== 0 && activeTab !== 2) return;
    void task.run(async () => {
      try {
        if (activeTab === 0) await callClient(client, 'updateSandbox', SANDBOX_MODES[activeCursor]!.patch);
        else await callClient(client, 'updateSandbox', {allowUnsandboxedCommands: activeCursor === 0});
        setError('');
      } catch {
        setError('Could not save user sandbox settings.');
      }
    });
  };
  useKeybindings(
    {
      Tabs: {'tabs:next': () => moveTab(1), 'tabs:previous': () => moveTab(-1)},
    },
    {isActive: () => !task.busy()},
  );
  useKeybindings(
    {
      Select: {
        'select:next': () => void setCursor(at => (at + 1) % count()),
        'select:previous': () => void setCursor(at => (at + count() - 1) % count()),
        'select:accept': applySelection,
      },
    },
    {isActive: () => !task.busy() && (tab() === 0 || tab() === 2)},
  );

  const selectableItems = () =>
    tab() === 0
      ? SANDBOX_MODES.map((mode, at) => {
          const isCurrent = activeSandboxMode(sandbox()) === at;
          const statusTone = at === 2 ? 'foregroundMuted' : 'success';
          return {
            id: `mode:${at}`,
            label: `${mode.label}${isCurrent ? ' (active)' : ''}`,
            content: () => (
              <Text wrap="wrap">
                {mode.label}
                <Show when={isCurrent}>
                  <Text color={color(statusTone)}>{' (active)'}</Text>
                </Show>
              </Text>
            ),
            numbered: false,
          };
        })
      : tab() === 2
        ? ['Allow unsandboxed fallback', 'Strict sandbox mode'].map((label, at) => {
            const isCurrent = sandbox().allowUnsandboxedCommands === (at === 0);
            const statusTone = at === 0 ? 'warning' : 'success';
            return {
              id: `override:${at}`,
              label: `${label}${isCurrent ? ' (active)' : ''}`,
              content: () => (
                <Text wrap="wrap">
                  {label}
                  <Show when={isCurrent}>
                    <Text color={color(statusTone)}>{' (active)'}</Text>
                  </Show>
                </Text>
              ),
              numbered: false,
            };
          })
        : [];

  const configRows = (): {text: string; heading?: boolean; muted?: boolean}[] => [
    {text: 'Excluded commands', heading: true},
    ...(sandbox().excludedCommands.length
      ? sandbox().excludedCommands.map(value => ({text: `  • ${value}`}))
      : [{text: '  (none configured)', muted: true}]),
    {text: 'Allowed network domains', heading: true},
    ...(sandbox().allowedDomains.length
      ? sandbox().allowedDomains.map(value => ({text: `  • ${value}`}))
      : [{text: '  (none configured)', muted: true}]),
  ];

  const dependencyLines = createMemo(() => {
    if (depStatus() === 'loading') return [{text: 'Checking sandbox dependencies…', tone: 'info' as const}];
    if (depStatus() === 'error' || !depReport())
      return [{text: 'Sandbox dependency report unavailable.', tone: 'error' as const}];
    return dependencyEntries(depReport()!);
  });

  const narrow = () => size.width < 52;
  const scrollableTab = () => tab() === 1 || tab() === 3;
  const footerLabel = () =>
    scrollableTab()
      ? narrow()
        ? 'Tab switch · ↑/↓ scroll · Esc close'
        : 'Tab to switch · ↑/↓/PgUp/PgDn to scroll · Esc to close'
      : narrow()
        ? 'Tab switch · Enter apply · Esc close'
        : 'Tab to switch · ↑/↓ to choose · Enter to apply · Esc to close';

  return (
    <DialogFrame
      width={size.width}
      ruleGlyph="─"
      header={{title: 'Sandbox'}}
      subject={
        <PanelTabs
          compact={narrow()}
          labels={narrow() ? {Dependencies: 'Deps'} : undefined}
          tabs={SANDBOX_TABS}
          selected={SANDBOX_TABS[tab()]!}
          isActive={!task.busy()}
          onSelect={value => {
            if (task.busy()) return;
            const next = SANDBOX_TABS.indexOf(value as (typeof SANDBOX_TABS)[number]);
            if (next >= 0) {
              setTab(next);
              setCursor(0);
            }
          }}
        />
      }
      body={
        <Show when={scrollableTab()}>
          <DialogBody arrowKeys active={!task.busy()}>
            <Show when={tab() === 1}>
              <Box flexDirection="column" minWidth={0}>
                <Show when={!sandbox().enabled}>
                  <TextLine color={color('foregroundMuted')}>Sandbox is OFF (host dependency readiness):</TextLine>
                </Show>
                <For each={dependencyLines()}>
                  {line => (
                    <Text wrap="wrap" color={line.glyph ? undefined : color(line.tone)}>
                      <Show when={line.glyph}>
                        <Text color={color(line.tone)}>{`${line.glyph} `}</Text>
                      </Show>
                      {line.text}
                    </Text>
                  )}
                </For>
              </Box>
            </Show>
            <Show when={tab() === 3}>
              <Box flexDirection="column" minWidth={0}>
                <For each={configRows()}>
                  {row => (
                    <TextLine
                      color={
                        row.heading
                          ? color('markdownHeading')
                          : row.muted
                            ? color('foregroundMuted')
                            : color('syntaxFunction')
                      }
                    >
                      {row.text}
                    </TextLine>
                  )}
                </For>
              </Box>
            </Show>
          </DialogBody>
        </Show>
      }
      options={
        <Show when={tab() === 0 || tab() === 2}>
          <OptionList
            width={size.width - 2}
            cursor={cursor()}
            onCursorChange={setCursor}
            isActive={!task.busy()}
            items={selectableItems()}
          />
        </Show>
      }
      footer={
        <>
          {error() ? <TextLine color={color('error')}>{error()}</TextLine> : null}
          <KeyHint keys="" label={footerLabel()} essential />
        </>
      }
    />
  );
}
