/** @jsxImportSource @opentui/solid */
import {callClient} from '../../hooks/client-call';
import {PanelTabs} from '../../ui/panel-tabs';
import {createEffect, createMemo, createSignal, onCleanup} from 'solid-js';
import {Box} from '../../ui';
import {useClient as useFutrynClient, useClientState} from '../../contexts/client';
import {createKeybindings as useKeybindings} from '../../contexts/keymap';
import {Panel, TextLine} from '../../ui';
import {useTheme} from '../../contexts/theme';
import {useDialogSize, type DialogProps} from '../picker';
import {SANDBOX_TABS, SANDBOX_MODES, activeSandboxMode, dependencyRows} from '../../../core/features/sandbox/logic';
export function SandboxDialog(props: DialogProps) {
  const client = useFutrynClient();
  const {color} = useTheme();
  const state = useClientState();
  const size = useDialogSize(props);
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
    setTab(at => (at + delta + SANDBOX_TABS.length) % SANDBOX_TABS.length);
    setCursor(0);
  };
  const count = () => (tab() === 0 ? 3 : tab() === 2 ? 2 : 1);
  useKeybindings({
    Tabs: {'tabs:next': () => moveTab(1), 'tabs:previous': () => moveTab(-1)},
    Select: {
      'select:next': () => void setCursor(at => (at + 1) % count()),
      'select:previous': () => void setCursor(at => (at + count() - 1) % count()),
      'select:accept': () => {
        void (async () => {
          try {
            if (tab() === 0) await callClient(client, 'updateSandbox', SANDBOX_MODES[cursor()]!.patch);
            else if (tab() === 2) await callClient(client, 'updateSandbox', {allowUnsandboxedCommands: cursor() === 0});
            setError('');
          } catch {
            setError('Could not save user sandbox settings.');
          }
        })();
      },
    },
  });
  const rows = () =>
    tab() === 0
      ? SANDBOX_MODES.map(
          (mode, at) =>
            `${cursor() === at ? '❯' : ' '} ${mode.label}${activeSandboxMode(sandbox()) === at ? ' (active)' : ''}`,
        )
      : tab() === 2
        ? ['Allow unsandboxed fallback', 'Strict sandbox mode'].map(
            (label, at) =>
              `${cursor() === at ? '❯' : ' '} ${label}${sandbox().allowUnsandboxedCommands === (at === 0) ? ' (active)' : ''}`,
          )
        : tab() === 3
          ? [
              'excludedCommands',
              ...sandbox().excludedCommands.map(value => `  ${value}`),
              'network.allowedDomains',
              ...sandbox().allowedDomains.map(value => `  ${value}`),
            ]
          : sandbox().enabled
            ? dependencies()
            : ['Sandbox is off; dependencies are not needed.'];
  return (
    <Panel width={size.width} ruleStyle="dialog">
      <Box flexDirection="column" minWidth={0}>
        <PanelTabs
          title="Sandbox"
          tabs={SANDBOX_TABS}
          selected={SANDBOX_TABS[tab()]!}
          onSelect={value => {
            setTab(SANDBOX_TABS.indexOf(value as (typeof SANDBOX_TABS)[number]));
            setCursor(0);
          }}
        />
        <Box
          flexDirection="column"
          onMouseScroll={event => {
            if ((tab() === 0 || tab() === 2) && event.scroll)
              setCursor(at => Math.max(0, Math.min(count() - 1, at + (event.scroll?.direction === 'up' ? -1 : 1))));
          }}
        >
          {rows().map((row, at) => (
            <Box
              onMouseOver={() => {
                if (tab() === 0 || tab() === 2) setCursor(at);
              }}
              onMouseDown={() => {
                if (tab() === 0 || tab() === 2) setCursor(at);
              }}
            >
              <TextLine
                color={tab() === 3 ? color(row.startsWith('  ') ? 'syntaxFunction' : 'markdownHeading') : undefined}
              >
                {row}
              </TextLine>
            </Box>
          ))}
        </Box>
        {error() ? <TextLine color={color('error')}>{error()}</TextLine> : null}
        <TextLine color={color('foregroundMuted')}>
          Tab to switch · ↑/↓ to choose · Enter to apply · Esc to close
        </TextLine>
      </Box>
    </Panel>
  );
}
