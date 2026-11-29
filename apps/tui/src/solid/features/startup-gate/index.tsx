/** @jsxImportSource @opentui/solid */
import {callClient} from '../../hooks/client-call';
import {createEffect, createSignal, onCleanup, Show} from 'solid-js';
import {useClient} from '../../contexts/client';
import {useKeymap} from '../../contexts/keymap';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTheme} from '../../contexts/theme';
import {Box, Panel, TextLine, useUiTheme} from '../../ui';
import {wrapWords} from '../../../input/text';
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
  const [index, setIndex] = createSignal(0);
  const [exiting, setExiting] = createSignal(false);
  let opened = false;
  let mounted = true;
  const [error, setError] = createSignal('');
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
        void callClient(client, 'trustWorkspace')
          .then(() => {
            if (mounted && !exiting()) setTrusted(true);
          })
          .catch(() => {
            if (mounted) setError('Could not save workspace trust. Press Enter to retry.');
          });
      },
      close: exit,
    },
    {isActive: showTrust},
  );
  return {
    onboarding,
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
  const compact = () => terminal().rows < 20;
  const gap = () => (compact() ? 0 : 1);
  const wrap = (text: string) => wrapWords(text, Math.max(1, (props.width ?? terminal().columns) - 2)).join('\n');
  return (
    <>
      <Show when={props.state.error}>
        <TextLine>{props.state.error}</TextLine>
      </Show>
      <Show
        when={!props.state.onboarding.step}
        fallback={
          <Onboarding step={props.state.onboarding.step!} finish={props.state.onboarding.finish} width={props.width} />
        }
      >
        <Show when={props.state.showTrust}>
          <Panel width={props.width} ruleStyle="dialog" accent={color('warning')} title="Accessing workspace:">
            <Box height={gap()} />
            <TextLine bold>{props.state.workspace}</TextLine>
            <Box height={gap()} />
            <Show
              when={!compact()}
              fallback={<TextLine>Only continue if you trust this project and its files.</TextLine>}
            >
              <TextLine>
                {wrap(
                  "Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source project, or work from your team). If not, take a moment to review what's in this folder first.",
                )}
              </TextLine>
              <Box height={gap()} />
              <TextLine>Cosmew will be able to read, edit, and execute files here.</TextLine>
              <Box height={gap()} />
              <TextLine color={color('foregroundMuted')}>
                {wrap('Consent is remembered for this workspace and does not grant individual tool permissions.')}
              </TextLine>
              <Box height={gap()} />
            </Show>
            <TextLine color={color('foregroundMuted')}>Security guide</TextLine>
            <Box height={gap()} />
            {['No, exit', 'Yes, I trust this folder'].map((label, i) => (
              <TextLine
                color={props.state.index === i ? ui.color('selected') : undefined}
              >{`${props.state.index === i ? '❯' : ' '} ${label}`}</TextLine>
            ))}
            <Box height={gap()} />
            <TextLine color={color('foregroundMuted')}>Enter to confirm · Esc to cancel</TextLine>
          </Panel>
        </Show>
      </Show>
    </>
  );
}
