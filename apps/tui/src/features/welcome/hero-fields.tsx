/** @jsxImportSource @opentui/solid */
import {For, Show} from 'solid-js';
import type {MouseEvent} from '@opentui/core';
import {
  fitCellWidth,
  formatExtensionsSummary,
  formatRelativeAge,
  type HeroSessionSummary,
  type permissionModeBadge,
} from './hero-logic';
import {useTheme} from '../../contexts/theme';
import {useTranslateText, useUiLanguage} from '../../contexts/ui-language';
import {Box, Text} from '../../ui/primitives/primitives';
import {useUiTheme} from '../../ui/tokens/ui-theme';
import {welcomePath} from './logic';
import {LABEL_WIDTH, type HeroMouseTrigger} from './hero-helpers';

export interface HeroFieldProps {
  label: string;
  width: number;
  value: string;
  color?: string;
  bold?: boolean;
  onClick?: (event: MouseEvent) => void;
  suffix?: {label: string; color?: string; onClick?: (event: MouseEvent) => void};
  trailingSuffix?: {label: string; color?: string; onClick?: (event: MouseEvent) => void};
}

export function HeroField(props: HeroFieldProps) {
  const ui = useUiTheme();
  const {language} = useUiLanguage();
  const fieldWidth = () => (language() === 'vi' ? 10 : LABEL_WIDTH);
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

export interface HeroWorkspaceFieldsProps {
  width: number;
  full: boolean;
  model?: string;
  reasoningEffort?: string | null;
  fastMode?: boolean;
  connected: boolean;
  accountAlias?: string;
  permissions: ReturnType<typeof permissionModeBadge>;
  viewLabel: string;
  skillCount?: number;
  mcpConnected?: number;
  mcpTotal?: number;
  workspace: string;
  onCommand?: (command: string) => void;
  onCycleMode?: () => void;
  triggerAction: HeroMouseTrigger;
}

export function HeroWorkspaceFields(props: HeroWorkspaceFieldsProps) {
  const theme = useTheme();
  const {language} = useUiLanguage();
  const tr = useTranslateText();
  const ui = useUiTheme();

  return (
    <>
      <HeroField
        width={props.width}
        label={tr('Model', 'Mô hình')}
        value={props.model ?? tr('No model selected', 'Chưa chọn mô hình')}
        bold={Boolean(props.model)}
        color={theme.color('foreground')}
        onClick={props.onCommand ? event => props.triggerAction(event, '/model', props.onCommand) : undefined}
        suffix={props.reasoningEffort ? {label: props.reasoningEffort, color: ui.color('thinking')} : undefined}
        trailingSuffix={props.fastMode ? {label: tr('⚡ fast', '⚡ nhanh'), color: ui.color('warning')} : undefined}
      />
      <Show when={props.full}>
        <HeroField
          width={props.width}
          label={tr('Account', 'Tài khoản')}
          value={props.connected ? (props.accountAlias ?? '') : tr('No account connected', 'Chưa kết nối tài khoản')}
          color={props.connected ? theme.color('foreground') : ui.color('warning')}
          onClick={props.onCommand ? event => props.triggerAction(event, '/login', props.onCommand) : undefined}
        />
      </Show>
      <HeroField
        width={props.width}
        label={tr('Mode', 'Chế độ')}
        value={props.permissions.label}
        color={ui.color(props.permissions.role)}
        onClick={
          props.onCycleMode ? event => props.triggerAction(event, 'mode', () => props.onCycleMode?.()) : undefined
        }
        suffix={{
          label: props.permissions.sandbox.label,
          color: ui.color(props.permissions.sandbox.role),
          onClick: props.onCommand ? event => props.triggerAction(event, '/sandbox', props.onCommand) : undefined,
        }}
      />
      <HeroField
        width={props.width}
        label={tr('View', 'Hiển thị')}
        value={props.viewLabel}
        color={ui.color('dim')}
        onClick={props.onCommand ? event => props.triggerAction(event, '/view', props.onCommand) : undefined}
      />
      <Show when={props.full}>
        <HeroField
          width={props.width}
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
              ? event => props.triggerAction(event, (props.mcpTotal ?? 0) > 0 ? '/mcp' : '/skills', props.onCommand)
              : undefined
          }
        />
      </Show>
      <HeroField
        width={props.width}
        label={tr('Path', 'Thư mục')}
        value={welcomePath(props.workspace, props.width - (language() === 'vi' ? 10 : LABEL_WIDTH))}
        color={ui.color('path')}
      />
    </>
  );
}

export interface HeroRecentSessionRowProps {
  session: HeroSessionSummary;
  containerWidth: number;
  explicitBoxWidth?: boolean;
  detailMaxWidth: number;
  onResumeSession?: (sessionId: string) => void;
  triggerAction: HeroMouseTrigger;
}

export function HeroRecentSessionRow(props: HeroRecentSessionRowProps) {
  const theme = useTheme();
  const {language} = useUiLanguage();
  const tr = useTranslateText();
  const ui = useUiTheme();

  const age = () => formatRelativeAge(props.session.updatedAt ?? '', undefined, language());
  const detail = () =>
    fitCellWidth(
      [age(), `${props.session.messageCount}${tr('m', 'tn')}`].filter(Boolean).join(' · '),
      props.detailMaxWidth,
    );
  const titleWidth = () => Math.max(1, props.containerWidth - 3 - Bun.stringWidth(detail()));

  return (
    <Box
      width={props.explicitBoxWidth ? props.containerWidth : undefined}
      height={1}
      flexShrink={0}
      onMouseDown={event => props.triggerAction(event, props.session.id, props.onResumeSession)}
    >
      <Text width={2} color={ui.color('accent')}>
        {'› '}
      </Text>
      <Text width={titleWidth()} color={theme.color('foreground')}>
        {fitCellWidth(props.session.title || props.session.id, titleWidth())}
      </Text>
      <Text marginLeft={1} color={ui.color('dim')}>
        {detail()}
      </Text>
    </Box>
  );
}

export interface HeroBottomRecentSessionsProps {
  recent: readonly HeroSessionSummary[];
  innerWidth: number;
  onCommand?: (command: string) => void;
  onResumeSession?: (sessionId: string) => void;
  triggerAction: HeroMouseTrigger;
}

export function HeroBottomRecentSessions(props: HeroBottomRecentSessionsProps) {
  const tr = useTranslateText();
  const ui = useUiTheme();

  return (
    <Show when={props.recent.length > 0}>
      <Text width={props.innerWidth} height={1} flexShrink={0} color={ui.color('rule')}>
        {'─'.repeat(props.innerWidth)}
      </Text>
      <Box height={1} justifyContent="space-between" flexShrink={0}>
        <Text bold color={ui.color('accent')}>
          {tr('RECENT SESSIONS', 'PHIÊN GẦN ĐÂY')}
        </Text>
        <Text color={ui.color('command')} onMouseDown={event => props.triggerAction(event, '/resume', props.onCommand)}>
          /resume
        </Text>
      </Box>
      <For each={props.recent}>
        {session => (
          <HeroRecentSessionRow
            session={session}
            containerWidth={props.innerWidth}
            detailMaxWidth={24}
            onResumeSession={props.onResumeSession}
            triggerAction={props.triggerAction}
          />
        )}
      </For>
    </Show>
  );
}
