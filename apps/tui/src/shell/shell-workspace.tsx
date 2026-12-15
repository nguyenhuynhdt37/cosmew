/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import {InputScope} from '../contexts/input-scope';
import {Notices} from '../ui/feedback/notices';
import {Box} from '../ui/primitives/primitives';
import {FullscreenContextHeader} from './context-header';
import {ShellComposerPane, ShellTranscriptPane} from './shell-views';
import type {ShellController, SolidAppSlots} from './types';

export interface ShellWorkspaceProps {
  controller: ShellController;
  slots?: SolidAppSlots;
  suspend?: (work: () => void | Promise<void>) => Promise<void>;
  writeTranscript?: (text: string) => void;
}

export function ShellWorkspace(props: ShellWorkspaceProps) {
  return (
    <>
      <Show when={props.controller.showContextHeader()}>
        <FullscreenContextHeader
          workspace={props.controller.status().workspace}
          sessionTitle={props.controller.status().sessionTitle ?? undefined}
          diffFiles={props.controller.shellDiff.headerDiffSummary().files}
          diffAdditions={props.controller.shellDiff.headerDiffSummary().additions}
          diffDeletions={props.controller.shellDiff.headerDiffSummary().deletions}
          diffOpen={props.controller.shellDiff.diffOpen()}
          runningTasks={Math.max(props.controller.composer.tasks.length, props.controller.composer.backgroundShells)}
          taskBreakdown={props.controller.composer.taskBreakdown}
          displayMode={props.controller.display.displayMode()}
          width={props.controller.terminal().columns}
          onAction={props.controller.chrome.handleHeaderAction}
        />
      </Show>
      <ShellTranscriptPane
        slot={props.slots?.transcript}
        client={props.controller.client}
        theme={props.controller.theme}
        overlay={props.controller.overlay}
        status={props.controller.status}
        terminal={props.controller.terminal}
        fullscreen={props.controller.fullscreen}
        displayMode={props.controller.display.displayMode}
        inlineScrollbackActive={props.controller.inlineScrollbackActive}
        liveItems={props.controller.liveItems}
        ready={props.controller.ready}
        detailed={() => props.controller.detail.detailed}
        verbose={props.controller.appliedVerbose}
        showTurnDuration={props.controller.appliedShowTurnDuration}
        diffHasFocus={props.controller.shellDiff.diffHasFocus}
        diffVisible={props.controller.shellDiff.layout().visible}
        diffPanelWidth={props.controller.shellDiff.layout().panelWidth}
        mainWidth={props.controller.shellDiff.layout().mainWidth}
        diff={props.controller.shellDiff.diff}
        transcript={props.controller.transcript}
        composer={props.controller.composer}
        notices={props.controller.notices}
        gate={props.controller.gate}
        viewerStatus={props.controller.chrome.viewerStatus}
        setViewerStatus={props.controller.chrome.setViewerStatus}
        working={props.controller.submissionBusy() || props.controller.composer.busy}
        textSelection={props.controller.textSelection}
        selectionMessage={props.controller.chrome.selectionMessage}
        toastInTranscript={props.controller.toastInTranscript}
        scrollBack={props.controller.scrollBack}
        showHero={props.controller.showHero}
        heroRows={props.controller.heroRows}
        heroMetadata={props.controller.heroMetadata}
        updateAvailable={props.controller.updateBanner.welcomeUpdateHint}
        canUseHero={props.controller.canUseHero}
        animateMascot={props.controller.animateMascot}
        onActivityFocus={props.controller.setFocusedActivity}
        onScrollBack={props.controller.setScrollBack}
        onExitDetailed={() => props.controller.detail.setDetailed(false)}
        externalEditor={props.controller.chrome.externalEditor}
        suspend={props.suspend}
        runSuspended={props.controller.chrome.runSuspended}
        writeTranscript={props.writeTranscript}
        onCommand={props.controller.runCommand}
        onPrefill={props.controller.chrome.prefillDraft}
        onCycleMode={props.controller.chrome.handleTranscriptCycleMode}
        onSetDiffOpen={props.controller.shellDiff.setDiffOpen}
        onSetDiffFocused={props.controller.shellDiff.setDiffFocused}
      />
      {props.slots?.plan}
      <Show when={props.controller.ready()}>
        <InputScope active={!props.controller.overlay.active && !props.controller.detail.detailed}>
          <Box
            flexDirection="column"
            flexShrink={0}
            visible={!props.controller.overlay.active && !props.controller.detail.detailed}
            maxHeight={props.controller.overlay.active || props.controller.detail.detailed ? 0 : undefined}
            overflow="hidden"
            onMouseDown={() => {
              props.controller.shellDiff.blurIfFocused();
            }}
          >
            <Show
              when={
                props.controller.scrollBack() > 0 &&
                !props.controller.overlay.active &&
                !props.controller.detail.detailed &&
                props.controller.notices.notices().length > 0
              }
            >
              <Notices notices={props.controller.notices.notices()} width={props.controller.terminal().columns} />
            </Show>
            <ShellComposerPane
              theme={props.controller.theme}
              status={props.controller.status}
              terminal={props.controller.terminal}
              fullscreen={props.controller.fullscreen}
              displayMode={props.controller.display.displayMode}
              hideSessionTitle={props.controller.showContextHeader}
              composerSlot={props.slots?.composer}
              planSlot={props.slots?.plan}
              statusSlot={props.slots?.status}
              composer={props.controller.composer}
              sessionUsage={props.controller.sessionUsage}
              toastInTranscript={props.controller.toastInTranscript}
              transcriptHint={props.controller.transcriptHint()}
              warning={props.controller.chrome.warning()}
              updateBanner={props.controller.updateBanner.visibleUpdateBanner()}
              textSelection={props.controller.textSelection}
              selectionMessage={props.controller.chrome.selectionMessage}
              goalChip={props.controller.goalChip()}
              activity={props.controller.activity}
              activityTick={props.controller.activityTick}
              activityPhase={props.controller.activityPhase}
              userTurnCount={props.controller.userTurnCount}
              submissionBusy={props.controller.submissionBusy()}
              plan={props.controller.plan}
              onFooterAction={props.controller.chrome.handleFooterAction}
              onSandboxClick={props.controller.chrome.handleSandboxClick}
              onSessionModeClick={props.controller.chrome.handleSessionModeClick}
              onWarningClick={props.controller.chrome.handleWarningClick}
              onUpdateClick={props.controller.chrome.handleUpdateClick}
              onUpdateDismiss={props.controller.updateBanner.dismissUpdateBanner}
            />
          </Box>
        </InputScope>
      </Show>
    </>
  );
}
