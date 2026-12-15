/** @jsxImportSource @opentui/solid */
import {createMemo, For, Show} from 'solid-js';
import type {MouseEvent} from '@opentui/core';
import {version} from '../../../package.json';
import {
  COSMEW_WORDMARK,
  fitCellWidth,
  formatExtensionsSummary,
  heroWordmarkColors,
  permissionModeBadge,
} from './hero-logic';
import {cosmewMascotWidth} from '../../theme/cosmew-mascot';
import {useInputEnabled} from '../../contexts/input-scope';
import {useTheme} from '../../contexts/theme';
import {useTranslateText, useUiLanguage} from '../../contexts/ui-language';
import {Box, Text} from '../../ui/primitives/primitives';
import {safeText} from '../../ui/primitives/text-line';
import {useUiTheme} from '../../ui/tokens/ui-theme';
import {CosmewMascot} from '../../ui/feedback/cosmew-mascot';
import {NoticeLine, Notices} from '../../ui/feedback/notices';
import {modeParts} from '../status/logic';
import {activateHeroAction} from './logic';
import {HomeStageBottomBar, HomeStageTopBar} from './home-stage-bars';
import {
  computeVisibleQuickActions,
  MASCOT_HEIGHT,
  normalizeLatestVersion,
  WORDMARK_WIDTH,
  type HomeStageProps,
  type StageQuickActionKey,
} from './home-stage-helpers';
import {HomeStageEnvironmentStrip, HomeStageQuickActions, HomeStageSessionSection} from './home-stage-panels';

export type {HomeStageProps} from './home-stage-helpers';

/**
 * Centered Fullscreen Home Stage (Plan A — OpenCode/Codex-inspired focus layout).
 * Anchors the brand mark, primary composer box, quick actions, and recent sessions
 * cleanly in the center of wide Fullscreen terminals with subtle 1-row top & bottom bars.
 */
export function HomeStage(props: HomeStageProps) {
  const theme = useTheme();
  const {language} = useUiLanguage();
  const tr = useTranslateText();
  const ui = useUiTheme();
  const inputEnabled = useInputEnabled();

  const pad = () => (props.width >= 12 ? 2 : props.width >= 6 ? 1 : 0);
  const barWidth = () => Math.max(1, props.width - pad() * 2);
  const stageWidth = () => Math.max(1, Math.min(props.stageWidth, barWidth()));
  const mascotWidth = () => cosmewMascotWidth(stageWidth());
  const resolvedVersion = () => `v${props.version ?? process.env.COSMEW_TUI_VERSION_OVERRIDE ?? version}`;
  const latestUpdate = () => normalizeLatestVersion(props.updateAvailable?.latestVersion);

  const account = () => props.status.activeAccount;
  const connected = () => {
    const active = account();
    return !!active && active.status !== 'logged-out';
  };
  const model = () => props.status.selection?.modelId;
  const action = () =>
    !connected()
      ? tr('/login to connect an account', '/login để kết nối tài khoản')
      : !model()
        ? tr('/model to choose a model', '/model để chọn mô hình')
        : '';
  const readiness = () =>
    !connected()
      ? tr('○ No account connected', '○ Chưa kết nối tài khoản')
      : !model()
        ? tr('○ Select a model', '○ Chọn mô hình')
        : tr('● Ready', '● Sẵn sàng');
  const readyColor = () => ui.color(action() ? 'warning' : 'success');
  const permissions = () =>
    permissionModeBadge(props.status.permissionMode, !!props.status.sandbox?.enabled, language());
  const modeInfo = () => modeParts(props.status.permissionMode, language());
  const modeColor = () =>
    props.status.permissionMode === 'bypassPermissions'
      ? ui.color('bypass')
      : props.status.permissionMode === 'plan'
        ? ui.color('planMode')
        : props.status.permissionMode === 'acceptEdits'
          ? theme.color('warning')
          : ui.color('dim');
  const viewLabel = () =>
    props.displayMode === 'inline' ? tr('Inline', 'Trong terminal') : tr('Fullscreen', 'Toàn màn hình');
  const extensionsText = () =>
    formatExtensionsSummary(props.skillCount ?? 0, props.mcpConnected ?? 0, props.mcpTotal ?? 0, language());
  const capability = () => (theme.manifest.id.endsWith('-ansi') ? '16' : theme.engine.colorCapability);
  const wordmarkColors = createMemo(() => heroWordmarkColors(theme.tokens, theme.colors, capability()));

  const maxRecent = () => (props.rows >= 36 ? 4 : props.rows >= 29 ? 3 : 2);
  const recent = createMemo(() =>
    !props.autocompleteOpen && props.rows >= 25 ? (props.recentSessions?.slice(0, maxRecent()) ?? []) : [],
  );
  const showStarters = () => !props.autocompleteOpen && recent().length === 0 && props.rows >= 29;
  const visibleQuickActions = createMemo(() =>
    props.autocompleteOpen || props.rows < 22 ? [] : computeVisibleQuickActions(stageWidth(), tr),
  );

  const trigger = (event: MouseEvent, value: string, callback?: (val: string) => void) => {
    if (!inputEnabled()) return;
    activateHeroAction(event, value, callback);
  };
  const triggerQuick = (event: MouseEvent, key: StageQuickActionKey) => {
    if (key.startsWith('/')) trigger(event, key, props.onCommand);
    else if (key === '@file') trigger(event, '@', props.onPrefill);
    else if (key === 'Shift+Tab') trigger(event, key, () => props.onCycleMode?.());
  };

  return (
    <Box width={props.width} height={props.rows} flexDirection="column" flexShrink={0} overflow="hidden">
      <HomeStageTopBar
        width={props.width}
        pad={pad()}
        barWidth={barWidth()}
        resolvedVersion={resolvedVersion()}
        latestUpdate={latestUpdate()}
        readyColor={readyColor()}
        readiness={readiness()}
        action={action()}
        connected={connected()}
        workspace={props.status.workspace}
        viewLabel={viewLabel()}
        onCommand={props.onCommand}
        trigger={trigger}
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
        <Box width={stageWidth()} flexDirection="column" flexShrink={0}>
          <Box width={stageWidth()} height={MASCOT_HEIGHT} justifyContent="center" flexShrink={0}>
            <Box flexDirection="row" flexShrink={0}>
              <Box width={mascotWidth()} height={MASCOT_HEIGHT} marginRight={2} flexShrink={0} flexDirection="column">
                <CosmewMascot width={stageWidth()} animate={props.animateMascot} />
              </Box>
              <Box width={WORDMARK_WIDTH} height={MASCOT_HEIGHT} flexDirection="column" flexShrink={0}>
                <For each={COSMEW_WORDMARK}>
                  {(row, index) => (
                    <Text height={1} color={wordmarkColors()[index()]}>
                      {row}
                    </Text>
                  )}
                </For>
              </Box>
            </Box>
          </Box>

          <HomeStageEnvironmentStrip
            stageWidth={stageWidth()}
            model={model()}
            connected={connected()}
            accountAlias={account()?.alias}
            permissions={permissions()}
            extensionsText={extensionsText()}
            mcpTotal={props.mcpTotal}
            onCommand={props.onCommand}
            onCycleMode={props.onCycleMode}
            trigger={trigger}
          />

          <Show when={action()}>
            {cta => (
              <Box width={stageWidth()} height={1} justifyContent="center" flexShrink={0}>
                <Text
                  color={ui.color('command')}
                  bold
                  onMouseDown={
                    props.onCommand
                      ? event => trigger(event, connected() ? '/model' : '/login', props.onCommand)
                      : undefined
                  }
                >
                  {fitCellWidth(cta(), stageWidth())}
                </Text>
              </Box>
            )}
          </Show>

          <Box width={stageWidth()} marginTop={1} flexDirection="column" flexShrink={0}>
            {props.composer}
          </Box>

          <Show when={!props.exitKey && props.warning}>
            {warn => (
              <Box width={stageWidth()} marginTop={1} flexDirection="column" flexShrink={0}>
                <For each={safeText(warn()).split('\n')}>
                  {line => (
                    <Text
                      wrap="wrap"
                      color={theme.color('warning')}
                      onMouseDown={
                        props.onWarningClick
                          ? event => trigger(event, 'warning', () => props.onWarningClick?.())
                          : undefined
                      }
                    >
                      {`⚠ ${line}`}
                    </Text>
                  )}
                </For>
              </Box>
            )}
          </Show>

          <HomeStageQuickActions
            stageWidth={stageWidth()}
            actions={visibleQuickActions()}
            onTriggerQuick={triggerQuick}
          />

          <Show when={(props.notices?.length ?? 0) > 0 || Boolean(props.toast)}>
            <Box width={stageWidth()} marginTop={1} flexDirection="column" flexShrink={0}>
              <Show when={(props.notices?.length ?? 0) > 0}>
                <Notices notices={props.notices!} width={stageWidth()} />
              </Show>
              <Show when={props.toast}>{message => <NoticeLine text={message()} width={stageWidth()} />}</Show>
            </Box>
          </Show>

          <HomeStageSessionSection
            stageWidth={stageWidth()}
            recent={recent()}
            showStarters={showStarters()}
            onCommand={props.onCommand}
            onResumeSession={props.onResumeSession}
            onPrefill={props.onPrefill}
            trigger={trigger}
          />
        </Box>
      </Box>

      <HomeStageBottomBar
        width={props.width}
        pad={pad()}
        barWidth={barWidth()}
        exitKey={props.exitKey}
        textSelection={props.textSelection}
        selectionMessage={props.selectionMessage}
        modeColor={modeColor()}
        modeLabel={modeInfo().label}
        model={model()}
        sandboxEnabled={Boolean(props.status.sandbox?.enabled)}
        sandboxBlockedOperations={props.sandboxBlockedOperations}
        goalChip={props.goalChip}
        onCommand={props.onCommand}
        onCycleMode={props.onCycleMode}
        onSandboxClick={props.onSandboxClick}
        onGoalClick={props.onGoalClick}
        trigger={trigger}
      />
    </Box>
  );
}
