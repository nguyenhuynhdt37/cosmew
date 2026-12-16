/** @jsxImportSource @opentui/solid */
import type {MouseEvent} from '@opentui/core';
import {createMemo, Show} from 'solid-js';
import {version} from '../../../../package.json';
import {useInputEnabled} from '../../../contexts/input-scope';
import {useTheme} from '../../../contexts/theme';
import {useTranslateText, useUiLanguage} from '../../../contexts/ui-language';
import {Box, Text} from '../../../ui/primitives/primitives';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {activateHeroAction, dispatchQuickStartKey, normalizeUpdateVersion, resolveWelcomeReadiness} from '../logic';
import {Welcome} from '../main';
import type {HeroQuickStartKey, WelcomeHeroProps} from '../types';
import {HeroColumnsSection} from './columns';
import {HeroBottomRecentSessions} from './fields';
import {HeroHeaderSection} from './header';
import {computeHeroLayoutMetrics, computeHeroTopPad, HERO_QUICK_START, resolveWorkspaceName} from './helpers';
import {heroWordmarkColors, permissionModeBadge} from './logic';

export type {WelcomeHeroProps} from '../types';

/**
 * Bề mặt khởi đầu workspace ưu tiên văn bản thuần terminal dùng chung cho chế độ Inline và Fullscreen.
 * Dùng đường kẻ mảnh ngang, các cột thẳng hàng và vai trò chữ ngữ nghĩa thay vì thẻ kiểu web.
 */
export function WelcomeHero(props: WelcomeHeroProps) {
  const theme = useTheme();
  const {language} = useUiLanguage();
  const tr = useTranslateText();
  const ui = useUiTheme();
  const inputEnabled = useInputEnabled();

  const rows = () => props.availableRows ?? 24;
  const versionLabel = () => `Cosmew v${props.version ?? process.env.COSMEW_TUI_VERSION_OVERRIDE ?? version}`;
  const latestUpdate = () => normalizeUpdateVersion(props.updateAvailable?.latestVersion);
  const metrics = createMemo(() => computeHeroLayoutMetrics(props.width, rows()));
  const viewMode = () => props.displayMode ?? (props.inline ? 'inline' : 'fullscreen');
  const viewLabel = () =>
    viewMode() === 'inline' ? tr('Inline (scrollback)', 'Trong terminal') : tr('Fullscreen', 'Toàn màn hình');
  const workspaceName = () => resolveWorkspaceName(props.status.workspace);
  const state = createMemo(() => resolveWelcomeReadiness(props.status, tr));
  const permissions = () =>
    permissionModeBadge(props.status.permissionMode, !!props.status.sandbox?.enabled, language());
  const sideRecent = createMemo(() =>
    metrics().threeCol ? (props.recentSessions?.slice(0, HERO_QUICK_START.length) ?? []) : [],
  );
  const recent = createMemo(() =>
    !metrics().threeCol && metrics().full && rows() >= 24 ? (props.recentSessions?.slice(0, 3) ?? []) : [],
  );
  const topPad = () =>
    computeHeroTopPad({
      inline: props.inline,
      availableRows: props.availableRows,
      rows: rows(),
      full: metrics().full,
      hasAction: Boolean(state().action),
      recentCount: recent().length,
    });
  const capability = () => (theme.manifest.id.endsWith('-ansi') ? '16' : theme.engine.colorCapability);
  const wordmarkColors = createMemo(() => heroWordmarkColors(theme.tokens, theme.colors, capability()));

  const rule = () => (
    <Text width={metrics().innerWidth} height={1} flexShrink={0} color={ui.color('rule')}>
      {'─'.repeat(metrics().innerWidth)}
    </Text>
  );
  const triggerAction = (event: MouseEvent, value: string, callback?: (value: string) => void) => {
    if (!inputEnabled()) return;
    activateHeroAction(event, value, callback);
  };
  const triggerQuickStart = (event: MouseEvent, key: HeroQuickStartKey) => {
    dispatchQuickStartKey(event, key, triggerAction, props);
  };

  return (
    <Show when={metrics().mode !== 'minimal'} fallback={<Welcome {...props} />}>
      <Box width={props.width} flexDirection="column" flexShrink={0} paddingLeft={metrics().padX} paddingTop={topPad()}>
        <Box width={metrics().panelWidth} flexDirection="column" flexShrink={0}>
          {rule()}
          <HeroHeaderSection
            full={metrics().full}
            panelWidth={metrics().panelWidth}
            innerWidth={metrics().innerWidth}
            mascotWidth={metrics().mascotWidth}
            headerAsideWidth={metrics().headerAsideWidth}
            workspaceName={workspaceName()}
            versionLabel={versionLabel()}
            latestUpdate={latestUpdate()}
            readiness={state().readiness}
            readyColor={ui.color(state().readyRole)}
            viewLabel={viewLabel()}
            action={state().action}
            connected={state().connected}
            wordmarkColors={wordmarkColors()}
            animate={props.animate}
            animationTime={props.animationTime}
            onCommand={props.onCommand}
            triggerAction={triggerAction}
          />
          {rule()}
          <HeroColumnsSection
            full={metrics().full}
            threeCol={metrics().threeCol}
            innerWidth={metrics().innerWidth}
            leftWidth={metrics().leftWidth}
            rightWidth={metrics().rightWidth}
            thirdWidth={metrics().thirdWidth}
            model={state().model}
            reasoningEffort={props.status.reasoningEffort}
            fastMode={props.status.fastMode}
            connected={state().connected}
            accountAlias={state().account?.alias}
            permissions={permissions()}
            viewLabel={viewLabel()}
            skillCount={props.skillCount}
            mcpConnected={props.mcpConnected}
            mcpTotal={props.mcpTotal}
            workspace={props.status.workspace}
            sideRecent={sideRecent()}
            onCommand={props.onCommand}
            onResumeSession={props.onResumeSession}
            onCycleMode={props.onCycleMode}
            triggerAction={triggerAction}
            triggerQuickStart={triggerQuickStart}
          />
          <HeroBottomRecentSessions
            recent={recent()}
            innerWidth={metrics().innerWidth}
            onCommand={props.onCommand}
            onResumeSession={props.onResumeSession}
            triggerAction={triggerAction}
          />
          {rule()}
        </Box>
      </Box>
    </Show>
  );
}
