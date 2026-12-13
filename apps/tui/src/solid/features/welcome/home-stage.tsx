/** @jsxImportSource @opentui/solid */
import {createMemo, For, Show} from 'solid-js';
import type {JSX} from '@opentui/solid';
import type {MouseEvent} from '@opentui/core';
import type {DisplayMode, FutrynClient} from '@cosmew/sdk';
import {version} from '../../../../package.json';
import {
  COSMEW_WORDMARK,
  fitCellWidth,
  formatExtensionsSummary,
  formatRelativeAge,
  heroWordmarkColors,
  permissionModeBadge,
  type HeroSessionSummary,
} from '../../../core/features/welcome/hero-logic';
import type {WelcomeUpdateHint} from '../../../core/features/welcome/types';
import {cosmewMascotWidth} from '../../../theme/cosmew-mascot';
import {useInputEnabled} from '../../contexts/input-scope';
import {useTheme} from '../../contexts/theme';
import {useUiLanguage, useTranslateText} from '../../contexts/ui-language';
import {Box, KeyHint, safeText, Text, useUiTheme} from '../../ui';
import {CosmewMascot} from '../../ui/cosmew-mascot';
import {NoticeLine, Notices, type TranscriptNotice} from '../notices';
import {modeParts} from '../status/logic';
import {activateHeroAction, welcomePath} from './logic';

const stageQuickActions = [
  ['/model', 'model', 'mô hình'],
  ['/resume', 'sessions', 'phiên'],
  ['/view', 'view', 'chế độ xem'],
  ['/sandbox', '', ''],
  ['@file', 'files', 'tệp'],
  ['Shift+Tab', 'mode', 'chế độ'],
] as const;

const starterPrompts = {
  en: ['Explain this codebase architecture', 'Review uncommitted git changes', 'Run tests and diagnose failures'],
  vi: [
    'Giải thích kiến trúc của mã nguồn này',
    'Xem lại các thay đổi Git chưa commit',
    'Chạy kiểm thử và tìm nguyên nhân lỗi',
  ],
} as const;

const wordmarkWidth = Bun.stringWidth(COSMEW_WORDMARK[0]);
const mascotHeight = COSMEW_WORDMARK.length;

export interface HomeStageProps {
  status: ReturnType<FutrynClient['status']>;
  width: number;
  rows: number;
  stageWidth: number;
  version?: string;
  displayMode?: DisplayMode;
  updateAvailable?: WelcomeUpdateHint | null;
  recentSessions?: readonly HeroSessionSummary[];
  skillCount?: number;
  mcpConnected?: number;
  mcpTotal?: number;
  animateMascot?: boolean;
  autocompleteOpen?: boolean;
  notices?: readonly TranscriptNotice[];
  toast?: string;
  warning?: string;
  exitKey?: string;
  textSelection?: boolean;
  selectionMessage?: string;
  sandboxBlockedOperations?: number;
  goalChip?: {label: string; active: boolean};
  composer: JSX.Element;
  onCommand?: (command: string) => void;
  onResumeSession?: (sessionId: string) => void;
  onPrefill?: (text: string) => void;
  onCycleMode?: () => void;
  onWarningClick?: () => void;
  onSandboxClick?: () => void;
  onGoalClick?: () => void;
}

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
  const latestUpdate = () =>
    safeText(props.updateAvailable?.latestVersion ?? '')
      .replace(/^v/i, '')
      .replace(/\s+/g, ' ')
      .trim();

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
  const visibleQuickActions = createMemo(() => {
    if (props.autocompleteOpen || props.rows < 22) return [];
    const budget = stageWidth();
    const out: [(typeof stageQuickActions)[number][0], string][] = [];
    let used = 0;
    for (const [key, en, vi] of stageQuickActions) {
      const label = tr(en, vi);
      const text = label ? `${key} ${label}` : key;
      const needed = Bun.stringWidth(text) + (out.length > 0 ? 3 : 0);
      if (used + needed > budget) continue;
      out.push([key, label]);
      used += needed;
    }
    return out;
  });

  const trigger = (event: MouseEvent, value: string, callback?: (val: string) => void) => {
    if (!inputEnabled()) return;
    activateHeroAction(event, value, callback);
  };
  const triggerQuick = (event: MouseEvent, key: (typeof stageQuickActions)[number][0]) => {
    if (key.startsWith('/')) trigger(event, key, props.onCommand);
    else if (key === '@file') trigger(event, '@', props.onPrefill);
    else if (key === 'Shift+Tab') trigger(event, key, () => props.onCycleMode?.());
  };

  return (
    <Box width={props.width} height={props.rows} flexDirection="column" flexShrink={0} overflow="hidden">
      {/* Top 1-row context strip */}
      <Box
        width={props.width}
        height={1}
        paddingLeft={pad()}
        paddingRight={pad()}
        flexDirection="row"
        justifyContent="space-between"
        flexShrink={0}
        overflow="hidden"
      >
        <Box flexDirection="row" flexWrap="no-wrap" overflow="hidden" flexShrink={1} minWidth={0}>
          <Text flexShrink={0} color={ui.color('accent')} bold>
            Cosmew
          </Text>
          <Text flexShrink={0} color={ui.color('dim')}>
            {` ${resolvedVersion()}`}
          </Text>
          <Show when={latestUpdate()}>
            {latest => (
              <>
                <Text flexShrink={0} color={ui.color('dim')}>
                  {' · '}
                </Text>
                <Text
                  flexShrink={0}
                  color={ui.color('accent')}
                  bold
                  onMouseDown={props.onCommand ? event => trigger(event, '/update', props.onCommand) : undefined}
                >
                  {`↑ v${latest()} (/update)`}
                </Text>
              </>
            )}
          </Show>
          <Text flexShrink={0} color={ui.color('dim')}>
            {' · '}
          </Text>
          <Text
            flexShrink={0}
            color={readyColor()}
            onMouseDown={
              props.onCommand && action()
                ? event => trigger(event, connected() ? '/model' : '/login', props.onCommand)
                : undefined
            }
          >
            {readiness()}
          </Text>
          <Show when={barWidth() >= 68}>
            <Text flexShrink={0} color={ui.color('dim')}>
              {' · '}
            </Text>
            <Text flexShrink={1} wrap="truncate-end" color={ui.color('path')}>
              {`◈ ${welcomePath(props.status.workspace, Math.max(12, Math.floor(barWidth() * 0.35)))}`}
            </Text>
          </Show>
        </Box>
        <Box flexDirection="row" flexWrap="no-wrap" flexShrink={0} marginLeft={2}>
          <Text
            flexShrink={0}
            color={ui.color('command')}
            onMouseDown={props.onCommand ? event => trigger(event, '/help', props.onCommand) : undefined}
          >
            /help
          </Text>
          <Text flexShrink={0} color={ui.color('dim')}>
            {' · '}
          </Text>
          <Text
            flexShrink={0}
            color={ui.color('command')}
            onMouseDown={props.onCommand ? event => trigger(event, '/config', props.onCommand) : undefined}
          >
            /config
          </Text>
          <Text flexShrink={0} color={ui.color('dim')}>
            {' · '}
          </Text>
          <Text
            flexShrink={0}
            color={ui.color('dim')}
            onMouseDown={props.onCommand ? event => trigger(event, '/view', props.onCommand) : undefined}
          >
            {viewLabel()}
          </Text>
        </Box>
      </Box>

      {/* Center Focus Stage */}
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
          {/* Centered Brand Mark + Wordmark */}
          <Box width={stageWidth()} height={mascotHeight} justifyContent="center" flexShrink={0}>
            <Box flexDirection="row" flexShrink={0}>
              <Box width={mascotWidth()} height={mascotHeight} marginRight={2} flexShrink={0} flexDirection="column">
                <CosmewMascot width={stageWidth()} animate={props.animateMascot} />
              </Box>
              <Box width={wordmarkWidth} height={mascotHeight} flexDirection="column" flexShrink={0}>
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

          {/* Compact 1-row centered environment strip */}
          <Box
            width={stageWidth()}
            height={1}
            marginTop={1}
            justifyContent="center"
            flexDirection="row"
            flexWrap="no-wrap"
            overflow="hidden"
            flexShrink={0}
          >
            <Text
              flexShrink={1}
              wrap="truncate-end"
              bold={Boolean(model())}
              color={model() ? theme.color('foreground') : ui.color('warning')}
              onMouseDown={props.onCommand ? event => trigger(event, '/model', props.onCommand) : undefined}
            >
              {safeText(model() ?? tr('No model selected', 'Chưa chọn mô hình'))}
            </Text>
            <Show when={connected() && account()?.alias}>
              {alias => (
                <>
                  <Text flexShrink={0} color={ui.color('dim')}>
                    {' · '}
                  </Text>
                  <Text
                    flexShrink={1}
                    wrap="truncate-end"
                    color={ui.color('dim')}
                    onMouseDown={props.onCommand ? event => trigger(event, '/login', props.onCommand) : undefined}
                  >
                    {safeText(alias())}
                  </Text>
                </>
              )}
            </Show>
            <Text flexShrink={0} color={ui.color('dim')}>
              {' · '}
            </Text>
            <Text
              flexShrink={0}
              color={ui.color(permissions().role)}
              onMouseDown={
                props.onCycleMode
                  ? event => trigger(event, 'mode', () => props.onCycleMode?.())
                  : props.onCommand
                    ? event => trigger(event, '/permissions', props.onCommand)
                    : undefined
              }
            >
              {permissions().label}
            </Text>
            <Text flexShrink={0} color={ui.color('dim')}>
              {' · '}
            </Text>
            <Text
              flexShrink={0}
              color={ui.color(permissions().sandbox.role)}
              onMouseDown={props.onCommand ? event => trigger(event, '/sandbox', props.onCommand) : undefined}
            >
              {permissions().sandbox.label}
            </Text>
            <Show when={stageWidth() >= 76}>
              <Text flexShrink={0} color={ui.color('dim')}>
                {' · '}
              </Text>
              <Text
                flexShrink={0}
                color={ui.color('dim')}
                onMouseDown={
                  props.onCommand
                    ? event => trigger(event, (props.mcpTotal ?? 0) > 0 ? '/mcp' : '/skills', props.onCommand)
                    : undefined
                }
              >
                {extensionsText()}
              </Text>
            </Show>
          </Box>

          {/* Actionable CTA when not yet signed in or model missing */}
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

          {/* Centered Hero Composer Card */}
          <Box width={stageWidth()} marginTop={1} flexDirection="column" flexShrink={0}>
            {props.composer}
          </Box>

          {/* Persistent full-width warning directly below the composer (never truncated in the bottom bar) */}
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

          {/* Single-row centered Quick Actions strip */}
          <Show when={visibleQuickActions().length > 0}>
            <Box
              width={stageWidth()}
              height={1}
              marginTop={1}
              justifyContent="center"
              flexDirection="row"
              flexWrap="no-wrap"
              overflow="hidden"
              flexShrink={0}
            >
              <For each={visibleQuickActions()}>
                {([key, label], index) => (
                  <>
                    <Show when={index() > 0}>
                      <Text flexShrink={0} color={ui.color('dim')}>
                        {' · '}
                      </Text>
                    </Show>
                    <Text flexShrink={0} onMouseDown={event => triggerQuick(event, key)}>
                      <Text color={ui.color('command')}>{key}</Text>
                      <Show when={label}>
                        <Text color={ui.color('dim')}>{` ${label}`}</Text>
                      </Show>
                    </Text>
                  </>
                )}
              </For>
            </Box>
          </Show>

          {/* Inline transient notices / toast (e.g. after /clear) */}
          <Show when={(props.notices?.length ?? 0) > 0 || Boolean(props.toast)}>
            <Box width={stageWidth()} marginTop={1} flexDirection="column" flexShrink={0}>
              <Show when={(props.notices?.length ?? 0) > 0}>
                <Notices notices={props.notices!} width={stageWidth()} />
              </Show>
              <Show when={props.toast}>{message => <NoticeLine text={message()} width={stageWidth()} />}</Show>
            </Box>
          </Show>

          {/* Recent Sessions aligned to the exact same center axis */}
          <Show when={recent().length > 0}>
            <Box width={stageWidth()} marginTop={1} flexDirection="column" flexShrink={0}>
              <Text width={stageWidth()} height={1} color={ui.color('rule')}>
                {'─'.repeat(stageWidth())}
              </Text>
              <Box width={stageWidth()} height={1} justifyContent="space-between" flexShrink={0}>
                <Text bold color={ui.color('dim')}>
                  {tr('RECENT SESSIONS', 'PHIÊN GẦN ĐÂY')}
                </Text>
                <Text
                  color={ui.color('command')}
                  onMouseDown={props.onCommand ? event => trigger(event, '/resume', props.onCommand) : undefined}
                >
                  /resume
                </Text>
              </Box>
              <For each={recent()}>
                {session => {
                  const age = () => formatRelativeAge(session.updatedAt ?? '', undefined, language());
                  const detail = () =>
                    fitCellWidth([age(), `${session.messageCount}${tr('m', 'tn')}`].filter(Boolean).join(' · '), 24);
                  const titleWidth = () => Math.max(1, stageWidth() - 3 - Bun.stringWidth(detail()));
                  return (
                    <Box
                      width={stageWidth()}
                      height={1}
                      flexShrink={0}
                      onMouseDown={event => trigger(event, session.id, props.onResumeSession)}
                    >
                      <Text width={2} color={ui.color('accent')}>
                        {'› '}
                      </Text>
                      <Text width={titleWidth()} color={theme.color('foreground')}>
                        {fitCellWidth(session.title || session.id, titleWidth())}
                      </Text>
                      <Text marginLeft={1} color={ui.color('dim')}>
                        {detail()}
                      </Text>
                    </Box>
                  );
                }}
              </For>
            </Box>
          </Show>

          {/* Starter suggestions when no recent sessions exist yet */}
          <Show when={showStarters()}>
            <Box width={stageWidth()} marginTop={1} flexDirection="column" flexShrink={0}>
              <Text width={stageWidth()} height={1} color={ui.color('rule')}>
                {'─'.repeat(stageWidth())}
              </Text>
              <Text height={1} bold color={ui.color('dim')}>
                {tr('TRY ASKING', 'GỢI Ý CÂU HỎI')}
              </Text>
              <For each={starterPrompts[language()]}>
                {prompt => (
                  <Box
                    width={stageWidth()}
                    height={1}
                    flexShrink={0}
                    onMouseDown={event => trigger(event, prompt, props.onPrefill)}
                  >
                    <Text width={2} color={ui.color('accent')}>
                      {'› '}
                    </Text>
                    <Text color={theme.color('foreground')} wrap="truncate-end">
                      {fitCellWidth(prompt, Math.max(1, stageWidth() - 2))}
                    </Text>
                  </Box>
                )}
              </For>
            </Box>
          </Show>
        </Box>
      </Box>

      {/* Bottom 1-row status strip */}
      <Box
        width={props.width}
        height={1}
        paddingLeft={pad()}
        paddingRight={pad()}
        flexDirection="row"
        justifyContent="space-between"
        flexShrink={0}
        overflow="hidden"
      >
        <Show
          when={!props.exitKey}
          fallback={
            <Text wrap="truncate-end">
              <KeyHint keys={props.exitKey!} label={tr('again to exit', 'lần nữa để thoát')} essential />
            </Text>
          }
        >
          <Show
            when={!props.textSelection}
            fallback={
              <Text wrap="truncate-end" color={theme.color('info')}>
                {`ℹ ${safeText(props.selectionMessage ?? '')}`}
              </Text>
            }
          >
            <Box flexDirection="row" flexWrap="no-wrap" overflow="hidden" flexShrink={1} minWidth={0}>
              <Text
                flexShrink={0}
                color={modeColor()}
                onMouseDown={
                  props.onCycleMode
                    ? event => trigger(event, 'mode', () => props.onCycleMode?.())
                    : props.onCommand
                      ? event => trigger(event, '/permissions', props.onCommand)
                      : undefined
                }
              >
                {modeInfo().label}
              </Text>
              <Show when={model()}>
                {activeModel => (
                  <>
                    <Text flexShrink={0} color={ui.color('dim')}>
                      {' · '}
                    </Text>
                    <Text
                      flexShrink={1}
                      wrap="truncate-end"
                      color={ui.color('dim')}
                      onMouseDown={props.onCommand ? event => trigger(event, '/model', props.onCommand) : undefined}
                    >
                      {safeText(activeModel())}
                    </Text>
                  </>
                )}
              </Show>
              <Show when={props.status.sandbox?.enabled && (props.sandboxBlockedOperations ?? 0) > 0}>
                <Text flexShrink={0} color={ui.color('dim')}>
                  {' · '}
                </Text>
                <Text
                  flexShrink={0}
                  color={ui.color('dim')}
                  onMouseDown={
                    props.onSandboxClick
                      ? event => trigger(event, 'sandbox', () => props.onSandboxClick?.())
                      : undefined
                  }
                >
                  {`⧈ ${tr('Sandbox blocked', 'Sandbox đã chặn')} ${props.sandboxBlockedOperations}`}
                </Text>
              </Show>
              <Show when={props.goalChip}>
                {goal => (
                  <>
                    <Text flexShrink={0} color={ui.color('dim')}>
                      {' · '}
                    </Text>
                    <Text
                      flexShrink={0}
                      color={goal().active ? ui.color('accent') : ui.color('dim')}
                      onMouseDown={
                        props.onGoalClick ? event => trigger(event, 'goal', () => props.onGoalClick?.()) : undefined
                      }
                    >
                      {safeText(goal().label)}
                    </Text>
                  </>
                )}
              </Show>
            </Box>
          </Show>
        </Show>
        <Box flexDirection="row" flexWrap="no-wrap" flexShrink={0} marginLeft={2}>
          <Text
            flexShrink={0}
            color={ui.color('dim')}
            onMouseDown={props.onCommand ? event => trigger(event, '/help', props.onCommand) : undefined}
          >
            <KeyHint keys="?" label={tr('help', 'trợ giúp')} />
          </Text>
          <Show when={barWidth() >= 76}>
            <Text flexShrink={0} color={ui.color('dim')}>
              {' · '}
            </Text>
            <Text
              flexShrink={0}
              color={ui.color('dim')}
              onMouseDown={props.onCommand ? event => trigger(event, '/resume', props.onCommand) : undefined}
            >
              <KeyHint keys="Ctrl+R" label={tr('history', 'lịch sử')} />
            </Text>
          </Show>
          <Show when={barWidth() >= 88}>
            <Text flexShrink={0} color={ui.color('dim')}>
              {' · '}
            </Text>
            <Text
              flexShrink={0}
              color={ui.color('dim')}
              onMouseDown={props.onCommand ? event => trigger(event, '/view', props.onCommand) : undefined}
            >
              <KeyHint keys="Alt+V" label={tr('inline', 'trong terminal')} />
            </Text>
          </Show>
        </Box>
      </Box>
    </Box>
  );
}
