/** @jsxImportSource @opentui/solid */
import {Box} from '../../../ui/primitives/primitives';
import type {HomeStageProps} from '../types';
import {HomeStageBottomBar, HomeStageTopBar} from './bars';
import {useHomeStage} from './helpers';
import {
  HomeStageActionCta,
  HomeStageBrand,
  HomeStageEnvironmentStrip,
  HomeStageNotices,
  HomeStageQuickActions,
  HomeStageSessionSection,
  HomeStageWarning,
} from './panels';

export type {HomeStageProps} from '../types';

/**
 * Màn hình khởi đầu toàn màn hình căn giữa (Phương án A — bố cục tập trung lấy cảm hứng từ OpenCode/Codex).
 * Neo dấu hiệu thương hiệu, hộp soạn thảo chính, thao tác nhanh và các session gần đây
 * gọn gàng ở giữa terminal Fullscreen rộng cùng thanh trên và dưới 1 dòng tinh gọn.
 */
export function HomeStage(props: HomeStageProps) {
  const stage = useHomeStage(props);

  return (
    <Box width={props.width} height={props.rows} flexDirection="column" flexShrink={0} overflow="hidden">
      <HomeStageTopBar
        width={props.width}
        pad={stage.layout().pad}
        barWidth={stage.layout().barWidth}
        resolvedVersion={stage.resolvedVersion()}
        latestUpdate={stage.latestUpdate()}
        readyColor={stage.ui.color(stage.state().readyRole)}
        readiness={stage.state().readiness}
        action={stage.state().action}
        connected={stage.state().connected}
        workspace={props.status.workspace}
        viewLabel={stage.viewLabel()}
        onCommand={props.onCommand}
        trigger={stage.trigger}
      />
      <Box
        width={props.width}
        flexGrow={1}
        flexShrink={1}
        minHeight={0}
        flexDirection="column"
        alignItems="center"
        justifyContent="center"
        overflow="hidden"
      >
        <Box width={stage.layout().stageWidth} flexDirection="column" flexShrink={0}>
          <HomeStageBrand
            stageWidth={stage.layout().stageWidth}
            mascotWidth={stage.layout().mascotWidth}
            wordmarkColors={stage.wordmarkColors()}
            animateMascot={props.animateMascot}
          />
          <HomeStageEnvironmentStrip
            stageWidth={stage.layout().stageWidth}
            model={stage.state().model}
            connected={stage.state().connected}
            accountAlias={stage.state().account?.alias}
            permissions={stage.permissions()}
            extensionsText={stage.extensionsText()}
            mcpTotal={props.mcpTotal}
            onCommand={props.onCommand}
            onCycleMode={props.onCycleMode}
            trigger={stage.trigger}
          />
          <HomeStageActionCta
            stageWidth={stage.layout().stageWidth}
            action={stage.state().action}
            connected={stage.state().connected}
            onCommand={props.onCommand}
            trigger={stage.trigger}
          />
          <Box width={stage.layout().stageWidth} marginTop={1} flexDirection="column" flexShrink={0}>
            {props.composer}
          </Box>
          <HomeStageWarning
            stageWidth={stage.layout().stageWidth}
            exitKey={props.exitKey}
            warning={props.warning}
            onWarningClick={props.onWarningClick}
            trigger={stage.trigger}
          />
          <HomeStageQuickActions
            stageWidth={stage.layout().stageWidth}
            actions={stage.visibleQuickActions()}
            onTriggerQuick={stage.triggerQuick}
          />
          <HomeStageNotices stageWidth={stage.layout().stageWidth} notices={props.notices} toast={props.toast} />
          <HomeStageSessionSection
            stageWidth={stage.layout().stageWidth}
            recent={stage.recent()}
            showStarters={stage.showStarters()}
            onCommand={props.onCommand}
            onResumeSession={props.onResumeSession}
            onPrefill={props.onPrefill}
            trigger={stage.trigger}
          />
        </Box>
      </Box>
      <HomeStageBottomBar
        width={props.width}
        pad={stage.layout().pad}
        barWidth={stage.layout().barWidth}
        exitKey={props.exitKey}
        textSelection={props.textSelection}
        selectionMessage={props.selectionMessage}
        modeColor={stage.modeColor()}
        modeLabel={stage.modeInfo().label}
        model={stage.state().model}
        sandboxEnabled={Boolean(props.status.sandbox?.enabled)}
        sandboxBlockedOperations={props.sandboxBlockedOperations}
        goalChip={props.goalChip}
        onCommand={props.onCommand}
        onCycleMode={props.onCycleMode}
        onSandboxClick={props.onSandboxClick}
        onGoalClick={props.onGoalClick}
        trigger={stage.trigger}
      />
    </Box>
  );
}
