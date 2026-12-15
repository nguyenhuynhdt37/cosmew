/** @jsxImportSource @opentui/solid */
import {Show, type Accessor} from 'solid-js';
import type {MouseEvent} from '@opentui/core';
import type {JSX} from '@opentui/solid';
import type {DisplayMode} from '@cosmew/sdk';
import type {ClientStatus} from '../contexts/client';
import {useInputEnabled} from '../contexts/input-scope';
import type {ThemeValue} from '../contexts/theme';
import {useUiLanguage} from '../contexts/ui-language';
import type {ComposerController} from '../features/composer/use-composer';
import type {ComposerFooterAction, UpdateBannerState} from '../features/composer/status/types';
import {ComposerView} from '../features/composer/main';
import {Plan, type usePlan} from '../features/plan/main';
import {isThinking} from '../features/transcript/model';
import type {useTranscript} from '../features/transcript/use-transcript';
import {describeActiveProgress} from '../features/transcript/progress';
import type {SessionUsageDisplay} from '../features/usage/logic';
import {Box} from '../ui/primitives/primitives';
import {Spinner, spinnerTip} from '../ui/feedback/spinner';
import {TextLine} from '../ui/primitives/text-line';

export {ShellTranscriptPane, type ShellTranscriptPaneProps} from './shell-transcript-pane';

function isPrimaryClick(event: MouseEvent): boolean {
  return (
    (event.button === undefined || event.button === 0) &&
    !event.modifiers?.shift &&
    !event.modifiers?.alt &&
    !event.modifiers?.ctrl
  );
}

export interface ShellComposerPaneProps {
  theme: ThemeValue;
  status: Accessor<ClientStatus>;
  terminal: Accessor<{columns: number; rows: number}>;
  fullscreen: () => boolean;
  displayMode?: Accessor<DisplayMode>;
  hideSessionTitle?: Accessor<boolean>;
  composerSlot?: JSX.Element;
  planSlot?: JSX.Element;
  statusSlot?: JSX.Element;
  composer: ComposerController;
  sessionUsage: Accessor<SessionUsageDisplay>;
  toastInTranscript: () => boolean;
  transcriptHint?: string;
  warning?: string;
  updateBanner?: UpdateBannerState | null;
  textSelection: Accessor<boolean>;
  selectionMessage: () => string;
  goalChip?: {label: string; active: boolean};
  activity: Accessor<ReturnType<typeof useTranscript>['items'][number] | undefined>;
  activityTick: Accessor<number>;
  activityPhase: Accessor<ClientStatus['phase']>;
  userTurnCount: Accessor<number>;
  submissionBusy: boolean;
  plan: ReturnType<typeof usePlan>;
  onFooterAction?: (action: ComposerFooterAction) => void;
  onSandboxClick?: () => void;
  onSessionModeClick?: () => void;
  onWarningClick?: () => void;
  onUpdateClick?: () => void;
  onUpdateDismiss?: () => void;
}

export function ShellComposerPane(props: ShellComposerPaneProps) {
  const {language} = useUiLanguage();
  const inputEnabled = useInputEnabled();
  return (
    <>
      <Show when={props.status().sessionTitle && !props.hideSessionTitle?.()}>
        <TextLine color={props.theme.color('foregroundMuted')}>{props.status().sessionTitle ?? ''}</TextLine>
      </Show>
      <Show when={props.textSelection()}>
        <Box width={props.terminal().columns} paddingLeft={props.terminal().columns >= 4 ? 2 : 0} flexShrink={0}>
          <TextLine
            width={Math.max(1, props.terminal().columns - (props.terminal().columns >= 4 ? 2 : 0))}
            wrap="truncate-end"
            color={props.theme.color('info')}
          >
            {`ℹ ${props.selectionMessage()}`}
          </TextLine>
        </Box>
      </Show>
      <Show when={!props.fullscreen() && props.warning}>
        {text => (
          <Box width={props.terminal().columns} paddingLeft={props.terminal().columns >= 4 ? 2 : 0} flexShrink={0}>
            <TextLine
              width={Math.max(1, props.terminal().columns - (props.terminal().columns >= 4 ? 2 : 0))}
              color={props.theme.color('warning')}
              onMouseDown={
                props.onWarningClick
                  ? event => {
                      if (!inputEnabled() || !isPrimaryClick(event)) return;
                      event.stopPropagation();
                      props.onWarningClick?.();
                    }
                  : undefined
              }
            >
              {text()
                .split('\n')
                .map(line => `⚠ ${line}`)
                .join('\n')}
            </TextLine>
          </Box>
        )}
      </Show>
      {props.composerSlot ?? (
        <ComposerView
          controller={props.composer}
          usage={props.sessionUsage()}
          toastInTranscript={props.toastInTranscript()}
          width={props.terminal().columns}
          maxRows={props.fullscreen() && props.terminal().rows < 16 ? 1 : 6}
          showHints={!props.fullscreen() || props.terminal().rows >= 12}
          fullscreen={props.fullscreen()}
          displayMode={props.displayMode?.()}
          transcriptHint={props.transcriptHint}
          warning={props.warning}
          updateBanner={props.updateBanner}
          goalChip={props.goalChip}
          onFooterAction={props.onFooterAction}
          onSandboxClick={props.onSandboxClick}
          onSessionModeClick={props.onSessionModeClick}
          onWarningClick={props.onWarningClick}
          onUpdateClick={props.onUpdateClick}
          onUpdateDismiss={props.onUpdateDismiss}
          activity={
            <Show when={props.activity()}>
              {item => (
                <Box flexDirection="column">
                  <Spinner
                    startedAt={item().startedAt}
                    animationTime={props.activityTick}
                    tokens={item().usage?.outputTokens ?? undefined}
                    effort={props.status().reasoningEffort ?? undefined}
                    thinking={props.activityPhase() === 'reasoning' || isThinking(item())}
                    verb={describeActiveProgress(item(), props.activityPhase(), isThinking(item()), language()).verb}
                    tip={spinnerTip(props.userTurnCount(), language())}
                    width={props.terminal().columns}
                  />
                  <Show when={!props.planSlot && props.submissionBusy && props.plan.todosVisible}>
                    <Plan plan={props.plan.plan} width={props.terminal().columns} />
                  </Show>
                </Box>
              )}
            </Show>
          }
        />
      )}
      {props.statusSlot}
    </>
  );
}
