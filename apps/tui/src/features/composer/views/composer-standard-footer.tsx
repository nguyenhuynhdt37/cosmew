/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import type {DisplayMode} from '@cosmew/sdk';
import {sessionDisplayCost, type SessionUsageDisplay} from '../../usage/logic';
import {useBindingLabel} from '../../../contexts/keymap';
import {useTheme} from '../../../contexts/theme';
import {Box, Text} from '../../../ui/primitives/primitives';
import {TextLine} from '../../../ui/primitives/text-line';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {ComposerFooter} from '../status/footer';
import {SandboxBanner, SessionModeBanner, UpdateBanner} from '../status/banners';
import {contextLeft} from '../../status/logic';
import {isPrimaryClick} from '../status/helpers';
import type {ComposerFooterAction, UpdateBannerState} from '../status/types';
import type {ComposerController} from '../use-composer';
import {ComposerHint} from './composer-hint';
import {ComposerTaskList} from './composer-overlays';

export interface ComposerStandardFooterProps {
  controller: ComposerController;
  outerWidth: number;
  compactExit: boolean;
  fullscreen: boolean;
  isActive: boolean;
  inputEnabled: boolean;
  showHints: boolean;
  mode: 'bash' | 'prompt';
  effort: string;
  usage?: SessionUsageDisplay;
  warning?: string;
  transcriptHint?: string;
  goalChip?: {label: string; active: boolean};
  displayMode?: DisplayMode;
  updateBanner?: UpdateBannerState | null;
  toastInTranscript?: boolean;
  onFooterAction?: (action: ComposerFooterAction) => void;
  onSandboxClick?: () => void;
  onSessionModeClick?: () => void;
  onWarningClick?: () => void;
  onUpdateClick?: () => void;
  onUpdateDismiss?: () => void;
}

export function ComposerStandardFooter(props: ComposerStandardFooterProps) {
  const interruptKey = useBindingLabel('Chat', 'chat:cancel');
  const theme = useTheme();
  const ui = useUiTheme();

  return (
    <>
      <Show when={!props.compactExit && props.fullscreen && props.warning}>
        <Box paddingLeft={2} width={props.outerWidth}>
          <TextLine
            width={Math.max(1, props.outerWidth - 2)}
            color={theme.color('warning')}
            onMouseDown={
              props.onWarningClick
                ? event => {
                    if (!props.inputEnabled || !isPrimaryClick(event)) return;
                    event.stopPropagation();
                    props.onWarningClick?.();
                  }
                : undefined
            }
          >
            {`⚠ ${props.warning}`}
          </TextLine>
        </Box>
      </Show>
      <Show
        when={
          !props.compactExit &&
          !props.controller.shortcuts &&
          props.isActive &&
          props.showHints &&
          (!props.controller.vimMode || props.controller.vimMode === 'INSERT')
        }
        fallback={
          <Show
            when={!props.compactExit && !props.controller.shortcuts && props.controller.vimMode}
            fallback={
              <Show when={!props.compactExit && props.fullscreen && !props.controller.shortcuts}>
                <Text> </Text>
              </Show>
            }
          >
            <Box width={props.outerWidth} paddingX={2} justifyContent="space-between" minWidth={0}>
              <Text color={ui.color('dim')}>{`-- ${props.controller.vimMode} --`}</Text>
              <Show when={props.controller.vimPending}>
                {pending => <Text color={ui.color('dim')}>{pending()}</Text>}
              </Show>
            </Box>
          </Show>
        }
      >
        <ComposerHint controller={props.controller} width={props.outerWidth} bash={props.mode === 'bash'} />
      </Show>
      <SandboxBanner
        enabled={!props.compactExit && props.controller.status.sandbox.enabled}
        count={props.controller.status.sandboxBlockedOperations}
        isActive={props.isActive}
        onClick={props.onSandboxClick}
      />
      <SessionModeBanner
        mode={props.compactExit ? 'chat' : props.controller.status.mode}
        width={props.outerWidth}
        isActive={props.isActive}
        onClick={props.onSessionModeClick}
      />
      <UpdateBanner
        banner={props.compactExit ? undefined : props.updateBanner}
        width={props.outerWidth}
        isActive={props.isActive}
        onUpdate={props.onUpdateClick}
        onDismiss={props.onUpdateDismiss}
      />
      <ComposerTaskList controller={props.controller} outerWidth={props.outerWidth} compactExit={props.compactExit} />
      <ComposerFooter
        mode={props.controller.status.permissionMode}
        bash={props.mode === 'bash'}
        busy={props.controller.busy}
        interruptKey={interruptKey()}
        model={props.controller.status.selection?.modelId}
        effort={props.effort}
        fastMode={props.controller.status.fastMode}
        costUSD={props.usage ? props.usage.costUSD : sessionDisplayCost(props.controller.status.usage)}
        showHelp={
          props.isActive &&
          !props.controller.draft.value &&
          (!props.controller.vimMode || props.controller.vimMode === 'NORMAL')
        }
        agents={0}
        shells={props.controller.tasks.length ? 0 : props.controller.backgroundShells}
        width={props.outerWidth}
        shortcuts={props.controller.shortcuts ? props.controller.shortcutColumns : undefined}
        exitKey={props.controller.exitKey}
        message={
          (props.toastInTranscript && props.controller.notice === props.controller.toast
            ? undefined
            : props.controller.notice) || props.controller.completionError
        }
        remaining={contextLeft(props.controller.context)}
        context={(props.usage ? props.usage.context : props.controller.status.usage?.responseContext) ?? undefined}
        transcriptHint={props.transcriptHint}
        goalChip={props.goalChip}
        displayMode={props.displayMode}
        isActive={props.isActive}
        onAction={props.onFooterAction}
      />
    </>
  );
}
