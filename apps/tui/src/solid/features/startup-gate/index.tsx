/** @jsxImportSource @opentui/solid */
import {callClient} from '../../hooks/client-call';
import {createEffect, createSignal, onCleanup, Show} from 'solid-js';
import {useClient} from '../../contexts/client';
import {useKeymap} from '../../contexts/keymap';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTheme} from '../../contexts/theme';
import {DialogBody, DialogFrame, KeyHint, safeText, TextLine, truncatePath, useUiTheme} from '../../ui';
import {Onboarding, useOnboarding} from '../onboarding';
export {verificationMessage} from '../../../core/features/startup-gate/logic';
export interface StartupGateOptions {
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
  let trusting = false;
  let mounted = true;
  const [error, setError] = createSignal('');
  if (!trusted() || onboarding.step)
    void callClient(client, 'setToolsEnabled', false).catch(() => setError('Could not disable workspace tools.'));
  onCleanup(() => {
    opened = false;
    mounted = false;
    void callClient(client, 'setToolsEnabled', false).catch(() => {});
  });
  const showTrust = () => !onboarding.step && !trusted() && !exiting();
  createEffect(() => {
    if (!trusted() || onboarding.step || exiting() || opened) return;
    opened = true;
    void callClient(client, 'setToolsEnabled', true)
      .then(() => {
        if (mounted && !exiting()) options.onReady();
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
  useKeymap(
    {
      previous: () => setIndex(i => 1 - i),
      next: () => setIndex(i => 1 - i),
      submit: () => {
        if (index() === 0) return exit();
        if (trusting) return;
        trusting = true;
        void callClient(client, 'trustWorkspace')
          .then(() => {
            trusting = false;
            if (!mounted || exiting()) return;
            if (client.toolsEnabled()) {
              opened = true;
              setTrusted(true);
              options.onReady();
            } else {
              setTrusted(true);
            }
          })
          .catch(() => {
            trusting = false;
            if (mounted) setError('Could not save workspace trust. Press Enter to retry.');
          });
      },
      close: exit,
    },
    {isActive: showTrust},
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
  const width = () => props.width ?? terminal().columns;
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
            options={['No, exit', 'Yes, I trust this folder'].map((label, i) => (
              <TextLine color={props.state.index === i ? ui.color('selected') : undefined}>
                {`${props.state.index === i ? '❯' : ' '} ${label}`}
              </TextLine>
            ))}
            footer={<KeyHint keys="Enter" label="to confirm · Esc to cancel" essential />}
          />
        </Show>
      </Show>
    </>
  );
}
