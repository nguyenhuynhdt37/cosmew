/** @jsxImportSource @opentui/solid */
import {createEffect, createSignal, onCleanup, Show} from 'solid-js';
import {useClient} from '../../contexts/client';
import {useKeymap} from '../../contexts/keymap';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTheme} from '../../contexts/theme';
import {Box, Panel, TextLine, useUiTheme} from '../../ui';
import {wrapWords} from '../../../input/text';
import {Onboarding, useOnboarding} from '../onboarding';
export {verificationMessage} from '../../../ink/features/startup-gate/logic';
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
  client.setToolsEnabled(false);
  onCleanup(() => {
    opened = false;
    client.setToolsEnabled(false);
  });
  const showTrust = () => !onboarding.step && !trusted() && !exiting();
  createEffect(() => {
    if (!trusted() || onboarding.step || exiting() || opened) return;
    opened = true;
    client.setToolsEnabled(true);
    options.onReady();
  });
  const exit = () => {
    setExiting(true);
    client.setToolsEnabled(false);
    options.onExit();
  };
  useKeymap(
    {
      previous: () => setIndex(i => 1 - i),
      next: () => setIndex(i => 1 - i),
      submit: () => {
        if (index() === 0) return exit();
        client.trustWorkspace();
        setTrusted(true);
      },
      close: exit,
    },
    {isActive: showTrust},
  );
  return {
    onboarding,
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
  const wrap = (text: string) => wrapWords(text, Math.max(1, (props.width ?? terminal().columns) - 2)).join('\n');
  return (
    <Show
      when={!props.state.onboarding.step}
      fallback={
        <Onboarding step={props.state.onboarding.step!} finish={props.state.onboarding.finish} width={props.width} />
      }
    >
      <Show when={props.state.showTrust}>
        <Panel width={props.width} ruleStyle="dialog" accent={color('warning')} title="Accessing workspace:">
          <Box height={1} />
          <TextLine bold>{props.state.workspace}</TextLine>
          <Box height={1} />
          <TextLine>
            {wrap(
              "Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source project, or work from your team). If not, take a moment to review what's in this folder first.",
            )}
          </TextLine>
          <Box height={1} />
          <TextLine>Cosmew will be able to read, edit, and execute files here.</TextLine>
          <Box height={1} />
          <TextLine color={color('foregroundMuted')}>
            {wrap('Consent is remembered for this workspace and does not grant individual tool permissions.')}
          </TextLine>
          <Box height={1} />
          <TextLine color={color('foregroundMuted')}>Security guide</TextLine>
          <Box height={1} />
          {['No, exit', 'Yes, I trust this folder'].map((label, i) => (
            <TextLine
              color={props.state.index === i ? ui.color('selected') : undefined}
            >{`${props.state.index === i ? '❯' : ' '} ${label}`}</TextLine>
          ))}
          <Box height={1} />
          <TextLine color={color('foregroundMuted')}>Enter to confirm · Esc to cancel</TextLine>
        </Panel>
      </Show>
    </Show>
  );
}
