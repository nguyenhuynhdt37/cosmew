import type {SessionRecord} from '@cosmew/contracts';
import type {ScrollBoxRenderable} from '@opentui/core';
import {createEffect, createMemo, createResource, createSignal, on, onCleanup} from 'solid-js';
import {childConversation} from '../conversation-logic';
import {activityIds as itemActivityIds} from '../../transcript/presentation';
import {useClient, useClientEvents, useClientState} from '../../../contexts/client';
import {useInputEnabled} from '../../../contexts/input-scope';
import {useBindingLabel} from '../../../contexts/keymap';
import {useOverlay} from '../../../contexts/overlay';
import {useTerminalSize} from '../../../contexts/terminal-size';
import {useTranslateText, useUiLanguage} from '../../../contexts/ui-language';
import {callClient, isRemoteClient} from '../../../platform/client-call';
import {safeText} from '../../../ui/primitives/text-line';
import {useDialogRows} from '../../../ui/dialog/dialog-layout';
import {rowWithin} from '../../../ui/primitives/windowed-rows';
import type {ActivityAnchor} from '../../transcript/activity';
import {useAgentCompose} from './compose-cache';
import {buildConversationFooterItems, buildConversationToolbarPills, formatSubagentSendError} from './helpers';
import {useConversationKeybindings} from './keybindings';
import type {AgentConversationProps} from './types';

export function useAgentConversation(props: AgentConversationProps) {
  const client = useClient();
  const tr = useTranslateText();
  const {language} = useUiLanguage();
  const state = useClientState();
  const overlay = useOverlay();
  const terminal = useTerminalSize();
  const dialogRows = useDialogRows();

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
      compose.update({delivery: formatSubagentSendError(error, controller.signal.aborted, tr)});
    } finally {
      compose.update({pending: null});
    }
  };

  onCleanup(() => {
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
    const owned = currentOwned();
    const record = isRemoteClient(client)
      ? (remoteRecord() ?? cachedRemote())
      : owned
        ? client.getSession(owned.id)
        : undefined;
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

  const toolbarPills = createMemo(() =>
    buildConversationToolbarPills({
      width: props.width,
      hasSwitch: Boolean(props.onSwitch),
      isRunning: props.task.status === 'running',
      canMessage: canMessage(),
      detailed: detailed(),
      following: following(),
      tr,
      onBack: props.onBack,
      onSwitch: props.onSwitch,
      onStop: props.onStop,
      onOpenCompose: openCompose,
      onToggleDetailed: () => setDetailed(value => !value),
      onToBottom: toBottom,
    }),
  );

  const footerItems = createMemo(() =>
    buildConversationFooterItems({
      backKey: backKey(),
      composeKey: composeKey(),
      nextToolKey: nextToolKey(),
      toggleKey: toggleKey(),
      expandKey: expandKey(),
      stopKey: stopKey(),
      detailed: detailed(),
      isRunning: props.task.status === 'running',
      tr,
      onBack: props.onBack,
      onOpenCompose: openCompose,
      onFocusNextTool: () => focusActivity(1),
      onToggleFocused: () => {
        const current = focused();
        if (current && activityIds().includes(current)) toggleActivity(current);
      },
      onToggleDetailed: () => setDetailed(value => !value),
      onStop: props.onStop,
    }),
  );

  useConversationKeybindings({
    composing,
    sending,
    pending,
    focused,
    activityIds,
    setComposing,
    setDraft,
    sendMessage,
    onBack: props.onBack,
    onStop: props.onStop,
    onSwitch: props.onSwitch,
    openCompose,
    toggleDetailed: () => setDetailed(value => !value),
    scrollBy,
    pageUp,
    pageDown,
    toTop,
    toBottom,
    focusActivity,
    toggleActivity,
  });

  return {
    props,
    client,
    tr,
    language,
    height,
    showToolbar,
    headerRows,
    viewRows,
    detailed,
    expanded,
    focused,
    scrollTop,
    following,
    scroll,
    activityAnchors,
    configureScroll,
    draft,
    composing,
    delivery,
    sending,
    now,
    isRunning,
    data,
    toggleActivity,
    toBottom,
    toggleKey,
    nextAgentKey,
    previousAgentKey,
    followKey,
    composeSendKey,
    composeCancelKey,
    toolbarEnabled,
    toolbarPills,
    footerItems,
  };
}

export type AgentConversationState = ReturnType<typeof useAgentConversation>;
