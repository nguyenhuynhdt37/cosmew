/** @jsxImportSource @opentui/solid */
import type {DisplayMode} from '@cosmew/sdk';
import {taskIcon, taskShellLabel} from '../../../core/features/background-tasks/tasks';
import {sessionDisplayCost, type SessionUsageDisplay} from '../../../core/features/usage/logic';
import {createEffect, createMemo, For, mergeProps, onCleanup, Show} from 'solid-js';
import type {MouseEvent} from '@opentui/core';
import {useRenderer, type JSX} from '@opentui/solid';
import {nextGrapheme, textWidth} from '../../../input/text';
import {useInputEnabled} from '../../contexts/input-scope';
import {useBindingLabel} from '../../contexts/keymap';
import {useTheme} from '../../contexts/theme';
import {useTranslateText} from '../../contexts/ui-language';
import {useTerminalSize} from '../../hooks/use-terminal-size';
import {
  Box,
  KeyHint,
  Rule,
  SectionHeader,
  Text,
  TextLine,
  leadingSlashCommand,
  safeText,
  truncateText,
  useUiTheme,
} from '../../ui';
import {Autocomplete} from '../autocomplete';
import {History} from '../history';
import {editorName, isBashDraft, visualRows} from '../../../core/features/composer/logic';
import {
  ComposerFooter,
  SandboxBanner,
  SessionModeBanner,
  UpdateBanner,
  contextLeft,
  type ComposerFooterAction,
  type UpdateBannerState,
} from './status';
import {useComposer, type ComposerController, type ComposerOptions} from './use-composer';

export {useComposer, type ComposerController, type ComposerOptions, type SubmitAcceptance} from './use-composer';
export {
  editorName,
  visualRows,
  moveCursor,
  edit,
  insertText,
  verticalMove,
} from '../../../core/features/composer/logic';
export {
  ComposerFooter,
  SandboxBanner,
  SessionModeBanner,
  UpdateBanner,
  contextLeft,
  type ComposerFooterAction,
  type UpdateBannerState,
} from './status';

/** Keep a compact preview of queued messages so it cannot displace the active prompt. */
export function QueuedMessages(props: {messages: readonly string[]; width: number}) {
  const ui = useUiTheme();
  const tr = useTranslateText();
  const terminal = useTerminalSize();
  const send = useBindingLabel('Chat', 'chat:sendNow');
  const sendKey = () => send().split('/')[0] ?? '';
  const limit = () => Math.max(1, Math.min(5, Math.floor((terminal().rows - 8) / 4)));
  const title = () => `${tr('Queued', 'Đang chờ gửi')} · ${props.messages.length}`;
  return (
    <Show when={props.messages.length > 0}>
      <Box flexDirection="column" width={props.width} paddingLeft={2} minWidth={0}>
        <SectionHeader
          title={title()}
          extra={
            <Show
              when={
                sendKey() !== 'unbound' &&
                textWidth(`${title()}  ${sendKey()} ${tr('send now', 'gửi ngay')}`) <= props.width - 2
              }
            >
              <KeyHint keys={sendKey()} label={tr('send now', 'gửi ngay')} />
            </Show>
          }
        />
        <For each={props.messages.slice(-limit())}>
          {message => (
            <Text wrap="truncate-end" color={ui.color('dim')} backgroundColor={ui.color('userMessage')}>
              {`❯ ${safeText(message).replace(/\s*\n\s*/g, ' ')}`}
            </Text>
          )}
        </For>
      </Box>
    </Show>
  );
}

function ComposerHint(props: {controller: ComposerController; width: number; bash: boolean}) {
  const ui = useUiTheme();
  const tr = useTranslateText();
  const complete = useBindingLabel('Autocomplete', 'autocomplete:accept');
  const previous = useBindingLabel('Autocomplete', 'autocomplete:previous');
  const next = useBindingLabel('Autocomplete', 'autocomplete:next');
  const dismiss = useBindingLabel('Autocomplete', 'autocomplete:dismiss');
  const send = useBindingLabel('Chat', 'chat:submit');
  const newline = useBindingLabel('Chat', 'chat:newline');
  const mode = useBindingLabel('Chat', 'chat:cycleMode');
  const history = useBindingLabel('Global', 'history:search');
  const palette = useBindingLabel('Global', 'app:commandPalette');

  const computed = createMemo(() => {
    const controller = props.controller;
    const prevKey = previous().split('/')[0]!;
    const nextKey = next().split('/')[0]!;
    const sendKey = send().split('/')[0]!;
    const completeKey = complete().split('/')[0]!;
    const dismissKey = dismiss().split('/')[0]!;
    const newlineKey = newline().split('/')[0]!;
    const modeKey = mode().split('/')[0]!;
    const historyKey = history().split('/')[0]!;
    const paletteKey = palette().split('/')[0]!;
    const compact = props.width < 56;
    const suggestions = [
      [prevKey, nextKey].filter(key => key !== 'unbound').join('/'),
      compact ? '' : tr('select', 'chọn'),
    ];
    const enterAction =
      controller.selected < 0
        ? compact
          ? tr('send', 'gửi')
          : tr('send as typed', 'gửi nội dung đã nhập')
        : controller.completionRunsCommand
          ? tr('run', 'chạy')
          : tr('insert', 'chèn');
    const hints = controller.items.length
      ? [
          [sendKey, enterAction],
          [completeKey, compact ? tr('fill', 'điền') : tr('complete', 'hoàn thành')],
          suggestions,
          [dismissKey, compact ? '' : tr('dismiss', 'đóng')],
        ]
      : controller.startupSuggestion
        ? [
            [[completeKey, '→'].filter(key => key !== 'unbound').join('/'), tr('accept suggestion', 'dùng gợi ý')],
            [modeKey, tr('permissions', 'quyền')],
            ['/', tr('commands', 'lệnh')],
            ...(controller.workspaceAccess ? [['@', tr('files', 'tệp')]] : []),
            [paletteKey, tr('palette', 'bảng lệnh')],
            [historyKey, tr('history', 'lịch sử')],
          ]
        : [
            [
              sendKey,
              controller.busy
                ? tr('queue/steer', 'xếp hàng / điều hướng')
                : props.bash
                  ? tr('run shell', 'chạy lệnh shell')
                  : tr('send', 'gửi'),
            ],
            [newlineKey, tr('new line', 'xuống dòng')],
            ...(!controller.busy ? [[modeKey, tr('permissions', 'quyền')]] : []),
            ...(!controller.draft.value && !controller.busy
              ? [
                  ['/', tr('commands', 'lệnh')],
                  ...(controller.workspaceAccess ? [['@', tr('files', 'tệp')]] : []),
                  [paletteKey, tr('palette', 'bảng lệnh')],
                  [historyKey, tr('history', 'lịch sử')],
                ]
              : []),
          ];
    const vimHint = controller.vimMode === 'INSERT' ? '-- INSERT --' : '';
    let remaining = Math.max(0, props.width - 2 - textWidth(vimHint));
    const displayed: [string, string][] = [];
    for (const [key, label] of hints) {
      if (!key || key === 'unbound') continue;
      const size = textWidth(label ? `${key} ${label}` : key) + (vimHint || displayed.length ? 3 : 0);
      if (size > remaining) continue;
      displayed.push([key, label ?? '']);
      remaining -= size;
    }
    return {vimHint, displayed};
  });

  return (
    <Box width={props.width} paddingLeft={2}>
      <Text wrap="truncate-end" color={ui.color('dim')}>
        {computed().vimHint}
        <For each={computed().displayed}>
          {(entry, index) => (
            <Text>
              {computed().vimHint || index() ? ' · ' : ''}
              <KeyHint keys={entry[0]} label={entry[1]} />
            </Text>
          )}
        </For>
      </Text>
    </Box>
  );
}

export interface ComposerViewProps {
  usage?: SessionUsageDisplay;
  controller: ComposerController;
  width?: number;
  maxRows?: number;
  placeholder?: string;
  isActive?: boolean;
  /** Show shortcuts that apply to the current input state. */
  showHints?: boolean;
  /** Use the fullscreen bottom block. */
  fullscreen?: boolean;
  /** Centered home stage card presentation (OpenCode/Codex style focused composer). */
  heroStage?: boolean;
  /** Active display mode shown as an interactive status chip when room allows. */
  displayMode?: DisplayMode;
  /** Activity row directly above the composer. */
  activity?: JSX.Element;
  /** Warning line between the lower rule and the footer. */
  warning?: string;
  transcriptHint?: string;
  goalChip?: {label: string; active: boolean};
  updateBanner?: UpdateBannerState | null;
  toastInTranscript?: boolean;
  onFooterAction?: (action: ComposerFooterAction) => void;
  onSandboxClick?: () => void;
  onSessionModeClick?: () => void;
  onWarningClick?: () => void;
  onUpdateClick?: () => void;
  onUpdateDismiss?: () => void;
}

function isPrimaryClick(event: MouseEvent): boolean {
  return (
    (event.button === undefined || event.button === 0) &&
    !event.modifiers?.shift &&
    !event.modifiers?.alt &&
    !event.modifiers?.ctrl
  );
}

/** Controlled view lets the shell share interrupt ownership without refs. */
export function ComposerView(props: ComposerViewProps) {
  const terminal = useTerminalSize();
  const manageKey = useBindingLabel('Chat', 'history:next');
  const interruptKey = useBindingLabel('Chat', 'chat:cancel');
  const editorKey = useBindingLabel('Chat', 'chat:externalEditor');
  const theme = useTheme();
  const ui = useUiTheme();
  const tr = useTranslateText();

  const isActive = () => props.isActive !== false;
  const maxRows = () => Math.max(1, props.maxRows ?? 6);
  const showHints = () => props.showHints !== false;
  const fullscreen = () => !!props.fullscreen;
  const heroStage = () => !!props.heroStage;
  const compactExit = () => !!props.controller.exitKey && terminal().rows <= 10;
  const outerWidth = () => Math.max(1, props.width ?? terminal().columns ?? 80);
  const gutterCells = () => (heroStage() ? 4 : 2);
  const innerWidth = () => Math.max(1, outerWidth() - gutterCells());
  const taskRows = () => ((terminal().rows ?? 24) < 24 ? 1 : 3);
  const taskStart = () =>
    Math.max(0, props.controller.tasks.findIndex(task => task.id === props.controller.selectedTask) - taskRows() + 1);
  const hint = () => {
    if (props.controller.draft.value === '!') return props.placeholder ?? tr('Type a shell command', 'Nhập lệnh shell');
    if (props.controller.busy)
      return props.controller.queued.length
        ? tr('↑ edit queued messages', '↑ sửa tin nhắn đang chờ')
        : tr('Type to queue or steer', 'Nhập để xếp hàng hoặc điều hướng');
    const suggestion = props.controller.startupSuggestion;
    return (
      props.placeholder ??
      (suggestion
        ? `${tr('Suggestion', 'Gợi ý')} · ${suggestion}`
        : outerWidth() >= 56
          ? tr('Ask anything, or type / for commands, @ for files', 'Nhập câu hỏi, / để xem lệnh, @ để chọn tệp')
          : tr('Type a message', 'Nhập tin nhắn'))
    );
  };
  // `#` is only a dispatch prefix now: it keeps the normal prompt and rules (spec 2).
  const mode = () => (isBashDraft(props.controller.draft) ? 'bash' : 'prompt');
  const promptColor = () =>
    mode() === 'bash' ? ui.color('bashMode') : theme.color(props.controller.busy ? 'foregroundMuted' : 'foreground');
  const ruleColor = () => (mode() === 'bash' ? ui.color('bashMode') : undefined);
  const accentBarColor = () => (mode() === 'bash' ? ui.color('bashMode') : ui.color('accent'));
  const displayValue = () =>
    mode() === 'prompt' ? props.controller.draft.value : props.controller.draft.value.slice(1);
  const slashCommand = createMemo(() => (mode() === 'prompt' ? leadingSlashCommand(displayValue()) : null));
  const commandStart = () => slashCommand()?.[1]?.length ?? 0;
  const commandEnd = () => slashCommand()?.[0].length ?? 0;
  const displayCursor = () => Math.max(0, props.controller.draft.cursor - (mode() === 'prompt' ? 0 : 1));
  const placeholder = createMemo(() => {
    const text = safeText(hint());
    if (!text) return {first: ' ', rest: ''};
    const end = nextGrapheme(text, 0);
    return {first: text.slice(0, end), rest: text.slice(end)};
  });
  const marker = () => (mode() === 'bash' ? '! ' : '❯ ');
  // Reserve a cell at the wrap edge for the caret.
  const rows = createMemo(() => visualRows(displayValue(), innerWidth() - 1));
  const cursorRow = createMemo(() =>
    Math.max(
      0,
      rows().findLastIndex(row => row.start <= displayCursor()),
    ),
  );
  const first = () => Math.max(0, cursorRow() - maxRows() + 1);
  const visibleRows = () => rows().slice(first(), first() + maxRows());
  const selectionRange = createMemo(() => {
    const draft = props.controller.draft;
    const prefixLength = mode() === 'prompt' ? 0 : 1;
    const anchor = Math.max(0, (draft.selectionAnchor ?? draft.cursor) - prefixLength);
    const vimRange = props.controller.vimRange;
    return {
      from: vimRange ? Math.max(0, vimRange[0] - prefixLength) : Math.min(anchor, displayCursor()),
      to: vimRange ? Math.max(0, vimRange[1] - prefixLength) : Math.max(anchor, displayCursor()),
    };
  });
  const effort = () =>
    props.controller.status.activeModel?.reasoningEfforts?.length
      ? safeText(props.controller.status.reasoningEffort ?? 'default')
      : '';
  const multiline = createMemo(() => displayValue().split('\n').length);
  const multilineLabel = () =>
    `${tr('Multiline · line', 'Nhiều dòng · dòng')} ${displayValue().slice(0, displayCursor()).split('\n').length}/${multiline()}`;
  const slot = () =>
    props.controller.slotNotice ||
    (!props.controller.exitKey && props.controller.pasteDeletedHint
      ? tr('ctrl+y to paste deleted text', 'ctrl+y để dán đoạn đã xóa')
      : '');

  let renderer: ReturnType<typeof useRenderer> | undefined;
  try {
    renderer = useRenderer();
  } catch {
    renderer = undefined;
  }
  const inputEnabled = useInputEnabled(() => isActive());
  const imeActive = () =>
    outerWidth() >= 6 && inputEnabled() && !props.controller.search && !props.controller.shortcuts;
  const imeCaret = createMemo(() => {
    if (!imeActive()) return null;
    const prefixCells = textWidth(heroStage() ? `┃ ${marker()}` : marker());
    if (!displayValue()) {
      return {row: 0, col: Math.min(Math.max(0, outerWidth() - 1), prefixCells)};
    }
    const visRow = Math.max(0, cursorRow() - first());
    const currentRow = visibleRows()[visRow];
    const offset = currentRow ? Math.max(0, Math.min(currentRow.text.length, displayCursor() - currentRow.start)) : 0;
    const beforeWidth = currentRow ? textWidth(safeText(currentRow.text.slice(0, offset))) : 0;
    return {row: visRow, col: Math.min(Math.max(0, outerWidth() - 1), prefixCells + beforeWidth)};
  });
  let inputBox: {screenX: number; screenY: number; isDestroyed?: boolean} | undefined;
  let ownedCursor = false;
  let lastCursorKey = '';
  const syncImeCursor = () => {
    if (typeof renderer?.setCursorPosition !== 'function') return;
    const caretPos = imeCaret();
    if (!caretPos) {
      if (ownedCursor) {
        renderer.setCursorPosition(0, 0, false);
        ownedCursor = false;
        lastCursorKey = '';
      }
      return;
    }
    if (!inputBox || inputBox.isDestroyed) return;
    const x = Math.trunc(inputBox.screenX) + caretPos.col + 1;
    const y = Math.trunc(inputBox.screenY) + caretPos.row + 1;
    if (!Number.isFinite(x) || !Number.isFinite(y) || x <= 0 || y <= 0) return;
    const key = `${x}:${y}`;
    if (ownedCursor && lastCursorKey === key) return;
    renderer.setCursorPosition(x, y, true);
    ownedCursor = true;
    lastCursorKey = key;
  };
  createEffect(() => {
    const caretPos = imeCaret();
    if (!caretPos) {
      if (ownedCursor && typeof renderer?.setCursorPosition === 'function') {
        renderer.setCursorPosition(0, 0, false);
        ownedCursor = false;
        lastCursorKey = '';
      }
      return;
    }
    syncImeCursor();
  });
  onCleanup(() => {
    if (ownedCursor && typeof renderer?.setCursorPosition === 'function') {
      renderer.setCursorPosition(0, 0, false);
    }
  });

  return (
    <Show
      when={outerWidth() >= 6}
      fallback={
        <TextLine width={outerWidth()} wrap="truncate-end">
          {props.controller.draft.value || hint()}
        </TextLine>
      }
    >
      <Show
        when={!props.controller.search}
        fallback={
          <Show when={props.controller.search}>
            {search => {
              const found = createMemo(() => {
                const needle = search().query.normalize('NFC').toLocaleLowerCase();
                return (
                  props.controller.searchFound ??
                  search().entries.filter(e => e.content.normalize('NFC').toLocaleLowerCase().includes(needle))
                );
              });
              const matches = createMemo(() => found().map(e => e.content));
              const timestamps = createMemo(() => {
                const items = found();
                return items.some(e => e.timestamp) ? items.map(e => e.timestamp) : undefined;
              });
              return (
                <Box flexDirection="column" width={outerWidth()} minWidth={0}>
                  <QueuedMessages messages={props.controller.queued} width={outerWidth()} />
                  {props.activity}
                  <History
                    query={search().query}
                    matches={matches()}
                    timestamps={timestamps()}
                    scope={search().scope}
                    selected={search().selected}
                    width={outerWidth()}
                    notice={props.controller.notice || undefined}
                    onSelect={index => props.controller.searchSelect(index)}
                    onAccept={index => {
                      props.controller.searchSelect(index);
                      props.controller.acceptSearch();
                    }}
                    onScroll={delta => props.controller.searchMove(delta)}
                  />
                </Box>
              );
            }}
          </Show>
        }
      >
        <Box flexDirection="column" width={outerWidth()} minWidth={0}>
          <Show when={!compactExit()}>
            <QueuedMessages messages={props.controller.queued} width={outerWidth()} />
            {props.activity}
          </Show>
          <Show when={!compactExit() && props.controller.items.length > 0}>
            <Autocomplete
              items={props.controller.items}
              selected={props.controller.selected}
              query={props.controller.completionQuery}
              width={outerWidth()}
              onSelect={index => props.controller.selectCompletion(index)}
              onAccept={index => props.controller.acceptCompletionAt(index)}
              onScroll={delta => props.controller.moveCompletion(delta)}
            />
          </Show>
          <Show when={!compactExit() && !props.controller.items.length && (slot() || multiline() > 1)}>
            <Box width={outerWidth()} paddingX={2} justifyContent={slot() ? 'flex-end' : 'flex-start'} minWidth={0}>
              <Show
                when={slot()}
                fallback={
                  <Text wrap="truncate-end" color={ui.color('dim')}>
                    {multilineLabel()}
                    <Show when={editorKey() !== 'unbound' && outerWidth() >= 56}>
                      {' · '}
                      <KeyHint
                        keys={editorKey().split('/')[0]!}
                        label={`${tr('edit in', 'sửa bằng')} ${editorName()}`}
                      />
                    </Show>
                  </Text>
                }
              >
                <Show
                  when={!props.controller.exitKey && props.controller.pasteDeletedHint && !props.controller.slotNotice}
                  fallback={
                    <Text wrap="truncate-end" color={ui.color('dim')}>
                      {slot()}
                    </Text>
                  }
                >
                  <KeyHint keys="ctrl+y" label={tr('to paste deleted text', 'để dán đoạn đã xóa')} />
                </Show>
              </Show>
            </Box>
          </Show>
          <Show when={!compactExit() && props.controller.images.length > 0}>
            <Box paddingLeft={2} gap={1} width={outerWidth()} flexWrap="wrap">
              <For each={props.controller.images}>
                {(image, index) => (
                  <Text inverse={props.controller.selectedImage === index()} color={ui.color('dim')}>
                    {image.label}
                  </Text>
                )}
              </For>
              <Text color={ui.color('dim')}>{tr('← select · delete remove', '← chọn · Delete để xóa')}</Text>
            </Box>
          </Show>
          <Rule width={outerWidth()} color={ruleColor()} />
          <Box
            ref={node => {
              inputBox = node;
            }}
            renderAfter={syncImeCursor}
            flexDirection="column"
            width={outerWidth()}
            minWidth={0}
          >
            <Show
              when={displayValue()}
              fallback={
                <Text wrap="truncate-end">
                  <Show when={heroStage()}>
                    <Text color={accentBarColor()}>{'┃ '}</Text>
                  </Show>
                  <Text color={promptColor()}>{marker()}</Text>
                  <Text color={theme.color('foregroundSubtle')}>
                    <Text inverse={isActive()}>{placeholder().first}</Text>
                    {truncateText(
                      placeholder().rest,
                      Math.max(1, outerWidth() - gutterCells() - textWidth(placeholder().first)),
                    )}
                  </Text>
                </Text>
              }
            >
              <For each={visibleRows()}>
                {(row, index) => {
                  const rowIndex = () => first() + index();
                  const caret = () => isActive() && cursorRow() === rowIndex();
                  const caretOffset = () => displayCursor() - row.start;
                  const segments = createMemo(() => {
                    const {from, to} = selectionRange();
                    const boundaries = new Set([
                      0,
                      row.text.length,
                      Math.max(0, Math.min(row.text.length, from - row.start)),
                      Math.max(0, Math.min(row.text.length, to - row.start)),
                    ]);
                    for (const boundary of [commandStart(), commandEnd()]) {
                      if (boundary > row.start && boundary < row.start + row.text.length)
                        boundaries.add(boundary - row.start);
                    }
                    if (caret()) {
                      boundaries.add(caretOffset());
                      boundaries.add(nextGrapheme(row.text, caretOffset()));
                    }
                    const points = [...boundaries].sort((a, b) => a - b);
                    return points.slice(0, -1).map((start, part) => {
                      const end = points[part + 1]!;
                      const selected = row.start + start >= from && row.start + start < to;
                      const isCaret = caret() && start === caretOffset();
                      const command = row.start + start >= commandStart() && row.start + start < commandEnd();
                      const selectionBg = selected && !isCaret ? theme.color('selection') : undefined;
                      const selectionFg =
                        selected && !isCaret && !command ? theme.color('selectionForeground') : undefined;
                      return {
                        start,
                        text: safeText(row.text.slice(start, end)),
                        tint: command ? ui.color('command') : selectionFg,
                        backgroundColor: selectionBg,
                        inverse: isCaret,
                        underline: selected && !isCaret && !theme.colors,
                      };
                    });
                  });
                  return (
                    <Box minWidth={0}>
                      <Show when={heroStage()}>
                        <Text color={accentBarColor()}>{'┃ '}</Text>
                      </Show>
                      <Text color={promptColor()}>{rowIndex() === 0 ? marker() : '  '}</Text>
                      <Text wrap="truncate-end" color={theme.color('foreground')}>
                        <For each={segments()}>
                          {segment => (
                            <Text
                              color={segment.tint}
                              backgroundColor={segment.backgroundColor}
                              inverse={segment.inverse}
                              underline={segment.underline}
                            >
                              {segment.text}
                            </Text>
                          )}
                        </For>
                        <Show when={caret() && caretOffset() === row.text.length}>
                          <Text inverse> </Text>
                        </Show>
                      </Text>
                    </Box>
                  );
                }}
              </For>
            </Show>
          </Box>
          <Show when={heroStage()}>
            <Box width={outerWidth()} height={1} flexShrink={0}>
              <Text color={accentBarColor()}>{'┃'}</Text>
            </Box>
            <Box width={outerWidth()} height={1} flexDirection="row" justifyContent="space-between" flexShrink={0}>
              <Box flexDirection="row" flexWrap="no-wrap" overflow="hidden" flexShrink={1} minWidth={0}>
                <Text flexShrink={0} color={accentBarColor()}>
                  {'┃ '}
                </Text>
                <Show
                  when={props.controller.vimMode}
                  fallback={
                    <>
                      <Text
                        flexShrink={1}
                        wrap="truncate-end"
                        color={
                          props.controller.status.selection?.modelId ? theme.color('foreground') : ui.color('warning')
                        }
                        onMouseDown={
                          props.onFooterAction
                            ? event => {
                                if (!inputEnabled() || !isPrimaryClick(event)) return;
                                event.stopPropagation();
                                props.onFooterAction?.('model');
                              }
                            : undefined
                        }
                      >
                        {safeText(
                          props.controller.status.selection?.modelId ?? tr('No model selected', 'Chưa chọn mô hình'),
                        )}
                      </Text>
                      <Show when={effort()}>
                        {level => (
                          <>
                            <Text flexShrink={0} color={ui.color('dim')}>
                              {' · '}
                            </Text>
                            <Text
                              flexShrink={0}
                              color={ui.color('thinking')}
                              onMouseDown={
                                props.onFooterAction
                                  ? event => {
                                      if (!inputEnabled() || !isPrimaryClick(event)) return;
                                      event.stopPropagation();
                                      props.onFooterAction?.('effort');
                                    }
                                  : undefined
                              }
                            >
                              {`◐ ${level()}`}
                            </Text>
                          </>
                        )}
                      </Show>
                      <Show when={props.controller.status.fastMode}>
                        <Text flexShrink={0} color={ui.color('dim')}>
                          {' · '}
                        </Text>
                        <Text
                          flexShrink={0}
                          color={theme.color('warning')}
                          onMouseDown={
                            props.onFooterAction
                              ? event => {
                                  if (!inputEnabled() || !isPrimaryClick(event)) return;
                                  event.stopPropagation();
                                  props.onFooterAction?.('fast');
                                }
                              : undefined
                          }
                        >
                          {tr('⚡ fast', '⚡ nhanh')}
                        </Text>
                      </Show>
                    </>
                  }
                >
                  {vim => (
                    <Text flexShrink={0} color={ui.color('dim')}>
                      {`-- ${vim()} --${props.controller.vimPending ? ` ${props.controller.vimPending}` : ''}`}
                    </Text>
                  )}
                </Show>
              </Box>
              <Box flexDirection="row" flexWrap="no-wrap" flexShrink={0} marginLeft={2}>
                <Show
                  when={props.controller.items.length > 0}
                  fallback={
                    <>
                      <Show when={props.controller.startupSuggestion && !displayValue()}>
                        <Text flexShrink={0} color={ui.color('dim')}>
                          <KeyHint keys="Tab" label={tr('accept', 'chấp nhận')} />
                          {' · '}
                        </Text>
                      </Show>
                      <Text flexShrink={0} color={ui.color('dim')}>
                        <KeyHint keys="Enter" label={mode() === 'bash' ? tr('run', 'chạy') : tr('send', 'gửi')} />
                        {' · '}
                      </Text>
                      <Text
                        flexShrink={0}
                        color={ui.color('dim')}
                        onMouseDown={
                          props.onFooterAction
                            ? event => {
                                if (!inputEnabled() || !isPrimaryClick(event)) return;
                                event.stopPropagation();
                                props.onFooterAction?.('cycleMode');
                              }
                            : undefined
                        }
                      >
                        <KeyHint keys="Shift+Tab" label={tr('mode', 'chế độ')} />
                      </Text>
                    </>
                  }
                >
                  <Text flexShrink={0} color={ui.color('dim')}>
                    <KeyHint
                      keys="enter"
                      label={
                        props.controller.selected < 0
                          ? tr('send as typed', 'gửi nội dung đã nhập')
                          : props.controller.completionRunsCommand
                            ? tr('run', 'chạy')
                            : tr('insert', 'chèn')
                      }
                    />
                    {' · '}
                    <KeyHint keys="tab" label={tr('complete', 'hoàn thành')} />
                    {' · '}
                    <KeyHint keys="↑/↓" label={tr('select', 'chọn')} />
                    {' · '}
                    <KeyHint keys="esc" label={tr('dismiss', 'đóng')} />
                  </Text>
                </Show>
              </Box>
            </Box>
          </Show>
          <Rule width={outerWidth()} color={ruleColor()} />
          <Show when={heroStage()}>
            <UpdateBanner
              banner={compactExit() ? undefined : props.updateBanner}
              width={outerWidth()}
              inset={0}
              isActive={isActive()}
              onUpdate={props.onUpdateClick}
              onDismiss={props.onUpdateDismiss}
            />
          </Show>
          <Show when={!heroStage()}>
            <Show when={!compactExit() && fullscreen() && props.warning}>
              <Box paddingLeft={2} width={outerWidth()}>
                <TextLine
                  width={Math.max(1, outerWidth() - 2)}
                  color={theme.color('warning')}
                  onMouseDown={
                    props.onWarningClick
                      ? event => {
                          if (!inputEnabled() || !isPrimaryClick(event)) return;
                          event.stopPropagation();
                          props.onWarningClick?.();
                        }
                      : undefined
                  }
                >
                  {`⚠ ${props.warning}`}
                </TextLine>
              </Box>
            </Show>
            <Show
              when={
                !compactExit() &&
                !props.controller.shortcuts &&
                isActive() &&
                showHints() &&
                (!props.controller.vimMode || props.controller.vimMode === 'INSERT')
              }
              fallback={
                <Show
                  when={!compactExit() && !props.controller.shortcuts && props.controller.vimMode}
                  fallback={
                    <Show when={!compactExit() && fullscreen() && !props.controller.shortcuts}>
                      <Text> </Text>
                    </Show>
                  }
                >
                  <Box width={outerWidth()} paddingX={2} justifyContent="space-between" minWidth={0}>
                    <Text color={ui.color('dim')}>{`-- ${props.controller.vimMode} --`}</Text>
                    <Show when={props.controller.vimPending}>
                      {pending => <Text color={ui.color('dim')}>{pending()}</Text>}
                    </Show>
                  </Box>
                </Show>
              }
            >
              <ComposerHint controller={props.controller} width={outerWidth()} bash={mode() === 'bash'} />
            </Show>
            <SandboxBanner
              enabled={!compactExit() && props.controller.status.sandbox.enabled}
              count={props.controller.status.sandboxBlockedOperations}
              isActive={isActive()}
              onClick={props.onSandboxClick}
            />
            <SessionModeBanner
              mode={compactExit() ? 'chat' : props.controller.status.mode}
              width={outerWidth()}
              isActive={isActive()}
              onClick={props.onSessionModeClick}
            />
            <UpdateBanner
              banner={compactExit() ? undefined : props.updateBanner}
              width={outerWidth()}
              isActive={isActive()}
              onUpdate={props.onUpdateClick}
              onDismiss={props.onUpdateDismiss}
            />
            <Show when={!compactExit() && !props.controller.shortcuts && props.controller.tasks.length > 0}>
              <Box flexDirection="column" width={outerWidth()} paddingLeft={2} minWidth={0}>
                <Text wrap="truncate-end" color={ui.color('dim')}>
                  {tr(`Tasks · ${manageKey()} to manage`, `Tác vụ · ${manageKey()} để quản lý`)}
                </Text>
                <For each={props.controller.tasks.slice(taskStart(), taskStart() + taskRows())}>
                  {(task, index) => (
                    <Text
                      wrap="truncate-end"
                      inverse={task.id === props.controller.selectedTask}
                      color={theme.color('foreground')}
                    >
                      {`${task.id === props.controller.selectedTask ? '❯' : '·'} ${taskIcon(task)} ${
                        task.kind === 'shell'
                          ? taskShellLabel(task, taskStart() + index() + 1)
                          : truncateText(safeText(task.description).replace(/\s+/g, ' '), 54)
                      }`}
                    </Text>
                  )}
                </For>
                <Show when={props.controller.tasks.length > taskRows()}>
                  <Text wrap="truncate-end" dimColor>
                    {tr(
                      `${props.controller.tasks.length} tasks · ←/→ select after ↓`,
                      `${props.controller.tasks.length} tác vụ · ↓ rồi ←/→ để chọn`,
                    )}
                  </Text>
                </Show>
              </Box>
            </Show>
            <ComposerFooter
              mode={props.controller.status.permissionMode}
              bash={mode() === 'bash'}
              busy={props.controller.busy}
              interruptKey={interruptKey()}
              model={props.controller.status.selection?.modelId}
              effort={effort()}
              fastMode={props.controller.status.fastMode}
              costUSD={props.usage ? props.usage.costUSD : sessionDisplayCost(props.controller.status.usage)}
              showHelp={
                isActive() &&
                !props.controller.draft.value &&
                (!props.controller.vimMode || props.controller.vimMode === 'NORMAL')
              }
              agents={0}
              shells={props.controller.tasks.length ? 0 : props.controller.backgroundShells}
              width={outerWidth()}
              shortcuts={props.controller.shortcuts ? props.controller.shortcutColumns : undefined}
              exitKey={props.controller.exitKey}
              message={
                (props.toastInTranscript && props.controller.notice === props.controller.toast
                  ? undefined
                  : props.controller.notice) || props.controller.completionError
              }
              remaining={contextLeft(props.controller.context)}
              context={
                (props.usage ? props.usage.context : props.controller.status.usage?.responseContext) ?? undefined
              }
              transcriptHint={props.transcriptHint}
              goalChip={props.goalChip}
              displayMode={props.displayMode}
              isActive={isActive()}
              onAction={props.onFooterAction}
            />
          </Show>
        </Box>
      </Show>
    </Show>
  );
}

export interface ComposerProps extends Omit<ComposerOptions, 'inputWidth'> {
  width?: number;
  maxRows?: number;
  placeholder?: string;
}

export function Composer(props: ComposerProps) {
  const terminal = useTerminalSize();
  const controller = useComposer(
    mergeProps(props, {
      get startupSuggestion() {
        return props.placeholder === undefined ? props.startupSuggestion : (false as const);
      },
      get inputWidth() {
        return Math.max(1, (props.width ?? terminal().columns ?? 80) - 3);
      },
    }),
  );
  return (
    <ComposerView
      controller={controller}
      width={props.width}
      maxRows={props.maxRows}
      placeholder={props.placeholder}
      isActive={props.isActive}
    />
  );
}
