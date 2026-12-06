/** @jsxImportSource @opentui/solid */
import {sessionDisplayCost, type SessionUsageDisplay} from '../../../core/features/usage/logic';
import {createMemo, For, mergeProps, Show} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {nextGrapheme, textWidth} from '../../../input/text';
import {useBindingLabel} from '../../contexts/keymap';
import {useTheme} from '../../contexts/theme';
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
import {editorName, visualRows} from '../../../core/features/composer/logic';
import {ComposerFooter, SandboxBanner, SessionModeBanner, contextLeft} from './status';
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
export {ComposerFooter, SandboxBanner, SessionModeBanner, contextLeft} from './status';

/** Keep a compact preview of queued messages so it cannot displace the active prompt. */
export function QueuedMessages(props: {messages: readonly string[]; width: number}) {
  const ui = useUiTheme();
  const terminal = useTerminalSize();
  const send = useBindingLabel('Chat', 'chat:sendNow');
  const sendKey = () => send().split('/').at(-1) ?? '';
  const limit = () => Math.max(1, Math.min(5, Math.floor((terminal().rows - 8) / 4)));
  const title = () => `Queued · ${props.messages.length}`;
  return (
    <Show when={props.messages.length > 0}>
      <Box flexDirection="column" width={props.width} paddingLeft={2} minWidth={0}>
        <SectionHeader
          title={title()}
          extra={
            <Show when={sendKey() !== 'unbound' && textWidth(`${title()}  ${sendKey()} send now`) <= props.width - 2}>
              <KeyHint keys={sendKey()} label="send now" />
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
    const compact = props.width < 56;
    const suggestions = [[prevKey, nextKey].filter(key => key !== 'unbound').join('/'), compact ? '' : 'select'];
    const enterAction =
      controller.selected < 0
        ? compact
          ? 'send'
          : 'send as typed'
        : controller.completionRunsCommand
          ? 'run'
          : 'insert';
    const hints = controller.items.length
      ? [
          [send(), enterAction],
          [complete(), compact ? 'fill' : 'complete'],
          suggestions,
          [dismiss(), compact ? '' : 'dismiss'],
        ]
      : controller.startupSuggestion
        ? [
            [[complete(), '→'].filter(key => key !== 'unbound').join('/'), 'accept suggestion'],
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
  /** Activity row directly above the composer. */
  activity?: JSX.Element;
  /** Warning line between the lower rule and the footer. */
  warning?: string;
  transcriptHint?: string;
  verificationChip?: string;
  goalChip?: {label: string; active: boolean};
  toastInTranscript?: boolean;
}

/** Controlled view lets the shell share interrupt ownership without refs. */
export function ComposerView(props: ComposerViewProps) {
  const terminal = useTerminalSize();
  const manageKey = useBindingLabel('Chat', 'history:next');
  const interruptKey = useBindingLabel('Chat', 'chat:cancel');
  const editorKey = useBindingLabel('Chat', 'chat:externalEditor');
  const theme = useTheme();
  const ui = useUiTheme();

  const isActive = () => props.isActive !== false;
  const maxRows = () => Math.max(1, props.maxRows ?? 6);
  const showHints = () => props.showHints !== false;
  const fullscreen = () => !!props.fullscreen;
  const compactExit = () => !!props.controller.exitKey && terminal().rows <= 10;
  const outerWidth = () => Math.max(1, props.width ?? terminal().columns ?? 80);
  const innerWidth = () => Math.max(1, outerWidth() - 2);
  const taskRows = () => ((terminal().rows ?? 24) < 24 ? 1 : 3);
  const taskStart = () =>
    Math.max(0, props.controller.tasks.findIndex(task => task.id === props.controller.selectedTask) - taskRows() + 1);
  const hint = () => {
    if (props.controller.draft.value === '!') return props.placeholder ?? 'Type a shell command';
    if (props.controller.busy) return props.controller.queued.length ? '↑ edit queued messages' : 'Type to queue';
    const suggestion = props.controller.startupSuggestion;
    return props.placeholder ?? (suggestion ? `Suggestion · ${suggestion}` : 'Type a message');
  };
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
    `Multiline · line ${displayValue().slice(0, displayCursor()).split('\n').length}/${multiline()}`;
  const slot = () =>
    props.controller.slotNotice || (props.controller.pasteDeletedHint ? 'ctrl+y to paste deleted text' : '');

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
              const found = createMemo(
                () =>
                  props.controller.searchFound ??
                  search().entries.filter(e =>
                    e.content.toLocaleLowerCase().includes(search().query.toLocaleLowerCase()),
                  ),
              );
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
            <Autocomplete items={props.controller.items} selected={props.controller.selected} width={outerWidth()} />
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
                      <KeyHint keys={editorKey().split('/')[0]!} label={`edit in ${editorName()}`} />
                    </Show>
                  </Text>
                }
              >
                <Show
                  when={props.controller.pasteDeletedHint && !props.controller.slotNotice}
                  fallback={
                    <Text wrap="truncate-end" color={ui.color('dim')}>
                      {slot()}
                    </Text>
                  }
                >
                  <KeyHint keys="ctrl+y" label="to paste deleted text" />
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
                    <Text inverse={isActive()}>{placeholder().first}</Text>
                    {truncateText(placeholder().rest, Math.max(1, outerWidth() - 2 - textWidth(placeholder().first)))}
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
          <Show when={!compactExit() && fullscreen() && props.warning}>
            <Box paddingLeft={2} width={outerWidth()}>
              <TextLine width={Math.max(1, outerWidth() - 2)} color={theme.color('warning')}>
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
                when={props.controller.vimMode && props.controller.vimMode !== 'NORMAL'}
                fallback={
                  <Show when={!compactExit() && fullscreen() && !props.controller.shortcuts}>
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
            enabled={!compactExit() && props.controller.status.sandbox.enabled}
            count={props.controller.status.sandboxBlockedOperations}
          />
          <SessionModeBanner mode={compactExit() ? 'chat' : props.controller.status.mode} width={outerWidth()} />
          <Show when={!compactExit() && !props.controller.shortcuts && props.controller.tasks.length > 0}>
            <Box flexDirection="column" width={outerWidth()} paddingLeft={2} minWidth={0}>
              <Text wrap="truncate-end" color={ui.color('dim')}>
                {`Tasks · ${manageKey()} to manage`}
              </Text>
              <For each={props.controller.tasks.slice(taskStart(), taskStart() + taskRows())}>
                {(task, index) => (
                  <Text
                    wrap="truncate-end"
                    inverse={task.id === props.controller.selectedTask}
                    color={theme.color('foreground')}
                  >
                    {`${task.id === props.controller.selectedTask ? '❯' : '·'} ${
                      task.kind === 'shell'
                        ? `Shell task ${taskStart() + index() + 1}`
                        : truncateText(safeText(task.description).replace(/\s+/g, ' '), 54)
                    }`}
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
            interruptKey={interruptKey()}
            model={props.controller.status.selection?.modelId}
            effort={effort()}
            fastMode={props.controller.status.fastMode}
            costUSD={props.usage ? props.usage.costUSD : sessionDisplayCost(props.controller.status.usage)}
            showHelp={isActive() && !props.controller.draft.value && !props.controller.vimMode}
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
            context={(props.usage ? props.usage.context : props.controller.status.usage?.responseContext) ?? undefined}
            transcriptHint={props.transcriptHint}
            verificationChip={props.verificationChip}
            goalChip={props.goalChip}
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
