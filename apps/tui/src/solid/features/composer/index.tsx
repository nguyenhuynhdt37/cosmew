/** @jsxImportSource @opentui/solid */
import {createMemo, For, mergeProps, Show} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {nextGrapheme, textWidth} from '../../../input/text';
import {useBindingLabel} from '../../contexts/keymap';
import {useTheme} from '../../contexts/theme';
import {useTerminalSize} from '../../hooks/use-terminal-size';
import {Box, Rule, Text, TextLine, leadingSlashCommand, safeText, useUiTheme} from '../../ui';
import {Autocomplete} from '../autocomplete';
import {History} from '../history';
import {editorName, visualRows} from './logic';
import {ComposerFooter, SandboxBanner, SessionModeBanner, contextLeft} from './status';
import {useComposer, type ComposerController, type ComposerOptions} from './use-composer';

export {useComposer, type ComposerController, type ComposerOptions, type SubmitAcceptance} from './use-composer';
export {editorName, visualRows, moveCursor, edit, insertText, verticalMove} from './logic';
export {ComposerFooter, SandboxBanner, SessionModeBanner, contextLeft} from './status';

/** Messages typed while a turn runs: `❯ text` on the user background, then the send-now hint (spec 2). */
export function QueuedMessages(props: {messages: readonly string[]; width: number}) {
  const ui = useUiTheme();
  return (
    <Show when={props.messages.length > 0}>
      <Box flexDirection="column" width={props.width} minWidth={0}>
        <Text> </Text>
        <For each={props.messages}>
          {message => (
            <Box flexDirection="column" width={props.width} minWidth={0}>
              <Text wrap="truncate-end" color={ui.color('dim')} backgroundColor={ui.color('userMessage')}>
                {`❯ ${safeText(message).replace(/\s*\n\s*/g, ' ')}`}
              </Text>
              <Text wrap="truncate-end" color={ui.color('dim')}>
                {'  ⎿  Queued · ctrl+x ctrl+s to send now'}
              </Text>
            </Box>
          )}
        </For>
        <Text> </Text>
      </Box>
    </Show>
  );
}

function ComposerHint(props: {controller: ComposerController; width: number; bash: boolean}) {
  const ui = useUiTheme();
  const complete = useBindingLabel('Autocomplete', 'autocomplete:accept');
  const previous = useBindingLabel('Autocomplete', 'autocomplete:previous');
  const next = useBindingLabel('Autocomplete', 'autocomplete:next');
  const dismiss = useBindingLabel('Autocomplete', 'autocomplete:dismiss');
  const send = useBindingLabel('Chat', 'chat:submit');
  const newline = useBindingLabel('Chat', 'chat:newline');
  const mode = useBindingLabel('Chat', 'chat:cycleMode');
  const history = useBindingLabel('Global', 'history:search');

  const computed = createMemo(() => {
    const controller = props.controller;
    const prevKey = previous().split('/')[0]!;
    const nextKey = next().split('/')[0]!;
    const newlineKey = newline().split('/')[0]!;
    const suggestions = [[prevKey, nextKey].filter(key => key !== 'unbound').join('/'), 'select'];
    const enterAction = controller.selected < 0 ? 'send as typed' : controller.completionRunsCommand ? 'run' : 'insert';
    const hints = controller.items.length
      ? [[complete(), 'complete'], [send(), enterAction], suggestions, [dismiss(), 'dismiss']]
      : controller.startupSuggestion
        ? [
            [[complete(), '→'].filter(key => key !== 'unbound').join('/'), 'accept suggestion'],
            ...(controller.vimMode ? [] : [['?', 'shortcuts']]),
            [mode(), 'permissions'],
            ['/', 'commands'],
            ...(controller.workspaceAccess ? [['@', 'files']] : []),
            [history(), 'history'],
          ]
        : [
            [send(), controller.busy ? 'queue' : props.bash ? 'run shell' : 'send'],
            [newlineKey, 'new line'],
            [mode(), 'permissions'],
            ...(!controller.draft.value && !controller.busy
              ? [['/', 'commands'], ...(controller.workspaceAccess ? [['@', 'files']] : []), [history(), 'history']]
              : []),
          ];
    const vimHint = controller.vimMode === 'INSERT' ? '-- INSERT --' : '';
    let remaining = Math.max(0, props.width - 2 - textWidth(vimHint));
    const displayed: [string, string][] = [];
    for (const [key, label] of hints) {
      if (!key || key === 'unbound' || !label) continue;
      const size = textWidth(`${key} ${label}`) + (vimHint || displayed.length ? 3 : 0);
      if (size > remaining) continue;
      displayed.push([key, label]);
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
              <Text color={ui.color('command')}>{entry[0]}</Text> {entry[1]}
            </Text>
          )}
        </For>
      </Text>
    </Box>
  );
}

export interface ComposerViewProps {
  controller: ComposerController;
  width?: number;
  maxRows?: number;
  placeholder?: string;
  isActive?: boolean;
  /** Show shortcuts that apply to the current input state. */
  showHints?: boolean;
  /** Fullscreen bottom block: fixed effort row, blank row before the footer. */
  fullscreen?: boolean;
  /** Spinner and tip, directly above the effort row. */
  activity?: JSX.Element;
  /** Warning line between the lower rule and the footer. */
  warning?: string;
  transcriptHint?: string;
}

/** Controlled view lets the shell share interrupt ownership without refs. */
export function ComposerView(props: ComposerViewProps) {
  const terminal = useTerminalSize();
  const manageKey = useBindingLabel('Chat', 'history:next');
  const theme = useTheme();
  const ui = useUiTheme();

  const isActive = () => props.isActive !== false;
  const maxRows = () => Math.max(1, props.maxRows ?? 6);
  const showHints = () => props.showHints !== false;
  const fullscreen = () => !!props.fullscreen;
  const outerWidth = () => Math.max(1, props.width ?? terminal().columns ?? 80);
  const innerWidth = () => Math.max(1, outerWidth() - 2);
  const taskRows = () => ((terminal().rows ?? 24) < 24 ? 1 : 3);
  const taskStart = () =>
    Math.max(0, props.controller.tasks.findIndex(task => task.id === props.controller.selectedTask) - taskRows() + 1);
  // Running: empty placeholder, or the queue hint when messages wait (spec 2).
  const hint = () =>
    props.controller.busy
      ? props.controller.queued.length
        ? 'Press up to edit queued messages'
        : ''
      : (props.placeholder ??
        props.controller.startupSuggestion ??
        (props.controller.draft.value === '!' ? 'Type a shell command' : ''));
  // `#` is only a dispatch prefix now: it keeps the normal prompt and rules (spec 2).
  const mode = () => (props.controller.draft.value.startsWith('!') ? 'bash' : 'prompt');
  const promptColor = () =>
    mode() === 'bash' ? ui.color('bashMode') : theme.color(props.controller.busy ? 'foregroundMuted' : 'foreground');
  const ruleColor = () => (mode() === 'bash' ? ui.color('bashMode') : undefined);
  const displayValue = () =>
    mode() === 'prompt' ? props.controller.draft.value : props.controller.draft.value.slice(1);
  const slashCommand = createMemo(() => (mode() === 'prompt' ? leadingSlashCommand(displayValue()) : null));
  const commandStart = () => slashCommand()?.[1]?.length ?? 0;
  const commandEnd = () => slashCommand()?.[0].length ?? 0;
  const displayCursor = () => Math.max(0, props.controller.draft.cursor - (mode() === 'prompt' ? 0 : 1));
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
  // One right-aligned slot above the rule: the deleted-text hint, the editor hint, else the effort line.
  const slot = () =>
    props.controller.slotNotice
      ? props.controller.slotNotice
      : props.controller.pasteDeletedHint
        ? 'ctrl+y to paste deleted text'
        : displayValue().includes('\n')
          ? `ctrl+g to edit in ${editorName()}`
          : '';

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
              const found = () =>
                search().entries.filter(e =>
                  e.content.toLocaleLowerCase().includes(search().query.toLocaleLowerCase()),
                );
              return (
                <Box flexDirection="column" width={outerWidth()} minWidth={0}>
                  <QueuedMessages messages={props.controller.queued} width={outerWidth()} />
                  {props.activity}
                  <History
                    query={search().query}
                    matches={found().map(e => e.content)}
                    timestamps={found().some(e => e.timestamp) ? found().map(e => e.timestamp) : undefined}
                    scope={search().scope}
                    selected={search().selected}
                    width={outerWidth()}
                    notice={props.controller.notice || undefined}
                  />
                </Box>
              );
            }}
          </Show>
        }
      >
        <Box flexDirection="column" width={outerWidth()} minWidth={0}>
          <QueuedMessages messages={props.controller.queued} width={outerWidth()} />
          {props.activity}
          <Show when={props.controller.items.length > 0}>
            <Autocomplete items={props.controller.items} selected={props.controller.selected} width={outerWidth()} />
          </Show>
          <Show when={!props.controller.items.length && (fullscreen() || slot() || effort())}>
            {/* Reference: effort and deleted-text hint end two cells before the edge; the editor hint ends 18 cells before. */}
            <Box width={outerWidth()} justifyContent="flex-end" paddingRight={slot().startsWith('ctrl+g') ? 18 : 2}>
              <Show
                when={slot()}
                fallback={
                  <Show when={effort()} fallback={<Text> </Text>}>
                    <Text color={ui.color('dim')}>
                      <Text color={ui.color('thinking')}>{`◐ ${effort()}`}</Text> ·{' '}
                      <Text color={ui.color('command')}>/effort</Text>
                    </Text>
                  </Show>
                }
              >
                <Text color={ui.color('dim')}>{slot()}</Text>
              </Show>
            </Box>
          </Show>
          <Show when={props.controller.images.length > 0}>
            <Box paddingLeft={2} gap={1} width={outerWidth()} flexWrap="wrap">
              <For each={props.controller.images}>
                {(image, index) => (
                  <Text inverse={props.controller.selectedImage === index()} color={ui.color('dim')}>
                    {image.label}
                  </Text>
                )}
              </For>
              <Text color={ui.color('dim')}>← select · delete remove</Text>
            </Box>
          </Show>
          <Rule width={outerWidth()} color={ruleColor()} />
          <Box flexDirection="column" width={outerWidth()} minWidth={0}>
            <Show
              when={displayValue()}
              fallback={
                <Text wrap="truncate-end">
                  <Text color={promptColor()}>{marker()}</Text>
                  <Text color={theme.color('foregroundSubtle')}>
                    <Text inverse={isActive()}>{safeText(hint()).slice(0, 1) || ' '}</Text>
                    {safeText(hint()).slice(1)}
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
                      const command = row.start + start >= commandStart() && row.start + start < commandEnd();
                      return {
                        start,
                        text: safeText(row.text.slice(start, end)),
                        tint: command ? ui.color('command') : undefined,
                        inverse: selected || (caret() && start === caretOffset()),
                      };
                    });
                  });
                  return (
                    <Box minWidth={0}>
                      <Text color={promptColor()}>{rowIndex() === 0 ? marker() : '  '}</Text>
                      <Text wrap="truncate-end" color={theme.color('foreground')}>
                        <For each={segments()}>
                          {segment => (
                            <Text color={segment.tint} inverse={segment.inverse}>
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
          <Rule width={outerWidth()} color={ruleColor()} />
          <Show when={fullscreen() && props.warning}>
            <Box paddingLeft={2} width={outerWidth()}>
              <TextLine width={Math.max(1, outerWidth() - 2)} color={theme.color('warning')}>
                {`⚠ ${props.warning}`}
              </TextLine>
            </Box>
          </Show>
          <Show
            when={
              !props.controller.shortcuts &&
              isActive() &&
              showHints() &&
              (!props.controller.vimMode || props.controller.vimMode === 'INSERT')
            }
            fallback={
              <Show
                when={props.controller.vimMode && props.controller.vimMode !== 'NORMAL'}
                fallback={
                  <Show when={fullscreen() && !props.controller.shortcuts}>
                    <Text> </Text>
                  </Show>
                }
              >
                <Box width={outerWidth()} paddingLeft={2}>
                  <Text color={ui.color('dim')}>{`-- ${props.controller.vimMode} --`}</Text>
                </Box>
              </Show>
            }
          >
            <ComposerHint controller={props.controller} width={outerWidth()} bash={mode() === 'bash'} />
          </Show>
          <SandboxBanner
            enabled={props.controller.status.sandbox.enabled}
            count={props.controller.status.sandboxBlockedOperations}
          />
          <SessionModeBanner mode={props.controller.status.mode} width={outerWidth()} />
          <Show when={!props.controller.shortcuts && props.controller.tasks.length > 0}>
            <Box flexDirection="column" width={outerWidth()} paddingLeft={2} minWidth={0}>
              <Text wrap="truncate-end" color={ui.color('dim')}>
                {`Tasks · ${manageKey()} to manage`}
              </Text>
              <For each={props.controller.tasks.slice(taskStart(), taskStart() + taskRows())}>
                {task => (
                  <Text wrap="truncate-end" inverse={task.id === props.controller.selectedTask} color={ui.color('dim')}>
                    {`${task.id === props.controller.selectedTask ? '❯' : '●'} ${task.kind} · ${safeText(task.description).replace(/\s+/g, ' ')}${task.foreground ? '' : ' · background'}`}
                  </Text>
                )}
              </For>
              <Show when={props.controller.tasks.length > taskRows()}>
                <Text
                  wrap="truncate-end"
                  dimColor
                >{`${props.controller.tasks.length} tasks · ←/→ select after ↓`}</Text>
              </Show>
            </Box>
          </Show>
          <ComposerFooter
            mode={props.controller.status.permissionMode}
            bash={mode() === 'bash'}
            busy={props.controller.busy}
            agents={props.controller.agents}
            shells={props.controller.backgroundShells}
            width={outerWidth()}
            shortcuts={props.controller.shortcuts ? props.controller.shortcutColumns : undefined}
            message={props.controller.notice || props.controller.completionError}
            remaining={contextLeft(props.controller.context)}
            context={
              props.controller.status.selection
                ? {
                    usedTokens: props.controller.context.estimateTokens,
                    modelLimitTokens: props.controller.status.activeModel?.contextLimit ?? null,
                  }
                : undefined
            }
            transcriptHint={props.transcriptHint}
          />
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
