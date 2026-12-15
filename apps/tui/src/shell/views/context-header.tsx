/** @jsxImportSource @opentui/solid */
import {createMemo, For} from 'solid-js';
import type {MouseEvent} from '@opentui/core';
import type {DisplayMode} from '@cosmew/sdk';
import {basename} from 'node:path';
import {useInputEnabled} from '../../contexts/input-scope';
import {useTheme} from '../../contexts/theme';
import {useUiLanguage, useUiText} from '../../contexts/ui-language';
import {formatTaskBreakdown} from '../../features/background-tasks/tasks';
import {textWidth} from '../../platform/input/text';
import {Box, Text} from '../../ui/primitives/primitives';
import {safeText, truncateText} from '../../ui/primitives/text-line';
import {useUiTheme} from '../../ui/tokens/ui-theme';

export type ContextHeaderAction = 'sessions' | 'diff' | 'tasks' | 'view';

export interface FullscreenContextHeaderProps {
  workspace: string;
  sessionTitle?: string;
  diffFiles: number;
  diffAdditions: number;
  diffDeletions: number;
  diffOpen: boolean;
  runningTasks: number;
  /** Optional kind split of the running tasks; shown instead of the bare count when the strip is wide. */
  taskBreakdown?: {agents: number; shells: number; servers: number};
  displayMode: DisplayMode;
  width: number;
  isActive?: boolean;
  onAction?: (action: ContextHeaderAction) => void;
}

interface HeaderSpan {
  text: string;
  color?: string;
  bold?: boolean;
  action?: ContextHeaderAction;
  start: number;
  end: number;
}

interface HeaderLayout {
  pad: number;
  spans: HeaderSpan[];
}

function headerLayoutEquals(prev: HeaderLayout | undefined, next: HeaderLayout | undefined): boolean {
  if (prev === next) return true;
  if (!prev || !next || prev.pad !== next.pad || prev.spans.length !== next.spans.length) return false;
  for (let i = 0; i < prev.spans.length; i++) {
    const a = prev.spans[i]!;
    const b = next.spans[i]!;
    if (
      a.text !== b.text ||
      a.color !== b.color ||
      a.bold !== b.bold ||
      a.action !== b.action ||
      a.start !== b.start ||
      a.end !== b.end
    ) {
      return false;
    }
  }
  return true;
}

function isPrimaryClick(event: MouseEvent): boolean {
  return (
    (event.button === undefined || event.button === 0) &&
    !event.modifiers?.shift &&
    !event.modifiers?.alt &&
    !event.modifiers?.ctrl
  );
}

/**
 * Single-row, 2-Yoga-node workspace context strip for Fullscreen mode once a conversation starts.
 * Uses precomputed horizontal hit ranges like ComposerFooter so streaming incurs 0% extra layout overhead.
 */
export function FullscreenContextHeader(props: FullscreenContextHeaderProps) {
  const theme = useTheme();
  const ui = useUiTheme();
  const {language} = useUiLanguage();
  const labels = useUiText(
    {
      files: (count: number) => `${count} ${count === 1 ? 'file' : 'files'}`,
      tasks: (count: number) => `${count} ${count === 1 ? 'task' : 'tasks'}`,
      inline: 'Inline',
      fullscreen: 'Fullscreen',
    },
    {
      files: count => `${count} tệp`,
      tasks: count => `${count} tác vụ`,
      inline: 'Nội tuyến',
      fullscreen: 'Toàn màn hình',
    },
  );
  const enabled = useInputEnabled(() => props.isActive !== false);
  const workspace = createMemo(() => props.workspace);
  const sessionTitle = createMemo(() => props.sessionTitle);
  const diffFiles = createMemo(() => props.diffFiles);
  const diffAdditions = createMemo(() => props.diffAdditions);
  const diffDeletions = createMemo(() => props.diffDeletions);
  const diffOpen = createMemo(() => props.diffOpen);
  const runningTasks = createMemo(() => props.runningTasks);
  const displayMode = createMemo(() => props.displayMode);
  const width = createMemo(() => props.width);

  const layout = createMemo<HeaderLayout>(
    () => {
      const totalWidth = Math.max(1, width());
      const pad = totalWidth >= 12 ? 2 : 0;
      const inner = Math.max(1, totalWidth - pad * 2);

      const rightItems: {text: string; color?: string; action: ContextHeaderAction}[] = [];
      if (diffFiles() > 0) {
        const files = diffFiles();
        const label =
          totalWidth >= 72
            ? `Δ ${labels().files(files)} +${diffAdditions()} -${diffDeletions()}${diffOpen() ? ' ●' : ''}`
            : `Δ ${files}`;
        rightItems.push({text: label, color: ui.color('accent'), action: 'diff'});
      }
      if (runningTasks() > 0) {
        const tasks = runningTasks();
        const known = props.taskBreakdown
          ? props.taskBreakdown.agents + props.taskBreakdown.shells + props.taskBreakdown.servers
          : 0;
        const split =
          props.taskBreakdown && known === tasks ? formatTaskBreakdown(props.taskBreakdown, language()) : '';
        rightItems.push({
          text: split && totalWidth >= 96 ? split : labels().tasks(tasks),
          color: theme.color('warning'),
          action: 'tasks',
        });
      }
      if (totalWidth >= 60) {
        rightItems.push({
          text: labels()[displayMode()],
          color: ui.color('dim'),
          action: 'view',
        });
      }

      const folder = safeText(basename(workspace() || '.') || workspace() || '.').replace(/\s+/g, ' ');
      const title = sessionTitle() ? safeText(sessionTitle()!).replace(/\s+/g, ' ').trim() : '';

      const rightWidth = rightItems.reduce((sum, item, idx) => sum + (idx > 0 ? 3 : 0) + textWidth(item.text), 0);
      const minLeft = Math.min(inner, 18);
      const includeRight = rightWidth > 0 && rightWidth + 2 + minLeft <= inner;
      const leftBudget = includeRight ? Math.max(minLeft, inner - rightWidth - 2) : inner;

      const spans: HeaderSpan[] = [];
      let col = 0;
      const push = (text: string, opts?: {color?: string; bold?: boolean; action?: ContextHeaderAction}) => {
        if (!text) return;
        const w = textWidth(text);
        spans.push({text, color: opts?.color, bold: opts?.bold, action: opts?.action, start: col, end: col + w});
        col += w;
      };

      const prefix = totalWidth >= 48 ? 'Cosmew · ' : '';
      const leftRaw = title ? `${prefix}${folder} · ${title}` : `${prefix}${folder}`;
      const leftText = truncateText(leftRaw, leftBudget);
      if (prefix && leftText.startsWith(prefix)) {
        push(prefix.slice(0, -3), {color: ui.color('accent'), bold: true});
        push(' · ', {color: ui.color('dim')});
        push(leftText.slice(prefix.length), {
          color: title ? theme.color('foreground') : ui.color('dim'),
          action: 'sessions',
        });
      } else {
        push(leftText, {color: theme.color('foreground'), action: 'sessions'});
      }

      if (includeRight) {
        const gap = Math.max(2, inner - col - rightWidth);
        push(' '.repeat(gap));
        rightItems.forEach((item, index) => {
          if (index > 0) push(' · ', {color: ui.color('dim')});
          push(item.text, {color: item.color, action: item.action});
        });
      }

      return {pad, spans};
    },
    {pad: 0, spans: []},
    {equals: headerLayoutEquals},
  );

  const handleClick = (event: MouseEvent) => {
    if (!props.onAction || !enabled() || !isPrimaryClick(event)) return;
    const target = event.currentTarget ?? event.target;
    const col = event.x - (target?.x ?? layout().pad);
    const hit = layout().spans.find(span => span.action && col >= span.start && col < span.end);
    if (!hit?.action) return;
    event.stopPropagation();
    props.onAction(hit.action);
  };

  return (
    <Box width={props.width} height={1} paddingLeft={layout().pad} flexShrink={0} minWidth={0}>
      <Text
        wrap="truncate-end"
        color={ui.color('dim')}
        minWidth={0}
        onMouseDown={props.onAction ? handleClick : undefined}
      >
        <For each={layout().spans}>
          {span => (
            <Text color={span.color} bold={span.bold}>
              {span.text}
            </Text>
          )}
        </For>
      </Text>
    </Box>
  );
}
