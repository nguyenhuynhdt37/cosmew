/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import {useBindingLabel} from '../../../contexts/keymap';
import {useTheme} from '../../../contexts/theme';
import {Box, Text} from '../../../ui/primitives/primitives';
import {TextLine} from '../../../ui/primitives/text-line';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {contextLeft} from '../../status/logic';
import {sessionDisplayCost} from '../../usage/logic';
import type {ComposerViewModel} from '../hooks/use-composer-view-model';
import {SandboxBanner, SessionModeBanner, UpdateBanner} from '../status/banners';
import {ComposerFooter} from '../status/footer';
import {isPrimaryClick} from '../status/helpers';
import type {ComposerViewProps} from '../types';
import {ComposerHint} from './composer-hint';
import {ComposerTaskList} from './composer-overlays';

export interface ComposerStandardFooterProps {
  view: ComposerViewProps;
  vm: ComposerViewModel;
}

export function ComposerStandardFooter(props: ComposerStandardFooterProps) {
  const interruptKey = useBindingLabel('Chat', 'chat:cancel');
  const theme = useTheme();
  const ui = useUiTheme();
  const controller = () => props.view.controller;

  return (
    <>
      <Show when={!props.vm.compactExit() && props.vm.fullscreen() && props.view.warning}>
        <Box paddingLeft={2} width={props.vm.outerWidth()}>
          <TextLine
            width={Math.max(1, props.vm.outerWidth() - 2)}
            color={theme.color('warning')}
            onMouseDown={
              props.view.onWarningClick
                ? event => {
                    if (!props.vm.inputEnabled() || !isPrimaryClick(event)) return;
                    event.stopPropagation();
                    props.view.onWarningClick?.();
                  }
                : undefined
            }
          >
            {`⚠ ${props.view.warning}`}
          </TextLine>
        </Box>
      </Show>
      <Show
        when={
          !props.vm.compactExit() &&
          !controller().shortcuts &&
          props.vm.isActive() &&
          props.vm.showHints() &&
          (!controller().vimMode || controller().vimMode === 'INSERT')
        }
        fallback={
          <Show
            when={!props.vm.compactExit() && !controller().shortcuts && controller().vimMode}
            fallback={
              <Show when={!props.vm.compactExit() && props.vm.fullscreen() && !controller().shortcuts}>
                <Text> </Text>
              </Show>
            }
          >
            <Box width={props.vm.outerWidth()} paddingX={2} justifyContent="space-between" minWidth={0}>
              <Text color={ui.color('dim')}>{`-- ${controller().vimMode} --`}</Text>
              <Show when={controller().vimPending}>{pending => <Text color={ui.color('dim')}>{pending()}</Text>}</Show>
            </Box>
          </Show>
        }
      >
        <ComposerHint controller={controller()} width={props.vm.outerWidth()} bash={props.vm.mode() === 'bash'} />
      </Show>
      <SandboxBanner
        enabled={!props.vm.compactExit() && controller().status.sandbox.enabled}
        count={controller().status.sandboxBlockedOperations}
        isActive={props.vm.isActive()}
        onClick={props.view.onSandboxClick}
      />
      <SessionModeBanner
        mode={props.vm.compactExit() ? 'chat' : controller().status.mode}
        width={props.vm.outerWidth()}
        isActive={props.vm.isActive()}
        onClick={props.view.onSessionModeClick}
      />
      <UpdateBanner
        banner={props.vm.compactExit() ? undefined : props.view.updateBanner}
        width={props.vm.outerWidth()}
        isActive={props.vm.isActive()}
        onUpdate={props.view.onUpdateClick}
        onDismiss={props.view.onUpdateDismiss}
      />
      <ComposerTaskList
        controller={controller()}
        outerWidth={props.vm.outerWidth()}
        compactExit={props.vm.compactExit()}
      />
      <ComposerFooter
        mode={controller().status.permissionMode}
        bash={props.vm.mode() === 'bash'}
        busy={controller().busy}
        interruptKey={interruptKey()}
        model={controller().status.selection?.modelId}
        effort={props.vm.effort()}
        fastMode={controller().status.fastMode}
        costUSD={props.view.usage ? props.view.usage.costUSD : sessionDisplayCost(controller().status.usage)}
        showHelp={
          props.vm.isActive() &&
          !controller().draft.value &&
          (!controller().vimMode || controller().vimMode === 'NORMAL')
        }
        agents={0}
        shells={controller().tasks.length ? 0 : controller().backgroundShells}
        width={props.vm.outerWidth()}
        shortcuts={controller().shortcuts ? controller().shortcutColumns : undefined}
        exitKey={controller().exitKey}
        message={
          (props.view.toastInTranscript && controller().notice === controller().toast
            ? undefined
            : controller().notice) || controller().completionError
        }
        remaining={contextLeft(controller().context)}
        context={
          (props.view.usage ? props.view.usage.context : controller().status.usage?.responseContext) ?? undefined
        }
        transcriptHint={props.view.transcriptHint}
        goalChip={props.view.goalChip}
        displayMode={props.view.displayMode}
        isActive={props.vm.isActive()}
        onAction={props.view.onFooterAction}
      />
    </>
  );
}
