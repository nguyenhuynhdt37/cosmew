/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import type {MouseEvent} from '@opentui/core';
import type {JSX} from '@opentui/solid';
import {useInputEnabled} from '../../contexts/input-scope';
import {useUiLanguage} from '../../contexts/ui-language';
import {ComposerView} from '../../features/composer/main';
import {Plan} from '../../features/plan/main';
import {SideQuestionCard} from '../../features/side-question/main';
import {isThinking} from '../../features/transcript/model';
import {describeActiveProgress} from '../../features/transcript/progress';
import {Spinner, spinnerTip} from '../../ui/feedback/spinner';
import {Box} from '../../ui/primitives/primitives';
import {TextLine} from '../../ui/primitives/text-line';
import type {ShellController} from '../types';
import {ShellSelectionBanner} from './detailed-overlay-banner';

function isPrimaryClick(event: MouseEvent): boolean {
  return (
    (event.button === undefined || event.button === 0) &&
    !event.modifiers?.shift &&
    !event.modifiers?.alt &&
    !event.modifiers?.ctrl
  );
}

export interface ShellComposerPaneProps {
  controller: ShellController;
  composerSlot?: JSX.Element;
  planSlot?: JSX.Element;
  statusSlot?: JSX.Element;
}

export function ShellComposerPane(props: ShellComposerPaneProps) {
  const {language} = useUiLanguage();
  const inputEnabled = useInputEnabled();
  return (
    <>
      <Show when={props.controller.status().sessionTitle && !props.controller.showContextHeader()}>
        <TextLine color={props.controller.theme.color('foregroundMuted')}>
          {props.controller.status().sessionTitle ?? ''}
        </TextLine>
      </Show>
      <Show when={props.controller.textSelection()}>
        <ShellSelectionBanner controller={props.controller} />
      </Show>
      <Show when={!props.controller.fullscreen() && props.controller.chrome.warning()}>
        {text => (
          <Box
            width={props.controller.terminal().columns}
            paddingLeft={props.controller.terminal().columns >= 4 ? 2 : 0}
            flexShrink={0}
          >
            <TextLine
              width={Math.max(
                1,
                props.controller.terminal().columns - (props.controller.terminal().columns >= 4 ? 2 : 0),
              )}
              color={props.controller.theme.color('warning')}
              onMouseDown={event => {
                if (!inputEnabled() || !isPrimaryClick(event)) return;
                event.stopPropagation();
                props.controller.chrome.handleWarningClick();
              }}
            >
              {text()
                .split('\n')
                .map(line => `⚠ ${line}`)
                .join('\n')}
            </TextLine>
          </Box>
        )}
      </Show>
      <Show
        when={
          !props.controller.overlay.active && !props.controller.detail.detailed && props.controller.sideQuestion.open()
        }
      >
        <SideQuestionCard
          state={props.controller.sideQuestion.state()}
          width={props.controller.terminal().columns}
          terminalRows={
            props.controller.terminal().rows > 0
              ? props.controller.terminal().rows
              : props.controller.terminal().terminalRows
          }
          submissionBusy={props.controller.submissionBusy()}
        />
      </Show>
      {props.composerSlot ?? (
        <ComposerView
          controller={props.controller.composer}
          usage={props.controller.sessionUsage()}
          toastInTranscript={props.controller.toastInTranscript()}
          width={props.controller.terminal().columns}
          maxRows={props.controller.fullscreen() && props.controller.terminal().rows < 16 ? 1 : 6}
          showHints={!props.controller.fullscreen() || props.controller.terminal().rows >= 12}
          fullscreen={props.controller.fullscreen()}
          displayMode={props.controller.display.displayMode()}
          transcriptHint={props.controller.transcriptHint()}
          warning={props.controller.chrome.warning()}
          updateBanner={props.controller.updateBanner.visibleUpdateBanner()}
          goalChip={props.controller.goalChip()}
          onFooterAction={props.controller.chrome.handleFooterAction}
          onSandboxClick={props.controller.chrome.handleSandboxClick}
          onSessionModeClick={props.controller.chrome.handleSessionModeClick}
          onWarningClick={props.controller.chrome.handleWarningClick}
          onUpdateClick={props.controller.chrome.handleUpdateClick}
          onUpdateDismiss={props.controller.updateBanner.dismissUpdateBanner}
          activity={
            <Show when={props.controller.activity()}>
              {item => (
                <Box flexDirection="column">
                  <Spinner
                    startedAt={item().startedAt}
                    animationTime={props.controller.activityTick}
                    tokens={item().usage?.outputTokens ?? undefined}
                    effort={props.controller.status().reasoningEffort ?? undefined}
                    thinking={props.controller.activityPhase() === 'reasoning' || isThinking(item())}
                    verb={
                      describeActiveProgress(item(), props.controller.activityPhase(), isThinking(item()), language())
                        .verb
                    }
                    tip={spinnerTip(props.controller.userTurnCount(), language())}
                    width={props.controller.terminal().columns}
                  />
                  <Show
                    when={!props.planSlot && props.controller.submissionBusy() && props.controller.plan.todosVisible}
                  >
                    <Plan plan={props.controller.plan.plan} width={props.controller.terminal().columns} />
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
