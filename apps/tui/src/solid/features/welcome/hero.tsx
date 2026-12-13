/** @jsxImportSource @opentui/solid */
import {basename} from 'node:path';
import {createMemo, For, Show} from 'solid-js';
import type {MouseEvent} from '@opentui/core';
import type {DisplayMode, FutrynClient} from '@cosmew/sdk';
import {version} from '../../../../package.json';
import {
  COSMEW_WORDMARK,
  fitCellWidth,
  formatExtensionsSummary,
  formatRelativeAge,
  heroLayout,
  heroWordmarkColors,
  permissionModeBadge,
  type HeroSessionSummary,
} from '../../../core/features/welcome/hero-logic';
import {cosmewMascotWidth} from '../../../theme/cosmew-mascot';
import {useInputEnabled} from '../../contexts/input-scope';
import {useTheme} from '../../contexts/theme';
import {useUiLanguage, useTranslateText} from '../../contexts/ui-language';
import {Box, safeText, Text, useUiTheme} from '../../ui';
import {CosmewMascot} from '../../ui/cosmew-mascot';
import type {WelcomeUpdateHint} from '../../../core/features/welcome/types';
import {Welcome} from './welcome';
import {activateHeroAction, welcomePath} from './logic';

export interface WelcomeHeroProps {
  status: ReturnType<FutrynClient['status']>;
  width: number;
  version?: string;
  updateAvailable?: WelcomeUpdateHint | null;
  availableRows?: number;
  inline?: boolean;
  displayMode?: DisplayMode;
  recentSessions?: readonly HeroSessionSummary[];
  skillCount?: number;
  mcpConnected?: number;
  mcpTotal?: number;
  animate?: boolean;
  animationTime?: number;
  onCommand?: (command: string) => void;
  onResumeSession?: (sessionId: string) => void;
  onPrefill?: (text: string) => void;
  onCycleMode?: () => void;
}

const quickStart = [
  ['/model', 'Switch model & effort', 'Đổi mô hình và mức suy luận'],
  ['/resume', 'Continue a session', 'Tiếp tục phiên'],
  ['/view', 'Switch Inline / Fullscreen', 'Đổi chế độ hiển thị'],
  ['/sandbox', 'Toggle OS sandbox', 'Bật/tắt sandbox'],
  ['@file', 'Attach file context', 'Đính kèm tệp'],
  ['Shift+Tab', 'Cycle permission mode', 'Đổi chế độ quyền'],
] as const;

const headerShortcuts = [
  ['/help', 'All commands & guides', 'Lệnh và hướng dẫn'],
  ['/config', 'Settings & appearance', 'Cài đặt và giao diện'],
  ['/usage', 'Context & session cost', 'Ngữ cảnh và chi phí'],
] as const;

const exploreCommands = [
  ['/diff', 'Review workspace changes', 'Xem thay đổi trong dự án'],
  ['/mcp', 'Manage MCP servers', 'Quản lý máy chủ MCP'],
  ['/skills', 'Browse installed skills', 'Xem kỹ năng đã cài'],
  ['/memory', 'Project & user memories', 'Bộ nhớ dự án và người dùng'],
  ['/theme', 'Switch color theme', 'Đổi chủ đề màu'],
  ['/tasks', 'Background tasks & agents', 'Tác vụ nền và tác nhân'],
] as const;

const wordmarkWidth = Bun.stringWidth(COSMEW_WORDMARK[0]);
const mascotHeight = COSMEW_WORDMARK.length;
const labelWidth = 8;

function HeroField(props: {
  label: string;
  width: number;
  value: string;
  color?: string;
  bold?: boolean;
  onClick?: (event: MouseEvent) => void;
  suffix?: {label: string; color?: string; onClick?: (event: MouseEvent) => void};
  trailingSuffix?: {label: string; color?: string; onClick?: (event: MouseEvent) => void};
}) {
  const ui = useUiTheme();
  const {language} = useUiLanguage();
  const fieldWidth = () => (language() === 'vi' ? 10 : labelWidth);
  const valueWidth = () => Math.max(1, props.width - fieldWidth());
  const trailingSuffix = () =>
    props.trailingSuffix ? fitCellWidth(` · ${props.trailingSuffix.label}`, Math.floor(valueWidth() / 2)) : '';
  const suffix = () => {
    if (!props.suffix) return '';
    const half = Math.ceil(valueWidth() / 2);
    const width = props.trailingSuffix ? Math.min(half, valueWidth() - Bun.stringWidth(trailingSuffix()) - 1) : half;
    return fitCellWidth(` · ${props.suffix.label}`, width);
  };
  const mainValue = () =>
    fitCellWidth(props.value, valueWidth() - Bun.stringWidth(suffix()) - Bun.stringWidth(trailingSuffix()));
  return (
    <Box height={1} width={props.width} flexShrink={0} onMouseDown={props.onClick}>
      <Text width={fieldWidth()} color={ui.color('dim')}>
        {props.label}
      </Text>
      <Box height={1} width={valueWidth()} flexDirection="row" flexWrap="no-wrap" overflow="hidden" flexShrink={0}>
        <Show when={mainValue()}>
          {text => (
            <Text flexShrink={0} bold={props.bold} color={props.color} wrap="truncate-end">
              {text()}
            </Text>
          )}
        </Show>
        <Show when={suffix()}>
          {text => (
            <Text flexShrink={0} color={props.suffix?.color} wrap="truncate-end" onMouseDown={props.suffix?.onClick}>
              {text()}
            </Text>
          )}
        </Show>
        <Show when={trailingSuffix()}>
          {text => (
            <Text
              flexShrink={0}
              color={props.trailingSuffix?.color}
              wrap="truncate-end"
              onMouseDown={props.trailingSuffix?.onClick}
            >
              {text()}
            </Text>
          )}
        </Show>
      </Box>
    </Box>
  );
}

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
  const latestUpdate = () =>
    safeText(props.updateAvailable?.latestVersion ?? '')
      .replace(/^v/i, '')
      .replace(/\s+/g, ' ')
      .trim();
  const mode = () => heroLayout(props.width, rows());
  const full = () => mode() === 'full';
  const viewMode = () => props.displayMode ?? (props.inline ? 'inline' : 'fullscreen');
  const viewLabel = () =>
    viewMode() === 'inline' ? tr('Inline (scrollback)', 'Trong terminal') : tr('Fullscreen', 'Toàn màn hình');
  const padX = () => (props.width >= 12 ? 2 : props.width >= 6 ? 1 : 0);
  const panelWidth = () => Math.max(1, props.width - padX() * 2);
  const innerWidth = () => panelWidth();
  const threeCol = () => full() && innerWidth() >= 132;
  const middleWidth = () => {
    const usable = Math.max(1, innerWidth() - 6);
    return Math.min(40, Math.max(34, Math.floor(usable * 0.27)));
  };
  const rightWidth = () =>
    threeCol() ? middleWidth() : Math.min(42, Math.max(34, Math.floor((innerWidth() - 3) * 0.38)));
  const leftWidth = () => {
    if (threeCol()) {
      const usable = Math.max(1, innerWidth() - 6 - middleWidth());
      return Math.max(1, Math.floor(usable * 0.52));
    }
    return Math.max(1, innerWidth() - rightWidth() - 3);
  };
  const thirdWidth = () => Math.max(1, innerWidth() - 6 - leftWidth() - middleWidth());
  const mascotWidth = () => cosmewMascotWidth(panelWidth());
  const brandWidth = () => mascotWidth() + 2 + wordmarkWidth;
  const headerAsideWidth = () => {
    if (!full()) return 0;
    const room = innerWidth() - brandWidth() - 3;
    return room >= 30 ? Math.min(38, room) : 0;
  };
  const workspaceName = () => {
    const raw = props.status.workspace || '.';
    return safeText(basename(raw) || raw)
      .replace(/\s+/g, ' ')
      .trim();
  };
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
  const sideRecent = createMemo(() => (threeCol() ? (props.recentSessions?.slice(0, quickStart.length) ?? []) : []));
  const recent = createMemo(() =>
    !threeCol() && full() && rows() >= 24 ? (props.recentSessions?.slice(0, 3) ?? []) : [],
  );
  const bodyRows = () => (full() ? 1 + quickStart.length : 5);
  const contentHeight = () =>
    1 + // top rule
    mascotHeight +
    (full() ? 1 + Number(Boolean(action())) : 0) +
    1 + // middle divider
    bodyRows() +
    (recent().length ? 2 + recent().length : 0) +
    1; // bottom rule
  const topPad = () => {
    if (props.inline || props.availableRows === undefined) return 0;
    const slack = Math.max(0, rows() - contentHeight());
    return Math.max(0, Math.floor(slack * 0.36));
  };
  const capability = () => (theme.manifest.id.endsWith('-ansi') ? '16' : theme.engine.colorCapability);
  const wordmarkColors = createMemo(() => heroWordmarkColors(theme.tokens, theme.colors, capability()));

  const mascot = () => (
    <Box width={mascotWidth()} height={mascotHeight} flexShrink={0} marginRight={2} flexDirection="column">
      <CosmewMascot width={panelWidth()} animate={props.animate} animationTime={props.animationTime} />
    </Box>
  );
  const rule = () => (
    <Text width={innerWidth()} height={1} flexShrink={0} color={ui.color('rule')}>
      {'─'.repeat(innerWidth())}
    </Text>
  );
  const triggerAction = (event: MouseEvent, value: string, callback?: (value: string) => void) => {
    if (!inputEnabled()) return;
    activateHeroAction(event, value, callback);
  };
  const triggerQuickStart = (event: MouseEvent, key: (typeof quickStart)[number][0]) => {
    if (key.startsWith('/')) triggerAction(event, key, props.onCommand);
    else if (key === '@file') triggerAction(event, '@', props.onPrefill);
    else if (key === 'Shift+Tab') triggerAction(event, key, () => props.onCycleMode?.());
  };
  const actionLine = () => (
    <Show when={action()}>
      {line => (
        <Text
          height={1}
          color={ui.color('command')}
          bold
          onMouseDown={event => triggerAction(event, connected() ? '/model' : '/login', props.onCommand)}
        >
          {fitCellWidth(line(), innerWidth() - (full() ? 0 : mascotWidth() + 2))}
        </Text>
      )}
    </Show>
  );
  const workspace = (width: () => number) => (
    <>
      <HeroField
        width={width()}
        label={tr('Model', 'Mô hình')}
        value={model() ?? tr('No model selected', 'Chưa chọn mô hình')}
        bold={Boolean(model())}
        color={theme.color('foreground')}
        onClick={props.onCommand ? event => triggerAction(event, '/model', props.onCommand) : undefined}
        suffix={
          props.status.reasoningEffort ? {label: props.status.reasoningEffort, color: ui.color('thinking')} : undefined
        }
        trailingSuffix={
          props.status.fastMode ? {label: tr('⚡ fast', '⚡ nhanh'), color: ui.color('warning')} : undefined
        }
      />
      <Show when={full()}>
        <HeroField
          width={width()}
          label={tr('Account', 'Tài khoản')}
          value={connected() ? (account()?.alias ?? '') : tr('No account connected', 'Chưa kết nối tài khoản')}
          color={connected() ? theme.color('foreground') : ui.color('warning')}
          onClick={props.onCommand ? event => triggerAction(event, '/login', props.onCommand) : undefined}
        />
      </Show>
      <HeroField
        width={width()}
        label={tr('Mode', 'Chế độ')}
        value={permissions().label}
        color={ui.color(permissions().role)}
        onClick={props.onCycleMode ? event => triggerAction(event, 'mode', () => props.onCycleMode?.()) : undefined}
        suffix={{
          label: permissions().sandbox.label,
          color: ui.color(permissions().sandbox.role),
          onClick: props.onCommand ? event => triggerAction(event, '/sandbox', props.onCommand) : undefined,
        }}
      />
      <HeroField
        width={width()}
        label={tr('View', 'Hiển thị')}
        value={viewLabel()}
        color={ui.color('dim')}
        onClick={props.onCommand ? event => triggerAction(event, '/view', props.onCommand) : undefined}
      />
      <Show when={full()}>
        <HeroField
          width={width()}
          label={tr('Tools', 'Công cụ')}
          value={formatExtensionsSummary(
            props.skillCount ?? 0,
            props.mcpConnected ?? 0,
            props.mcpTotal ?? 0,
            language(),
          )}
          color={ui.color('dim')}
          onClick={
            props.onCommand
              ? event => triggerAction(event, (props.mcpTotal ?? 0) > 0 ? '/mcp' : '/skills', props.onCommand)
              : undefined
          }
        />
      </Show>
      <HeroField
        width={width()}
        label={tr('Path', 'Thư mục')}
        value={welcomePath(props.status.workspace, width() - (language() === 'vi' ? 10 : labelWidth))}
        color={ui.color('path')}
      />
    </>
  );

  return (
    <Show when={mode() !== 'minimal'} fallback={<Welcome {...props} />}>
      <Box width={props.width} flexDirection="column" flexShrink={0} paddingLeft={padX()} paddingTop={topPad()}>
        <Box width={panelWidth()} flexDirection="column" flexShrink={0}>
          {rule()}
          <Show
            when={full()}
            fallback={
              <Box height={mascotHeight} flexShrink={0}>
                {mascot()}
                <Box flexDirection="column" justifyContent="center" flexShrink={0}>
                  <Box height={1} flexDirection="row" flexWrap="no-wrap" overflow="hidden" flexShrink={0}>
                    <Text flexShrink={0} color={theme.color('foreground')} bold>
                      {versionLabel()}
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
                            onMouseDown={
                              props.onCommand ? event => triggerAction(event, '/update', props.onCommand) : undefined
                            }
                          >
                            {`↑ v${latest()}`}
                          </Text>
                        </>
                      )}
                    </Show>
                  </Box>
                  <Text color={readyColor()}>{readiness()}</Text>
                  {actionLine()}
                </Box>
              </Box>
            }
          >
            <Box height={mascotHeight} width={innerWidth()} justifyContent="space-between" flexShrink={0}>
              <Box height={mascotHeight} flexShrink={0}>
                {mascot()}
                <Box width={wordmarkWidth} flexDirection="column" flexShrink={0}>
                  <For each={COSMEW_WORDMARK}>
                    {(row, index) => (
                      <Text height={1} color={wordmarkColors()[index()]}>
                        {row}
                      </Text>
                    )}
                  </For>
                </Box>
              </Box>
              <Show when={headerAsideWidth() > 0}>
                <Box width={headerAsideWidth()} height={mascotHeight} flexDirection="column" flexShrink={0}>
                  <Text height={1} bold color={ui.color('accent')} wrap="truncate-end">
                    {fitCellWidth(`◈ ${workspaceName()}`, headerAsideWidth())}
                  </Text>
                  <For each={headerShortcuts}>
                    {([key, en, vi]) => (
                      <Box
                        width={headerAsideWidth()}
                        height={1}
                        flexShrink={0}
                        onMouseDown={event => triggerAction(event, key, props.onCommand)}
                      >
                        <Text width={9} color={ui.color('command')}>
                          {key}
                        </Text>
                        <Text width={Math.max(1, headerAsideWidth() - 9)} color={ui.color('dim')}>
                          {fitCellWidth(tr(en, vi), Math.max(1, headerAsideWidth() - 9))}
                        </Text>
                      </Box>
                    )}
                  </For>
                </Box>
              </Show>
            </Box>
            <Box flexDirection="column" flexShrink={0}>
              <Box
                height={1}
                width={innerWidth()}
                flexDirection="row"
                flexWrap="no-wrap"
                overflow="hidden"
                flexShrink={0}
              >
                <Text flexShrink={0} color={theme.color('foreground')} bold>
                  {versionLabel()}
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
                        onMouseDown={
                          props.onCommand ? event => triggerAction(event, '/update', props.onCommand) : undefined
                        }
                      >
                        {`↑ v${latest()} (/update)`}
                      </Text>
                    </>
                  )}
                </Show>
                <Text flexShrink={0} color={ui.color('dim')}>
                  {' · '}
                </Text>
                <Text flexShrink={0} color={readyColor()}>
                  {readiness()}
                </Text>
                <Text flexShrink={0} color={ui.color('dim')}>
                  {' · '}
                </Text>
                <Text
                  flexShrink={0}
                  color={ui.color('dim')}
                  wrap="truncate-end"
                  onMouseDown={props.onCommand ? event => triggerAction(event, '/view', props.onCommand) : undefined}
                >
                  {viewLabel()}
                </Text>
              </Box>
              {actionLine()}
            </Box>
          </Show>
          {rule()}
          <Show
            when={full()}
            fallback={
              <>
                {workspace(innerWidth)}
                <Box height={1} width={innerWidth()} flexDirection="row" overflow="hidden" flexShrink={0}>
                  <For each={quickStart}>
                    {([key], index) => (
                      <>
                        <Show when={index() > 0}>
                          <Text flexShrink={0} color={ui.color('dim')}>
                            {' · '}
                          </Text>
                        </Show>
                        <Text
                          flexShrink={0}
                          color={ui.color('command')}
                          onMouseDown={event => triggerQuickStart(event, key)}
                        >
                          {key}
                        </Text>
                      </>
                    )}
                  </For>
                </Box>
              </>
            }
          >
            <Box height={1 + quickStart.length} flexShrink={0}>
              <Box width={leftWidth()} flexDirection="column" flexShrink={0}>
                <Text height={1} bold color={ui.color('accent')}>
                  {tr('WORKSPACE', 'THƯ MỤC LÀM VIỆC')}
                </Text>
                {workspace(leftWidth)}
              </Box>
              <Box width={3} flexDirection="column" flexShrink={0}>
                <For each={Array.from({length: 1 + quickStart.length})}>
                  {() => (
                    <Text height={1} color={ui.color('rule')}>
                      {' │ '}
                    </Text>
                  )}
                </For>
              </Box>
              <Box width={rightWidth()} flexDirection="column" flexShrink={0}>
                <Text height={1} bold color={ui.color('accent')}>
                  {tr('QUICK START', 'BẮT ĐẦU NHANH')}
                </Text>
                <For each={quickStart}>
                  {([key, en, vi]) => (
                    <Box
                      width={rightWidth()}
                      height={1}
                      flexShrink={0}
                      onMouseDown={event => triggerQuickStart(event, key)}
                    >
                      <Text width={10} color={ui.color('command')}>
                        {key}
                      </Text>
                      <Text width={rightWidth() - 10} color={ui.color('dim')}>
                        {fitCellWidth(tr(en, vi), rightWidth() - 10)}
                      </Text>
                    </Box>
                  )}
                </For>
              </Box>
              <Show when={threeCol()}>
                <Box width={3} flexDirection="column" flexShrink={0}>
                  <For each={Array.from({length: 1 + quickStart.length})}>
                    {() => (
                      <Text height={1} color={ui.color('rule')}>
                        {' │ '}
                      </Text>
                    )}
                  </For>
                </Box>
                <Box width={thirdWidth()} flexDirection="column" flexShrink={0}>
                  <Show
                    when={sideRecent().length > 0}
                    fallback={
                      <>
                        <Text height={1} bold color={ui.color('accent')}>
                          {tr('MORE COMMANDS', 'LỆNH KHÁC')}
                        </Text>
                        <For each={exploreCommands}>
                          {([key, en, vi]) => (
                            <Box
                              width={thirdWidth()}
                              height={1}
                              flexShrink={0}
                              onMouseDown={event => triggerAction(event, key, props.onCommand)}
                            >
                              <Text width={10} color={ui.color('command')}>
                                {key}
                              </Text>
                              <Text width={Math.max(1, thirdWidth() - 10)} color={ui.color('dim')}>
                                {fitCellWidth(tr(en, vi), Math.max(1, thirdWidth() - 10))}
                              </Text>
                            </Box>
                          )}
                        </For>
                      </>
                    }
                  >
                    <Box height={1} width={thirdWidth()} justifyContent="space-between" flexShrink={0}>
                      <Text bold color={ui.color('accent')}>
                        {tr('RECENT SESSIONS', 'PHIÊN GẦN ĐÂY')}
                      </Text>
                      <Text
                        color={ui.color('command')}
                        onMouseDown={event => triggerAction(event, '/resume', props.onCommand)}
                      >
                        /resume
                      </Text>
                    </Box>
                    <For each={sideRecent()}>
                      {session => {
                        const age = () => formatRelativeAge(session.updatedAt ?? '', undefined, language());
                        const detail = () =>
                          fitCellWidth(
                            [age(), `${session.messageCount}${tr('m', 'tn')}`].filter(Boolean).join(' · '),
                            20,
                          );
                        const titleWidth = () => Math.max(1, thirdWidth() - 3 - Bun.stringWidth(detail()));
                        return (
                          <Box
                            width={thirdWidth()}
                            height={1}
                            flexShrink={0}
                            onMouseDown={event => triggerAction(event, session.id, props.onResumeSession)}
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
                  </Show>
                </Box>
              </Show>
            </Box>
          </Show>
          <Show when={recent().length > 0}>
            {rule()}
            <Box height={1} justifyContent="space-between" flexShrink={0}>
              <Text bold color={ui.color('accent')}>
                {tr('RECENT SESSIONS', 'PHIÊN GẦN ĐÂY')}
              </Text>
              <Text color={ui.color('command')} onMouseDown={event => triggerAction(event, '/resume', props.onCommand)}>
                /resume
              </Text>
            </Box>
            <For each={recent()}>
              {session => {
                const age = () => formatRelativeAge(session.updatedAt ?? '', undefined, language());
                const detail = () =>
                  fitCellWidth([age(), `${session.messageCount}${tr('m', 'tn')}`].filter(Boolean).join(' · '), 24);
                const titleWidth = () => Math.max(1, innerWidth() - 3 - Bun.stringWidth(detail()));
                return (
                  <Box
                    height={1}
                    flexShrink={0}
                    onMouseDown={event => triggerAction(event, session.id, props.onResumeSession)}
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
          </Show>
          {rule()}
        </Box>
      </Box>
    </Show>
  );
}
