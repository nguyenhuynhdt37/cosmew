/** @jsxImportSource @opentui/solid */
import {callClient} from '../../hooks/client-call';
import {PanelTabs} from '../../ui/panel-tabs';
import {OptionList} from '../../ui/option-list';
import {createEffect, createMemo, createSignal, onCleanup, Show} from 'solid-js';
import {Box} from '../../ui';
import {useClient as useFutrynClient, useClientState} from '../../contexts/client';
import {createKeybindings as useKeybindings} from '../../contexts/keymap';
import {Panel, TextLine} from '../../ui';
import {useTheme} from '../../contexts/theme';
import {useDialogSize, useDialogTask, type DialogProps} from '../picker';
import {SANDBOX_TABS, SANDBOX_MODES, activeSandboxMode, dependencyRows} from '../../../core/features/sandbox/logic';

export function SandboxDialog(props: DialogProps) {
  const client = useFutrynClient();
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
  const [dependencies, setDependencies] = createSignal<string[]>(['Checking sandbox dependencies…']);
  createEffect(() => {
    if (tab() !== 1 || !sandbox().enabled) return;
    let active = true;
    setDependencies(['Checking sandbox dependencies…']);
    void client
      .sandboxDependencies()
      .then(report => {
        if (active) setDependencies(dependencyRows(report));
      })
      .catch(() => {
        if (active) setDependencies(['Sandbox dependency report unavailable.']);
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
      Select: {
        'select:next': () => void setCursor(at => (at + 1) % count()),
        'select:previous': () => void setCursor(at => (at + count() - 1) % count()),
        'select:accept': applySelection,
      },
    },
    {isActive: () => !task.busy()},
  );

  const selectableItems = () =>
    tab() === 0
      ? SANDBOX_MODES.map((mode, at) => ({
          id: `mode:${at}`,
          label: `${mode.label}${activeSandboxMode(sandbox()) === at ? ' (active)' : ''}`,
          numbered: false,
        }))
      : tab() === 2
        ? ['Allow unsandboxed fallback', 'Strict sandbox mode'].map((label, at) => ({
            id: `override:${at}`,
            label: `${label}${sandbox().allowUnsandboxedCommands === (at === 0) ? ' (active)' : ''}`,
            numbered: false,
          }))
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

  const dependencyLines = () => (sandbox().enabled ? dependencies() : ['Sandbox is off; dependencies are not needed.']);
  const narrow = () => size.width < 52;

  return (
    <Panel width={size.width} ruleStyle="dialog">
      <Box flexDirection="column" minWidth={0}>
        <PanelTabs
          title="Sandbox"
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
        <Show when={tab() === 0 || tab() === 2}>
          <OptionList
            width={size.width - 2}
            cursor={cursor()}
            onCursorChange={setCursor}
            isActive={!task.busy()}
            items={selectableItems()}
          />
        </Show>
        <Show when={tab() === 1}>
          <Box flexDirection="column">
            {dependencyLines().map(line => (
              <TextLine>{line}</TextLine>
            ))}
          </Box>
        </Show>
        <Show when={tab() === 3}>
          <Box flexDirection="column">
            {configRows().map(row => (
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
            ))}
          </Box>
        </Show>
        {error() ? <TextLine color={color('error')}>{error()}</TextLine> : null}
        <TextLine color={color('foregroundMuted')}>
          {narrow()
            ? 'Tab switch · Enter apply · Esc close'
            : 'Tab to switch · ↑/↓ to choose · Enter to apply · Esc to close'}
        </TextLine>
      </Box>
    </Panel>
  );
}
