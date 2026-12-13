/** @jsxImportSource @opentui/solid */
import {usePaste} from '@opentui/solid';
import {callClient, isRemoteClient} from '../../hooks/client-call';
import {TranscriptItem} from '../transcript';
import {ActivityNavigation, type ActivityAnchor} from '../transcript/activity';
import {activityIds as itemActivityIds} from '../../../core/features/transcript/presentation';
import {ScrollCoordinates, rowWithin} from '../../ui/windowed-rows';
import type {MouseEvent, ScrollBoxRenderable} from '@opentui/core';
import {createEffect, createMemo, createResource, createSignal, For, on, onCleanup, Show} from 'solid-js';
import {readClipboardText} from '../../../clipboard';
import type {SessionRecord, SubagentSummaryView} from '@cosmew/contracts';
import type {CosmewClient} from '../../contexts/client';
import {useClient, useClientEvents, useClientState} from '../../contexts/client';
import {useInputEnabled} from '../../contexts/input-scope';
import {createKeybindings, useBindingLabel} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTheme} from '../../contexts/theme';
import {useTranslateText, useUiLanguage} from '../../contexts/ui-language';
import {
  backspaceUnicode,
  Box,
  ClickableFooterBar,
  graphemes,
  PillBar,
  Rule,
  stringCells,
  Text,
  TextLine,
  safeText,
  useDialogRows,
  useUiTheme,
  type ActionPill,
  type FooterActionItem,
} from '../../ui';
import {formatElapsed} from '../../../core/features/agents/logic';
import {taskStatusLabel, type VisibleTask} from '../../../core/features/background-tasks/tasks';
import {
  childConversation,
  type AgentComposeState,
  type AgentPresentation,
} from '../../../core/features/background-tasks/conversation-logic';

export {childConversation, type AgentPresentation};

const composePasteDecoder = new TextDecoder();

function isPrimaryClick(event: MouseEvent): boolean {
  return event.button === 0 && !event.modifiers?.shift && !event.modifiers?.alt && !event.modifiers?.ctrl;
}

/** Keep the compose cursor `▏`, recent draft tail, and trailing key hints visible inside narrow bars. */
export function formatAgentComposeLine(
  draft: string,
  width: number,
  sendKey: string,
  cancelKey: string,
  sending = false,
  language: 'en' | 'vi' = 'en',
): string {
  const suffix = ` · ${sendKey} ${language === 'vi' ? 'gửi' : 'send'} · ${cancelKey} ${language === 'vi' ? 'hủy' : 'cancel'}`;
  if (sending) return `${language === 'vi' ? 'Đang gửi…' : 'Sending…'}${suffix}`;
  const prefix = language === 'vi' ? 'Tin nhắn: ' : 'Message: ';
  const cursor = '▏';
  const cleanDraft = safeText(draft);
  const budget = width - stringCells(prefix) - stringCells(cursor) - stringCells(suffix);
  if (budget <= 0 || stringCells(cleanDraft) <= budget) {
    return `${prefix}${cleanDraft}${cursor}${suffix}`;
  }
  if (budget === 1) return `${prefix}…${cursor}${suffix}`;
  const clusters = Array.from(graphemes.segment(cleanDraft), part => part.segment);
  let tail = '';
  let used = 1;
  for (let i = clusters.length - 1; i >= 0; i--) {
    const seg = clusters[i]!;
    const cells = stringCells(seg);
    if (used + cells > budget) break;
    tail = seg + tail;
    used += cells;
  }
  return `${prefix}…${tail}${cursor}${suffix}`;
}

// Permission dialogs replace the task overlay. Keep only bounded, in-memory, owner-scoped drafts/results.
const composeCaches = new WeakMap<
  CosmewClient,
  Map<
    string,
    {
      value: AgentComposeState;
      listeners: Set<() => void>;
    }
  >
>();

function pruneComposeCache(
  client: CosmewClient,
  ownedCache: Map<string, {value: AgentComposeState; listeners: Set<() => void>}>,
) {
  const parent = client.activeSession()?.id ?? '';
  for (const [id, item] of ownedCache) {
    if (!client.toolsEnabled() || JSON.parse(id)[0] !== parent) {
      item.value.pending?.abort();
      item.value = {draft: '', composing: false, delivery: '', pending: null};
      ownedCache.delete(id);
      for (const listener of item.listeners) listener();
    }
  }
}

function useAgentCompose(client: CosmewClient, agentId: string) {
  let cache = composeCaches.get(client);
  if (!cache) {
    composeCaches.set(client, (cache = new Map()));
  }
  const ownedCache = cache;
  pruneComposeCache(client, ownedCache);
  const off = client.onReactiveEvent(() => pruneComposeCache(client, ownedCache));
  onCleanup(off);
  const key = JSON.stringify([client.activeSession()?.id ?? '', agentId]);
  let entry = cache.get(key);
  if (!entry) {
    entry = {value: {draft: '', composing: false, delivery: '', pending: null}, listeners: new Set()};
    cache.set(key, entry);
    if (cache.size > 32) {
      const stale =
        [...cache].find(([id, item]) => id !== key && !item.value.pending) ?? [...cache].find(([id]) => id !== key);
      if (stale) {
        stale[1].value.pending?.abort();
        stale[1].value = {draft: '', composing: false, delivery: '', pending: null};
        cache.delete(stale[0]);
      }
    }
  }
  const current = entry;
  const [value, setValue] = createSignal<AgentComposeState>(current.value);
  const listener = () => setValue(current.value);
  current.listeners.add(listener);
  onCleanup(() => current.listeners.delete(listener));

  const update = (patch: Partial<AgentComposeState>) => {
    current.value = {...current.value, ...patch};
    for (const l of current.listeners) l();
  };
  return {value, update};
}

/** Full-height child conversation, rendered with consistent transcript styling and keymap. */
export function AgentConversation(props: {
  task: VisibleTask;
  fallbackChild?: SubagentSummaryView;
  width: number;
  onBack(): void;
  onStop(): void;
  message?: string;
  backLabel?: string;
  onSwitch?(delta: number): void;
  agentPosition?: string;
  presentation?: AgentPresentation;
  onPresentation?(value: AgentPresentation): void;
}) {
  const client = useClient();
  const tr = useTranslateText();
  const {language} = useUiLanguage();
  const state = useClientState();
  const overlay = useOverlay();
  const terminal = useTerminalSize();
  const dialogRows = useDialogRows();
  const ui = useUiTheme();
  const theme = useTheme();

  const overlayId = createMemo(() => overlay.active?.id);
  createEffect(
    on(overlayId, id => {
      if (!id) return;
      overlay.setFullScreen(id, true);
      overlay.setTrapEscape(id, true);
      onCleanup(() => {
        overlay.setFullScreen(id, false);
        overlay.setTrapEscape(id, false);
      });
    }),
  );

  const height = () => Math.max(6, dialogRows() ?? (terminal().rows || 24) - 1);
  const showToolbar = () => height() >= 10;
  const headerRows = () => (showToolbar() ? 4 : 3);
  const viewRows = () => Math.max(1, height() - headerRows() - 3);

  const [detailed, setDetailed] = createSignal(props.presentation?.detailed ?? false);
  const [expanded, setExpanded] = createSignal<Set<string>>(props.presentation?.expanded ?? new Set<string>());
  const [focused, setFocused] = createSignal<string | undefined>(props.presentation?.focused);
  const [scrollTop, setScrollTop] = createSignal(props.presentation?.top ?? 0);
  const [following, setFollowing] = createSignal(props.presentation?.following ?? true);
  const [scroll, setScroll] = createSignal<ScrollBoxRenderable>();
  const activityAnchors = new Map<string, ActivityAnchor>();
  const syncScroll = () => {
    const node = scroll();
    if (!node || node.isDestroyed) return;
    setScrollTop(node.scrollTop);
    setFollowing(node.scrollTop >= Math.max(0, node.scrollHeight - node.viewport.height));
  };
  const configureScroll = (node: ScrollBoxRenderable) => {
    setScroll(node);
    node.verticalScrollBar.onChange = syncScroll;
    node.content.onSizeChange = syncScroll;
    node.viewport.onSizeChange = syncScroll;
    node.scrollTo(props.presentation?.following === false ? props.presentation.top : Infinity);
    node.afterLayout(syncScroll);
  };

  const compose = useAgentCompose(client, props.task.id);
  compose.update({composing: false});

  const draft = () => compose.value().draft;
  const composing = () => compose.value().composing;
  const delivery = () => compose.value().delivery;
  const pending = () => compose.value().pending;
  const sending = () => !!pending();

  const setDraft = (next: string | ((value: string) => string)) =>
    compose.update({draft: typeof next === 'function' ? next(draft()) : next});
  const setComposing = (value: boolean) => compose.update({composing: value});
  const setDelivery = (value: string) => compose.update({delivery: value});

  const sendMessage = async () => {
    if (sending() || !draft().trim()) return;
    const controller = new AbortController();
    compose.update({pending: controller, delivery: 'Sending…'});
    try {
      const result = await client.sendSubagentMessage(props.task.id, draft(), controller.signal);
      if (result.status === 'ok') compose.update({draft: '', composing: false, delivery: safeText(result.content)});
      else compose.update({delivery: `${result.code ?? result.status}: ${safeText(result.content)}`});
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : 'SEND_FAILED';
      const safeCode = /^[A-Z_]{1,64}$/.test(code) ? code : 'SEND_FAILED';
      compose.update({
        delivery: controller.signal.aborted
          ? tr('Send cancelled; draft retained.', 'Đã hủy gửi và giữ bản nháp.')
          : `${safeCode}; draft retained.`,
      });
    } finally {
      compose.update({pending: null});
    }
  };

  let mounted = true;
  let readingComposeClipboard = false;
  const appendComposeText = (raw: string) => {
    if (sending()) return;
    const clean = safeText(raw).replace(/\r\n?/g, ' ').replace(/\n/g, ' ');
    if (!clean) return;
    setDraft(value => (value + clean).slice(0, 100_000));
  };
  const composeEnabled = useInputEnabled(() => composing() && !sending());
  usePaste(event => {
    if (!composeEnabled() || event.defaultPrevented || event.propagationStopped) return;
    event.preventDefault();
    event.stopPropagation();
    appendComposeText(composePasteDecoder.decode(event.bytes));
  });

  onCleanup(() => {
    mounted = false;
    props.onPresentation?.({
      detailed: detailed(),
      expanded: expanded(),
      focused: focused(),
      top: scrollTop(),
      following: following(),
    });
  });

  const [remoteTick, setRemoteTick] = createSignal(0);
  const bumpRemote = () => {
    if (isRemoteClient(client)) setRemoteTick(n => n + 1);
  };
  useClientEvents({
    subagent: bumpRemote,
    interaction: bumpRemote,
    reactive: event => {
      if (['tool', 'streaming', 'done', 'error', 'interrupted'].includes(event.kind)) bumpRemote();
    },
  });
  onCleanup(client.onBackgroundTaskEvent(bumpRemote));

  const [now, setNow] = createSignal(Date.now());
  const currentOwned = createMemo(() => {
    state.revision();
    return client.subagents().find(child => child.id === props.task.id) ?? props.fallbackChild;
  });
  const isRunning = () => (currentOwned()?.status ?? props.task.status) === 'running';
  createEffect(() => {
    if (!isRunning()) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    (timer as {unref?: () => void}).unref?.();
    onCleanup(() => clearInterval(timer));
  });

  const [cachedRemote, setCachedRemote] = createSignal<SessionRecord | undefined>(undefined);
  createEffect(
    on(
      () => props.task.id,
      () => setCachedRemote(undefined),
    ),
  );
  const [remoteRecord] = createResource(
    () => {
      const owned = currentOwned();
      if (!isRemoteClient(client) || !owned) return false as const;
      return `${owned.id}:${owned.status}:${owned.toolCount}:${owned.steps.length}:${owned.summary.length}:${state.revision()}:${remoteTick()}`;
    },
    async key => {
      const id = key.split(':')[0] || props.task.id;
      const loaded = await callClient(client, 'getSession', id).catch(() => undefined);
      if (loaded) setCachedRemote(loaded);
      return loaded;
    },
  );
  const data = createMemo(() => {
    const child = currentOwned();
    const record = isRemoteClient(client)
      ? (remoteRecord() ?? cachedRemote())
      : child
        ? client.getSession(child.id)
        : undefined;
    const owned = child;
    return {
      owned,
      conversation: owned
        ? childConversation({getSession: () => record}, owned)
        : {items: [{id: 'task-output', role: 'assistant' as const, content: props.task.outputTail}], snapshot: true},
    };
  });

  const activityIds = createMemo(() => data().conversation.items.flatMap(itemActivityIds));

  const toggleActivity = (id: string) => {
    setFocused(id);
    setExpanded(current => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else {
        next.add(id);
        if (next.size > 512) next.delete(next.values().next().value!);
      }
      return next;
    });
  };

  const focusActivity = (delta: number) => {
    const entries = activityIds();
    if (!entries.length) return false;
    const index = entries.indexOf(focused() ?? '');
    const target = entries[index < 0 ? (delta > 0 ? 0 : entries.length - 1) : index + delta];
    if (!target) return;
    setFocused(target);
    const node = activityAnchors.get(target)?.node;
    const viewport = scroll();
    if (node && viewport) {
      const row = rowWithin(node, viewport.content);
      if (row < viewport.scrollTop) viewport.scrollTo(row);
      else if (row >= viewport.scrollTop + viewport.viewport.height)
        viewport.scrollTo(Math.max(0, row - viewport.viewport.height + 1));
    }
    syncScroll();
  };

  const scrollBy = (delta: number) => {
    scroll()?.scrollBy(-delta);
    syncScroll();
  };
  const pageUp = () => scrollBy(Math.max(1, Math.floor(viewRows() / 2)));
  const pageDown = () => scrollBy(-Math.max(1, Math.floor(viewRows() / 2)));
  const toTop = () => {
    scroll()?.scrollTo(0);
    syncScroll();
  };
  const toBottom = () => {
    scroll()?.scrollTo(Infinity);
    syncScroll();
  };

  const backKey = useBindingLabel('Select', 'select:cancel');
  const expandKey = useBindingLabel('Global', 'app:toggleTranscript');
  const toggleKey = useBindingLabel('Transcript', 'transcript:toggleItem');
  const nextToolKey = useBindingLabel('Transcript', 'transcript:focusNext');
  const nextAgentKey = useBindingLabel('Footer', 'footer:next');
  const previousAgentKey = useBindingLabel('Footer', 'footer:previous');
  const followKey = useBindingLabel('Select', 'select:last');
  const composeSendKey = useBindingLabel('AgentCompose', 'agentCompose:submit');
  const composeCancelKey = useBindingLabel('AgentCompose', 'agentCompose:cancel');
  const composeKey = useBindingLabel('Footer', 'footer:messageAgent');
  const stopKey = useBindingLabel('Footer', 'footer:close');
  const toolbarEnabled = useInputEnabled(() => !composing());

  const canMessage = () => Boolean(client.toolsEnabled() && data().owned && data().owned!.status !== 'closed');
  const openCompose = () => {
    if (!client.toolsEnabled()) {
      setDelivery(
        tr(
          'Cannot message agent: tools are disabled for the current model.',
          'Không thể nhắn tác nhân vì công cụ đang tắt cho mô hình hiện tại.',
        ),
      );
      return;
    }
    const owned = data().owned;
    if (owned && owned.status !== 'closed') {
      setDelivery('');
      setComposing(true);
    }
  };

  const toolbarPills = createMemo<ActionPill[]>(() => {
    const compact = props.width < 64;
    const items: ActionPill[] = [
      {
        id: 'back',
        label: tr('← Back', '← Quay lại'),
        onTrigger: props.onBack,
      },
    ];
    if (props.onSwitch) {
      items.push(
        {
          id: 'prev',
          label: '◀',
          tone: 'accent',
          onTrigger: () => props.onSwitch?.(-1),
        },
        {
          id: 'next',
          label: '▶',
          tone: 'accent',
          onTrigger: () => props.onSwitch?.(1),
        },
      );
    }
    if (props.task.status === 'running') {
      items.push({
        id: 'stop',
        label: tr('■ Stop', '■ Dừng'),
        tone: 'error',
        onTrigger: props.onStop,
      });
    }
    if (canMessage()) {
      items.push({
        id: 'message',
        label: compact ? tr('✎ Msg', '✎ Nhắn') : tr('✎ Message', '✎ Nhắn tin'),
        onTrigger: openCompose,
      });
    }
    items.push({
      id: 'detailed',
      label: compact ? tr('☷ Det', '☷ Chi tiết') : tr('☷ Detailed', '☷ Xem chi tiết'),
      active: detailed(),
      onTrigger: () => setDetailed(value => !value),
    });
    if (!following()) {
      items.push({
        id: 'follow',
        label: compact ? tr('⇣ End', '⇣ Cuối') : tr('⇣ Follow', '⇣ Theo dõi'),
        tone: 'accent',
        onTrigger: toBottom,
      });
    }
    return items;
  });

  const footerItems = createMemo<FooterActionItem[]>(() => {
    const items: FooterActionItem[] = [
      {id: 'back', keys: backKey(), label: tr('back', 'quay lại'), onTrigger: props.onBack},
      {id: 'message', keys: composeKey(), label: tr('message', 'nhắn tin'), onTrigger: openCompose},
      {
        id: 'tool',
        keys: nextToolKey(),
        label: tr('tool', 'công cụ'),
        onTrigger: () => {
          focusActivity(1);
        },
      },
      {
        id: 'toggle',
        keys: toggleKey(),
        label: tr('toggle', 'bật/tắt'),
        onTrigger: () => {
          const current = focused();
          if (current && activityIds().includes(current)) toggleActivity(current);
        },
      },
      {
        id: 'expand',
        keys: expandKey(),
        label: detailed() ? tr('collapse', 'thu gọn') : tr('expand tools', 'mở rộng công cụ'),
        onTrigger: () => {
          setDetailed(value => !value);
        },
      },
    ];
    if (props.task.status === 'running') {
      items.push({id: 'stop', keys: stopKey(), label: tr('stop', 'dừng'), onTrigger: props.onStop});
    }
    return items;
  });

  createKeybindings(
    () =>
      composing()
        ? {
            AgentCompose: {
              'agentCompose:cancel': () => {
                pending()?.abort();
                setComposing(false);
              },
              'agentCompose:submit': () => {
                void sendMessage();
              },
              'agentCompose:delete': () => {
                if (!sending()) setDraft(value => backspaceUnicode(value));
              },
              'agentCompose:navigation': () => {},
            },
          }
        : {
            Select: {
              'select:cancel': () => {
                props.onBack();
              },
              'select:previous': () => scrollBy(1),
              'select:next': () => scrollBy(-1),
              'select:pageUp': pageUp,
              'select:pageDown': pageDown,
              'select:first': toTop,
              'select:last': toBottom,
            },
            Scroll: {
              'scroll:lineUp': () => scrollBy(1),
              'scroll:lineDown': () => scrollBy(-1),
              'scroll:pageUp': pageUp,
              'scroll:pageDown': pageDown,
              'scroll:top': toTop,
              'scroll:bottom': toBottom,
            },
            Transcript: {
              'transcript:focusPrevious': () => focusActivity(-1),
              'transcript:focusNext': () => focusActivity(1),
              'transcript:toggleItem': () => {
                const current = focused();
                if (!current || !activityIds().includes(current)) return false;
                toggleActivity(current);
              },
            },
            Global: {
              'app:toggleTranscript': () => {
                setDetailed(value => !value);
              },
            },
            Footer: {
              'footer:messageAgent': () => {
                openCompose();
              },
              'footer:close': () => {
                props.onStop();
              },
              'footer:stop': () => {
                props.onStop();
              },
              'footer:next': () => {
                props.onSwitch?.(1);
              },
              'footer:previous': () => {
                props.onSwitch?.(-1);
              },
            },
          },
    {
      rawFirst: true,
      onKey: (input, key) => {
        if (composing()) {
          if (key.eventType === 'release') return true;
          if (key.escape) {
            pending()?.abort();
            setComposing(false);
          } else if (key.return) void sendMessage();
          else if (!sending() && (key.ctrl || key.super || key.meta) && input.toLowerCase() === 'v') {
            if (readingComposeClipboard) return true;
            readingComposeClipboard = true;
            void readClipboardText()
              .then(clipboard => {
                if (mounted && composeEnabled() && clipboard) appendComposeText(clipboard);
              })
              .catch(() => undefined)
              .finally(() => {
                readingComposeClipboard = false;
              });
          } else if (!sending() && (key.backspace || key.delete)) setDraft(value => backspaceUnicode(value));
          else if (
            !sending() &&
            !key.ctrl &&
            !key.meta &&
            !key.super &&
            !key.upArrow &&
            !key.downArrow &&
            !key.leftArrow &&
            !key.rightArrow &&
            !key.tab &&
            input
          )
            appendComposeText(input);
          return true;
        }
        return false;
      },
    },
  );

  return (
    <Box
      width={props.width}
      height={height()}
      backgroundColor={theme.color('background')}
      flexDirection="column"
      minWidth={0}
      overflow="hidden"
    >
      <Box height={headerRows()} flexShrink={0} flexDirection="column">
        <Box flexDirection="row" width={props.width} height={1} overflow="hidden" minWidth={0}>
          <Box
            flexShrink={0}
            onMouseDown={event => {
              if (!isPrimaryClick(event)) return;
              event.stopPropagation();
              if (toolbarEnabled()) props.onBack();
            }}
          >
            <Text bold color={ui.color('accent')} wrap="truncate-end">
              {`← ${safeText(props.backLabel ?? tr('Main chat', 'Cuộc trò chuyện chính'))}`}
            </Text>
          </Box>
          <Text bold flexShrink={1} minWidth={0} wrap="truncate-end">
            {` / ${tr('Agent', 'Tác nhân')} · ${safeText(data().owned?.agentType ?? props.task.kind)} · `}
            <Text
              color={theme.color(
                props.task.interrupted || props.task.status === 'stopped'
                  ? 'foregroundMuted'
                  : props.task.status === 'done'
                    ? 'success'
                    : props.task.status === 'failed'
                      ? 'error'
                      : 'warning',
              )}
            >
              {taskStatusLabel(props.task)}
            </Text>
            {(() => {
              const owned = data().owned;
              const elapsed = owned
                ? formatElapsed(owned.createdAt, owned.finishedAt, now())
                : props.task.startedAt && props.task.status === 'running'
                  ? formatElapsed(props.task.startedAt, null, now())
                  : '';
              return elapsed ? ` · ${elapsed}` : '';
            })()}
          </Text>
        </Box>
        <TextLine width={props.width} wrap="truncate-end" color={ui.color('dim')}>
          {props.task.description}
        </TextLine>
        <Show when={showToolbar()}>
          <Box height={1} width={props.width} overflow="hidden" minWidth={0}>
            <PillBar compact={props.width < 64} wrap={false} isActive={!composing()} items={toolbarPills()} />
          </Box>
        </Show>
        <Rule width={props.width} />
      </Box>
      <scrollbox
        ref={configureScroll}
        height={viewRows()}
        flexShrink={0}
        minHeight={1}
        scrollX={false}
        scrollY
        stickyScroll
        stickyStart="bottom"
        verticalScrollbarOptions={{visible: false}}
      >
        <ScrollCoordinates.Provider value={{topRow: scrollTop, viewRows, content: () => scroll()?.content}}>
          <ActivityNavigation.Provider
            value={{anchors: activityAnchors, toggle: (_itemId, id) => toggleActivity(id), expandHint: toggleKey()}}
          >
            <Show
              when={data().conversation.items.length > 0}
              fallback={
                <Text dimColor>
                  {!client.toolsEnabled()
                    ? tr(
                        'Tools are disabled for the current model; no recorded transcript available.',
                        'Mô hình hiện tại đã tắt công cụ. Không có bản ghi cuộc trò chuyện.',
                      )
                    : isRunning()
                      ? tr('Waiting for agent activity…', 'Đang chờ tác nhân hoạt động…')
                      : tr(
                          'No transcript entries recorded for this agent.',
                          'Chưa có bản ghi cuộc trò chuyện của tác nhân này.',
                        )}
                </Text>
              }
            >
              <For each={data().conversation.items}>
                {item => (
                  <Box flexDirection="column" flexShrink={0} marginBottom={1}>
                    <TranscriptItem
                      item={item}
                      width={props.width}
                      detailed={detailed()}
                      focusedId={focused()}
                      expandedIds={expanded()}
                    />
                  </Box>
                )}
              </For>
            </Show>
          </ActivityNavigation.Provider>
        </ScrollCoordinates.Provider>
      </scrollbox>
      <Box height={3} flexShrink={0} flexDirection="column">
        <Rule width={props.width} />
        <Box
          width={props.width}
          height={1}
          overflow="hidden"
          minWidth={0}
          onMouseDown={event => {
            if (!isPrimaryClick(event)) return;
            if (!following() && !delivery() && !props.message && toolbarEnabled()) {
              event.stopPropagation();
              toBottom();
            }
          }}
        >
          <TextLine width={props.width} wrap="truncate-end" color={ui.color('dim')}>
            {delivery() ||
              props.message ||
              `${data().owned?.toolCount ?? 0} ${tr((data().owned?.toolCount ?? 0) === 1 ? 'tool' : 'tools', 'công cụ')} · ${following() ? tr('following', 'đang theo dõi') : `${followKey()} ${tr('follow', 'theo dõi')}`}${data().conversation.snapshot ? tr(' · activity snapshot', ' · ảnh chụp hoạt động') : ''}${props.agentPosition ? ` · agent ${props.agentPosition} (${previousAgentKey()}/${nextAgentKey()})` : ''}`}
          </TextLine>
        </Box>
        <Show
          when={composing()}
          fallback={
            <Box width={props.width} height={1} overflow="hidden" minWidth={0}>
              <ClickableFooterBar isActive={!composing()} items={footerItems()} />
            </Box>
          }
        >
          <TextLine width={props.width} wrap="truncate-end">
            {formatAgentComposeLine(draft(), props.width, composeSendKey(), composeCancelKey(), sending(), language())}
          </TextLine>
        </Show>
      </Box>
    </Box>
  );
}
