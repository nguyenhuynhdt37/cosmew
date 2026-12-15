/** @jsxImportSource @opentui/solid */
import {createMemo, Show} from 'solid-js';
import type {MouseEvent} from '@opentui/core';
import {version} from '../../../package.json';
import {heroWordmarkColors, permissionModeBadge} from './hero-logic';
import {useInputEnabled} from '../../contexts/input-scope';
import {useTheme} from '../../contexts/theme';
import {useTranslateText, useUiLanguage} from '../../contexts/ui-language';
import {Box, Text} from '../../ui/primitives/primitives';
import {useUiTheme} from '../../ui/tokens/ui-theme';
import {activateHeroAction} from './logic';
import {Welcome} from './welcome';
import {
  computeHeroLayoutMetrics,
  computeHeroTopPad,
  HERO_QUICK_START,
  normalizeHeroUpdate,
  resolveWorkspaceName,
  type HeroQuickStartKey,
  type WelcomeHeroProps,
} from './hero-helpers';
import {HeroBottomRecentSessions} from './hero-fields';
import {HeroColumnsSection} from './hero-columns';
import {HeroHeaderSection} from './hero-header';

export type {WelcomeHeroProps} from './hero-helpers';

/**
 * Native terminal text-first workspace start surface shared across Inline and Fullscreen modes.
 * Uses horizontal hairline rules, aligned columns, and semantic text roles without web-style cards.
 */
export function WelcomeHero(props: WelcomeHeroProps) {
  const theme = useTheme();
  const {language} = useUiLanguage();
  const tr = useTranslateText();
  const ui = useUiTheme();
  const inputEnabled = useInputEnabled();

  const rows = () => props.availableRows ?? 24;
  const versionLabel = () => `Cosmew v${props.version ?? process.env.COSMEW_TUI_VERSION_OVERRIDE ?? version}`;
  const latestUpdate = () => normalizeHeroUpdate(props.updateAvailable?.latestVersion);
  const metrics = createMemo(() => computeHeroLayoutMetrics(props.width, rows()));
  const viewMode = () => props.displayMode ?? (props.inline ? 'inline' : 'fullscreen');
  const viewLabel = () =>
    viewMode() === 'inline' ? tr('Inline (scrollback)', 'Trong terminal') : tr('Fullscreen', 'Toàn màn hình');
  const workspaceName = () => resolveWorkspaceName(props.status.workspace);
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
      hasAction: Boolean(action()),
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
    if (key.startsWith('/')) triggerAction(event, key, props.onCommand);
    else if (key === '@file') triggerAction(event, '@', props.onPrefill);
    else if (key === 'Shift+Tab') triggerAction(event, key, () => props.onCycleMode?.());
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
            readiness={readiness()}
            readyColor={readyColor()}
            viewLabel={viewLabel()}
            action={action()}
            connected={connected()}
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
            model={model()}
            reasoningEffort={props.status.reasoningEffort}
            fastMode={props.status.fastMode}
            connected={connected()}
            accountAlias={account()?.alias}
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
