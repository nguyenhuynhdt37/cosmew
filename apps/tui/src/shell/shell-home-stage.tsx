/** @jsxImportSource @opentui/solid */
import {ComposerView} from '../features/composer/main';
import {HomeStage} from '../features/welcome/home-stage';
import type {ShellController} from './types';

export interface ShellHomeStageProps {
  controller: ShellController;
}

export function ShellHomeStage(props: ShellHomeStageProps) {
  return (
    <HomeStage
      status={props.controller.status()}
      width={props.controller.terminal().columns}
      rows={props.controller.terminal().rows}
      stageWidth={props.controller.homeStageWidth()}
      displayMode={props.controller.display.displayMode()}
      updateAvailable={props.controller.updateBanner.welcomeUpdateHint()}
      recentSessions={props.controller.heroMetadata()?.recentSessions}
      skillCount={props.controller.heroMetadata()?.skillCount}
      mcpConnected={props.controller.heroMetadata()?.mcpConnected}
      mcpTotal={props.controller.heroMetadata()?.mcpTotal}
      animateMascot={props.controller.animateMascot()}
      autocompleteOpen={props.controller.composer.items.length > 0}
      notices={props.controller.notices.notices()}
      toast={
        !props.controller.composer.exitKey && props.controller.composer.toast
          ? props.controller.composer.toast
          : undefined
      }
      warning={props.controller.chrome.warning()}
      exitKey={props.controller.composer.exitKey}
      textSelection={props.controller.textSelection()}
      selectionMessage={props.controller.chrome.selectionMessage()}
      sandboxBlockedOperations={props.controller.status().sandboxBlockedOperations}
      goalChip={props.controller.goalChip()}
      onCommand={props.controller.canUseHero() ? props.controller.runCommand : undefined}
      onResumeSession={
        props.controller.canUseHero() ? sessionId => props.controller.runCommand(`/resume ${sessionId}`) : undefined
      }
      onPrefill={props.controller.canUseHero() ? props.controller.chrome.prefillDraft : undefined}
      onCycleMode={props.controller.canUseHero() ? props.controller.chrome.handleHeroCycleMode : undefined}
      onWarningClick={props.controller.chrome.handleWarningClick}
      onSandboxClick={props.controller.chrome.handleSandboxClick}
      onGoalClick={props.controller.chrome.handleGoalClick}
      composer={
        <ComposerView
          controller={props.controller.composer}
          usage={props.controller.sessionUsage()}
          toastInTranscript
          width={props.controller.homeStageWidth()}
          maxRows={props.controller.terminal().rows < 30 ? 3 : 6}
          showHints={false}
          fullscreen
          heroStage
          displayMode={props.controller.display.displayMode()}
          warning={props.controller.chrome.warning()}
          updateBanner={props.controller.updateBanner.visibleUpdateBanner()}
          goalChip={props.controller.goalChip()}
          onFooterAction={props.controller.chrome.handleFooterAction}
          onSandboxClick={props.controller.chrome.handleSandboxClick}
          onSessionModeClick={props.controller.chrome.handleSessionModeClick}
          onWarningClick={props.controller.chrome.handleWarningClick}
          onUpdateClick={props.controller.chrome.handleUpdateClick}
          onUpdateDismiss={props.controller.updateBanner.dismissUpdateBanner}
        />
      }
    />
  );
}
