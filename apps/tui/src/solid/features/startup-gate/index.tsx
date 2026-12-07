/** @jsxImportSource @opentui/solid */
import {callClient} from '../../hooks/client-call';
import {createEffect, createMemo, createSignal, onCleanup, Show} from 'solid-js';
import {useClient} from '../../contexts/client';
import {useInputEnabled} from '../../contexts/input-scope';
import {createKeybindings, useKeymap} from '../../contexts/keymap';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTheme} from '../../contexts/theme';
import {
  Box,
  ClickableFooterBar,
  DialogBody,
  DialogFrame,
  safeText,
  TextLine,
  truncatePath,
  useDialogRows,
  useUiTheme,
  type FooterActionItem,
} from '../../ui';
import {Onboarding, useOnboarding} from '../onboarding';
export interface StartupGateOptions {
  detachOnExit?: boolean;
  onReady(): void;
  onExit(): void;
}
export function useStartupGate(options: StartupGateOptions) {
  const client = useClient();
  const onboarding = useOnboarding();
  const [trusted, setTrusted] = createSignal(client.workspaceTrusted());
  const needsTrust = !trusted();
  const settingUp = !!onboarding.step;
  const steps = settingUp ? onboarding.steps.length + Number(needsTrust) : 1;
  const [index, setIndex] = createSignal(0);
  const [exiting, setExiting] = createSignal(false);
  let opened = false;
  let readySent = false;
  let trusting = false;
  let mounted = true;
  const [error, setError] = createSignal('');
  const emitReady = () => {
    if (!mounted || exiting() || readySent) return;
    readySent = true;
    options.onReady();
  };
  if (!trusted() || onboarding.step)
    void callClient(client, 'setToolsEnabled', false).catch(() => setError('Could not disable workspace tools.'));
  onCleanup(() => {
    opened = false;
    readySent = false;
    mounted = false;
    if (!options.detachOnExit) void callClient(client, 'setToolsEnabled', false).catch(() => {});
  });
  const showTrust = () => !onboarding.step && !trusted() && !exiting();
  createEffect(() => {
    if (!trusted() || onboarding.step || exiting() || opened) return;
    opened = true;
    void callClient(client, 'setToolsEnabled', true)
      .then(() => {
        emitReady();
      })
      .catch(() => {
        if (mounted) setError('Could not enable workspace tools. Restart Cosmew to retry.');
      });
  });
  const exit = () => {
    setExiting(true);
    void callClient(client, 'setToolsEnabled', false)
      .finally(options.onExit)
      .catch(() => {});
  };
  const trust = () => {
    if (trusting) return;
    trusting = true;
    void callClient(client, 'trustWorkspace')
      .then(() => {
        trusting = false;
        if (!mounted || exiting()) return;
        if (client.toolsEnabled()) {
          opened = true;
          setTrusted(true);
          emitReady();
        } else {
          setTrusted(true);
        }
      })
      .catch(() => {
        trusting = false;
        if (mounted) setError('Could not save workspace trust. Press Enter to retry.');
      });
  };
  const confirm = (target = index()) => {
    if (target === 0) return exit();
    trust();
  };
  const canGoBack = () => {
    if (onboarding.step) return onboarding.canGoBack;
    return settingUp && showTrust();
  };
  const back = () => {
    if (onboarding.step) return onboarding.back();
    if (settingUp && showTrust()) return onboarding.back(true);
    return false;
  };
  useKeymap(
    {
      previous: () => setIndex(i => 1 - i),
      next: () => setIndex(i => 1 - i),
      submit: () => confirm(),
      close: () => {
        if (settingUp) back();
        else exit();
      },
    },
    {isActive: showTrust},
  );
  createKeybindings(
    {},
    {
      isActive: showTrust,
      onKey: (input, key) => {
        if (key.eventType === 'release' || key.ctrl || key.meta || key.super) return;
        if (input === '1') {
          setIndex(0);
          return true;
        }
        if (input === '2') {
          setIndex(1);
          return true;
        }
      },
    },
  );
  return {
    onboarding,
    get progress() {
      const step = onboarding.step;
      return `Step ${step ? onboarding.steps.indexOf(step) + 1 : steps} of ${steps}`;
    },
    get error() {
      return error() || onboarding.error;
    },
    get showTrust() {
      return showTrust();
    },
    get index() {
      return index();
    },
    setIndex,
    confirm,
    get canGoBack() {
      return canGoBack();
    },
    back,
    exit,
    workspace: client.workspace(),
  };
}
export interface StartupGateProps {
  state: ReturnType<typeof useStartupGate>;
  width?: number;
}
export function StartupGate(props: StartupGateProps) {
  const {color} = useTheme();
  const ui = useUiTheme();
  const terminal = useTerminalSize();
  const dialogRows = useDialogRows();
  const width = () => props.width ?? terminal().columns;
  const rows = () => dialogRows() ?? terminal().rows;
  const spacious = () => rows() >= 18;
  const enabled = useInputEnabled(() => props.state.showTrust);
  const footerItems = createMemo<FooterActionItem[]>(() => [
    {id: 'choose', keys: '↑/↓', label: 'choose'},
    {id: 'confirm', keys: 'Enter', label: 'confirm', onTrigger: () => props.state.confirm()},
    props.state.canGoBack
      ? {
          id: 'back',
          keys: 'Esc',
          label: 'back',
          onTrigger: () => {
            props.state.back();
          },
        }
      : {id: 'exit', keys: 'Esc', label: 'exit', onTrigger: () => props.state.exit()},
  ]);
  return (
    <>
      <Show when={props.state.error}>
        <TextLine>{props.state.error}</TextLine>
      </Show>
      <Show
        when={!props.state.onboarding.step}
        fallback={
          <Onboarding
            step={props.state.onboarding.step!}
            progress={props.state.progress}
            finish={props.state.onboarding.finish}
            back={props.state.canGoBack ? props.state.back : undefined}
            onExit={props.state.exit}
            width={props.width}
          />
        }
      >
        <Show when={props.state.showTrust}>
          <DialogFrame
            width={width()}
            accent={color('warning')}
            header={{title: 'Accessing workspace:', subtitle: props.state.progress}}
            subject={<TextLine bold>{truncatePath(safeText(props.state.workspace), width() - 2)}</TextLine>}
            body={
              <DialogBody>
                <TextLine>Trust enables workspace tools.</TextLine>
                <TextLine>Tools can read, edit, and run files.</TextLine>
                <TextLine>Trust grants no tool permissions.</TextLine>
                <TextLine color={color('foregroundMuted')}>Cosmew remembers workspace consent.</TextLine>
              </DialogBody>
            }
            options={
              <Box flexDirection="column" marginTop={spacious() ? 1 : 0}>
                {['No, exit', 'Yes, I trust this folder'].map((label, i) => (
                  <Box
                    onMouseDown={event => {
                      if (event.button !== 0 || event.modifiers?.shift || event.modifiers?.alt || event.modifiers?.ctrl)
                        return;
                      event.stopPropagation();
                      if (!enabled()) return;
                      if (props.state.index === i) props.state.confirm(i);
                      else props.state.setIndex(i);
                    }}
                  >
                    <TextLine
                      bold={props.state.index === i}
                      color={props.state.index === i ? ui.color('selected') : undefined}
                    >
                      {`${props.state.index === i ? '❯' : ' '} ${label}`}
                    </TextLine>
                  </Box>
                ))}
              </Box>
            }
            footer={<ClickableFooterBar isActive={props.state.showTrust} wrap items={footerItems()} />}
          />
        </Show>
      </Show>
    </>
  );
}
