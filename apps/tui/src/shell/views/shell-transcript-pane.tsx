/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {DiffSidePanel} from '../../features/diff/panel/main';
import {StartupGate} from '../../features/startup-gate/main';
import {transcriptPlainText} from '../../features/transcript/model';
import {TranscriptViewport} from '../../features/transcript/viewport/main';
import {splitEditorCommand} from '../../platform/editor';
import {LiveDialog} from '../../ui/dialog/dialog-layout';
import {NoticeLine, Notices} from '../../ui/feedback/notices';
import {Box} from '../../ui/primitives/primitives';
import type {ShellController} from '../types';
import {DetailedOverlayBanner, ShellSelectionBanner} from './detailed-overlay-banner';
import {ShellTranscriptWelcome} from './shell-home-stage';

export interface ShellTranscriptPaneProps {
  controller: ShellController;
  slot?: JSX.Element;
  suspend?: (work: () => void | Promise<void>) => Promise<void>;
  writeTranscript?: (text: string) => void;
}

export function ShellTranscriptPane(props: ShellTranscriptPaneProps) {
  const inlineToast = () =>
    props.controller.toastInTranscript() && !props.controller.composer.exitKey ? props.controller.composer.toast : '';
  const autocompleteRows = () =>
    props.controller.composer.items.length > 0
      ? 1 + Math.min(props.controller.composer.items.length, props.controller.terminal().rows < 16 ? 3 : 5)
      : 0;
  const effectiveHeroRows = () =>
    Math.max(1, props.controller.heroRows() - autocompleteRows() - (inlineToast() ? 1 : 0));
  const inlineScrollback = () => props.controller.inlineScrollbackActive() && !props.controller.detail.detailed;
  const displayedItems = () => (inlineScrollback() ? props.controller.liveItems() : props.controller.transcript.items);
  const hasInlineNotices = () => props.controller.notices.notices().length > 0 || Boolean(inlineToast());
  const collapseInlinePane = () =>
    inlineScrollback() &&
    props.controller.ready() &&
    (Boolean(props.controller.overlay.active) || (displayedItems().length === 0 && !hasInlineNotices()));
  const inlineNoticesOnly = () =>
    inlineScrollback() &&
    props.controller.ready() &&
    !props.controller.overlay.active &&
    displayedItems().length === 0 &&
    hasInlineNotices();
  const shrinkPane = () => collapseInlinePane() || inlineNoticesOnly();
  const paneFlex = () => (shrinkPane() ? 0 : props.controller.fullscreen() ? 1 : 0);
  const outerMinHeight = () =>
    shrinkPane()
      ? 0
      : props.controller.overlay.active && !props.controller.detail.detailed
        ? 1
        : props.controller.terminal().rows <= 10
          ? 0
          : 2;
  const mainWidth = () => props.controller.shellDiff.layout().mainWidth;
  const showTrailingNotices = () =>
    props.controller.scrollBack() <= 0 || Boolean(props.controller.overlay.active) || props.controller.detail.detailed;
  const showDiffPanel = () =>
    props.controller.ready() &&
    props.controller.shellDiff.layout().visible &&
    !props.controller.overlay.active &&
    !props.controller.detail.detailed;
  const viewportActive = () =>
    props.controller.detail.detailed ||
    (!props.controller.overlay.active && !props.controller.shellDiff.diffHasFocus());
  const activityKeys = () =>
    props.controller.detail.detailed ||
    (!props.controller.composer.draft.value && !props.controller.composer.shortcuts);
  const exitDetailed = () => props.controller.detail.setDetailed(false);
  const editorName = () =>
    splitEditorCommand(process.env.VISUAL || process.env.EDITOR || '')[0]
      ?.split(/[\\/]/)
      .pop() || undefined;
  const dialogWaiting = () =>
    Boolean(
      props.controller.client.listPendingPermissions().length ||
      props.controller.client.listPendingQuestions().length ||
      props.controller.client.pendingPlanApproval(),
    );

  const openTranscriptInEditor = () => {
    if (!(process.env.VISUAL || process.env.EDITOR || '').trim()) {
      props.controller.chrome.setViewerStatus('no $VISUAL/$EDITOR set');
      return;
    }
    void props.controller.chrome
      .externalEditor(transcriptPlainText(props.controller.transcript.snapshot()), true)
      .catch(() => props.controller.notices.addNotice('Could not open the editor.'));
  };

  const dumpTranscriptScrollback = () => {
    if (!props.suspend) {
      props.controller.notices.addNotice('The conversation is already in the terminal scrollback.');
      return;
    }
    void props.controller.chrome
      .runSuspended(() => {
        (props.writeTranscript ?? (text => process.stdout.write(text)))(
          `${transcriptPlainText(props.controller.transcript.snapshot())}\n`,
        );
      })
      .then(success => {
        if (success) props.controller.notices.addNotice('Conversation written to the terminal scrollback.');
      });
  };

  return (
    <Box
      flexDirection="row"
      flexGrow={paneFlex()}
      flexShrink={paneFlex()}
      minHeight={outerMinHeight()}
      maxHeight={collapseInlinePane() ? 0 : undefined}
      overflow={collapseInlinePane() || props.controller.fullscreen() ? 'hidden' : undefined}
      visible={
        !collapseInlinePane() && (!props.controller.overlay.active?.fullScreen || props.controller.detail.detailed)
      }
    >
      {props.slot ?? (
        <Box
          flexDirection="column"
          flexGrow={paneFlex()}
          flexShrink={paneFlex()}
          minHeight={shrinkPane() ? 0 : props.controller.terminal().rows <= 10 ? 0 : 1}
          onMouseDown={() => props.controller.shellDiff.blurIfFocused()}
        >
          <Show when={props.controller.ready() && inlineNoticesOnly()}>
            <Box flexDirection="column" width={mainWidth()} flexShrink={0}>
              <Notices notices={props.controller.notices.notices()} width={mainWidth()} />
              <Show when={inlineToast()}>{message => <NoticeLine text={message()} width={mainWidth()} />}</Show>
            </Box>
          </Show>
          <Show when={props.controller.ready() && !shrinkPane()}>
            <TranscriptViewport
              items={displayedItems()}
              tailStream={props.controller.transcript.tail}
              width={mainWidth()}
              detailed={props.controller.detail.detailed}
              verbose={props.controller.appliedVerbose()}
              inline={!props.controller.fullscreen()}
              isActive={viewportActive()}
              activityKeys={activityKeys()}
              showSpinner={false}
              showTurnDuration={props.controller.appliedShowTurnDuration()}
              model={props.controller.status().selection?.modelId}
              onActivityFocus={props.controller.setFocusedActivity}
              onScrollBack={props.controller.setScrollBack}
              onScrollInput={props.controller.transcript.sync}
              footerPrefix={
                props.controller.detail.detailed &&
                (props.controller.overlay.active || props.controller.textSelection()) ? (
                  <DetailedOverlayBanner controller={props.controller} />
                ) : undefined
              }
              viewerStatus={props.controller.chrome.viewerStatus()}
              working={props.controller.submissionBusy() || props.controller.composer.busy}
              dialogWaiting={dialogWaiting()}
              onExitDetailed={exitDetailed}
              editorName={editorName()}
              onOpenEditor={openTranscriptInEditor}
              onDumpScrollback={dumpTranscriptScrollback}
              trailing={
                <>
                  <Show when={showTrailingNotices()}>
                    <Notices notices={props.controller.notices.notices()} width={mainWidth()} />
                  </Show>
                  <Show when={inlineToast()}>{message => <NoticeLine text={message()} width={mainWidth()} />}</Show>
                </>
              }
            >
              <Show when={!inlineScrollback()}>
                <ShellTranscriptWelcome
                  controller={props.controller}
                  mainWidth={mainWidth()}
                  availableRows={effectiveHeroRows()}
                />
              </Show>
            </TranscriptViewport>
          </Show>
          <Show when={!props.controller.ready() && !props.controller.overlay.active}>
            <Show when={props.controller.textSelection()}>
              <ShellSelectionBanner controller={props.controller} />
            </Show>
            <Show
              when={props.controller.fullscreen()}
              fallback={<StartupGate state={props.controller.gate!} width={props.controller.terminal().columns} />}
            >
              <LiveDialog
                rows={Math.max(1, props.controller.terminal().rows - (props.controller.textSelection() ? 1 : 0))}
              >
                <StartupGate state={props.controller.gate!} width={props.controller.terminal().columns} />
              </LiveDialog>
            </Show>
          </Show>
        </Box>
      )}
      <Show when={showDiffPanel()}>
        <DiffSidePanel
          report={props.controller.shellDiff.diff.report()}
          width={props.controller.shellDiff.layout().panelWidth}
          height={props.controller.terminal().rows > 0 ? Math.max(1, props.controller.terminal().rows - 6) : undefined}
          isActive={!props.controller.overlay.active && !props.controller.detail.detailed}
          focused={props.controller.shellDiff.diffHasFocus()}
          onFocus={() => props.controller.shellDiff.setDiffFocused(true)}
          onBlur={() => props.controller.shellDiff.setDiffFocused(false)}
          onClose={props.controller.shellDiff.close}
          onNotice={props.controller.notices.addNotice}
          onChangeBase={base => void props.controller.shellDiff.diff.refresh(base)}
        />
      </Show>
    </Box>
  );
}
