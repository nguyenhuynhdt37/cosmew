/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import {DialogBody, DialogFrame} from '../../ui/dialog/dialog-layout';
import {ClickableFooterBar} from '../../ui/layout/action-bar';
import {Box} from '../../ui/primitives/primitives';
import {safeText, TextLine, truncatePath} from '../../ui/primitives/text-line';
import {Onboarding} from '../onboarding/main';
import type {StartupGateProps} from './types';
import {useStartupGateView} from './use-startup-gate';

export {useStartupGate} from './use-startup-gate';
export type {StartupGateOptions, StartupGateProps, StartupGateState} from './types';

export function StartupGate(props: StartupGateProps) {
  const vm = useStartupGateView(props);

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
            languageNotice={props.state.onboarding.languageNotice}
            finish={props.state.onboarding.finish}
            back={props.state.canGoBack ? props.state.back : undefined}
            onExit={props.state.exit}
            width={props.width}
          />
        }
      >
        <Show when={props.state.showTrust}>
          <DialogFrame
            width={vm.width()}
            accent={vm.color('warning')}
            header={{title: vm.copy().title, subtitle: props.state.progress}}
            subject={<TextLine bold>{truncatePath(safeText(props.state.workspace), vm.width() - 2)}</TextLine>}
            body={
              <DialogBody>
                <TextLine>{vm.copy().enablesTools}</TextLine>
                <TextLine>{vm.copy().actions}</TextLine>
                <TextLine>{vm.copy().grants}</TextLine>
                <TextLine color={vm.color('foregroundMuted')}>{vm.copy().remembers}</TextLine>
              </DialogBody>
            }
            options={
              <Box flexDirection="column" marginTop={vm.spacious() ? 1 : 0}>
                {vm.copy().choices.map((label, i) => (
                  <Box onMouseDown={event => vm.handleChoiceClick(i, event)}>
                    <TextLine
                      bold={props.state.index === i}
                      color={props.state.index === i ? vm.ui.color('selected') : undefined}
                    >
                      {`${props.state.index === i ? '❯' : ' '} ${label}`}
                    </TextLine>
                  </Box>
                ))}
              </Box>
            }
            footer={<ClickableFooterBar isActive={props.state.showTrust} wrap items={vm.footerItems()} />}
          />
        </Show>
      </Show>
    </>
  );
}
