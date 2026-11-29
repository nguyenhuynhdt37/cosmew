/** @jsxImportSource @opentui/solid */
import {callClient, isRemoteClient} from '../../hooks/client-call';
import {createEffect, createMemo, createSignal, onCleanup, type Accessor} from 'solid-js';
import {CONTEXT_COMPACTION_FRACTION, type PermissionMode} from '@cosmew/contracts';
import {Box, Text, TextLine, useUiTheme} from '../../ui';
import {useClientState, useClientEvents} from '../../contexts/client';
import {useTheme} from '../../contexts/theme';
import {textWidth} from '../../../input/text';
import {contextCells, formatTokens, modeParts, footerSuffix, shortcutWidths} from './logic';
import type {StatusLineProps} from '../../../core/features/status/types';
export type {StatusLineProps} from '../../../core/features/status/types';
export * from './logic';
export function useStatusLine(
  draft: string | Accessor<string> = '',
  workspaceAccess: boolean | Accessor<boolean> = true,
) {
  const state = useClientState();
  const [subagentRevision, refresh] = createSignal(0);
  useClientEvents({subagent: () => refresh(value => value + 1)});
  const [remoteBranch, setRemoteBranch] = createSignal<string | null>();
  let generation = 0;
  onCleanup(() => {
    generation++;
  });
  createEffect(() => {
    const event = state.revision();
    const allowed =
      (typeof workspaceAccess === 'function' ? workspaceAccess() : workspaceAccess) && state.client.toolsEnabled();
    const session = state.client.activeSession()?.id;
    if (!isRemoteClient(state.client)) return;
    if (!allowed) {
      generation++;
      setRemoteBranch(undefined);
      return;
    }
    if (['streaming', 'reasoning', 'tool', 'thinking'].includes(event.kind)) return;
    const request = ++generation;
    void callClient(state.client, 'getWorkspaceDiff')
      .then(report => {
        if (request === generation && state.client.activeSession()?.id === session) setRemoteBranch(report.branch);
      })
      .catch(() => {
        if (request === generation) setRemoteBranch(undefined);
      });
  });
  const data = createMemo(() => {
    state.revision();
    subagentRevision();
    let branch: string | null | undefined;
    if ((typeof workspaceAccess === 'function' ? workspaceAccess() : workspaceAccess) && state.client.toolsEnabled()) {
      try {
        branch = isRemoteClient(state.client) ? remoteBranch() : state.client.getWorkspaceDiff()?.branch;
      } catch {
        /* Backend may not expose Git. */
      }
    }
    return {
      status: state.status(),
      context: state.client.context(typeof draft === 'function' ? draft() : draft),
      usage: state.client.usage(),
      runningAgents: state.client.subagents().filter(agent => agent.status === 'running').length,
      branch,
    };
  });
  return data;
}
/** Compatibility export: the composer owns the single footer row. */
export function StatusLine(_props: StatusLineProps) {
  return null;
}
export interface ComposerFooterProps {
  mode: PermissionMode;
  /** `!` shell prompt: the footer says so instead of showing the permission mode. */
  bash?: boolean;
  busy?: boolean;
  agents?: number;
  shells?: number;
  message?: string;
  remaining?: number | null;
  context?: {usedTokens: number; modelLimitTokens: number | null};
  transcriptHint?: string;
  shortcuts?: readonly (readonly string[])[];
  width: number;
}
export function ComposerFooter(props: ComposerFooterProps) {
  const ui = useUiTheme();
  const color = ui.color;
  const theme = useTheme();
  const render = () => {
    const contentWidth = Math.max(1, props.width - 2);
    if (props.shortcuts) {
      const widths = shortcutWidths(contentWidth);
      return (
        <Box width={props.width} paddingLeft={2}>
          {props.shortcuts.map((column, index) => (
            <Box width={widths[index] ?? 0} flexDirection="column" minWidth={0}>
              {column.map(label => (
                <Text color={color('dim')} wrap="wrap">
                  {label}
                </Text>
              ))}
            </Box>
          ))}
        </Box>
      );
    }
    if (props.message)
      return (
        <Box paddingLeft={2} width={props.width}>
          <TextLine width={contentWidth}>{props.message}</TextLine>
        </Box>
      );
    if (props.remaining != null && !props.context)
      return (
        <Box width={props.width} paddingLeft={2} justifyContent="flex-end">
          <Text color={color('dim')}>{`Context left until auto-compact: ${props.remaining}%`}</Text>
        </Box>
      );
    if (props.bash)
      return (
        <Box paddingLeft={2} width={props.width}>
          <TextLine width={contentWidth} color={color('bashMode')}>
            ! for shell mode
          </TextLine>
        </Box>
      );
    const {label, hint} = modeParts(props.mode);
    const labelColor =
      props.mode === 'bypassPermissions'
        ? color('bypass')
        : props.mode === 'plan'
          ? color('planMode')
          : props.mode === 'acceptEdits'
            ? theme.color('warning')
            : color('dim');
    const suffix = footerSuffix({busy: props.busy, agents: props.agents, shells: props.shells});
    if (props.transcriptHint) suffix.push(props.transcriptHint);
    const details = hint + suffix.map(part => ` · ${part}`).join('');
    const modelLimit = props.context?.modelLimitTokens;
    const percent = props.context && modelLimit ? (props.context.usedTokens / modelLimit) * 100 : null;
    const ratio = props.context ? `~${formatTokens(props.context.usedTokens)}/${formatTokens(modelLimit)}` : '';
    const fullMeter =
      percent == null ? `Context ${ratio}` : `Context [${contextCells(percent)}] ${ratio} · ${Math.round(percent)}%`;
    const available = contentWidth - 3 - textWidth(label + details);
    const meter = [fullMeter, `Ctx ${ratio}`, ratio].find(text => textWidth(text) <= available) ?? ratio;
    const stacked = !!props.context && textWidth(label + ratio) > contentWidth - 3;
    const meterColor =
      percent != null && percent >= 100
        ? theme.color('error')
        : percent != null && percent >= CONTEXT_COMPACTION_FRACTION * 100
          ? theme.color('warning')
          : color('dim');
    return (
      <Box
        paddingLeft={2}
        paddingRight={props.context ? 2 : 0}
        width={props.width}
        flexDirection={stacked ? 'column' : 'row'}
      >
        <Box flexGrow={1} minWidth={0}>
          <Text wrap="truncate-end">
            <Text color={labelColor}>{label}</Text>
            <Text color={color('dim')}>{details}</Text>
          </Text>
        </Box>
        {props.context ? (
          <Box paddingLeft={stacked ? 0 : 1} flexShrink={0} alignSelf={stacked ? 'flex-end' : undefined}>
            <Text color={meterColor} wrap="truncate-end">
              {meter}
            </Text>
          </Box>
        ) : null}
      </Box>
    );
  };
  return <>{render()}</>;
}

/** Count reflects backend denials in the current turn. */
export function SandboxBanner(props: {enabled: boolean; count: number}) {
  return (
    <>
      {props.enabled && props.count > 0 ? (
        <TextLine>{`⧈ Sandbox blocked ${props.count} ${props.count === 1 ? 'operation' : 'operations'}`}</TextLine>
      ) : null}
    </>
  );
}
export function SessionModeBanner(props: {mode: 'chat' | 'plan' | 'review'; width: number}) {
  const ui = useUiTheme();
  return (
    <>
      {props.mode === 'chat' ? null : (
        <TextLine
          width={props.width}
          color={ui.color('planMode')}
          wrap="truncate-end"
        >{`${props.mode === 'review' ? 'Review' : 'Plan'} · read-only · /chat to implement`}</TextLine>
      )}
    </>
  );
}
