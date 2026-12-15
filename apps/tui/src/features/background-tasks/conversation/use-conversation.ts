import {createEffect, createMemo, on, onCleanup} from 'solid-js';
import {useClient, useClientState} from '../../../contexts/client';
import {useInputEnabled} from '../../../contexts/input-scope';
import {useBindingLabel} from '../../../contexts/keymap';
import {useOverlay} from '../../../contexts/overlay';
import {useTerminalSize} from '../../../contexts/terminal-size';
import {useTranslateText, useUiLanguage} from '../../../contexts/ui-language';
import {useDialogRows} from '../../../ui/dialog/dialog-layout';
import {useConversationCompose} from './compose-cache';
import {buildConversationFooterItems, buildConversationToolbarPills} from './helpers';
import {useConversationKeybindings} from './keybindings';
import type {AgentConversationProps} from './types';
import {useConversationData} from './use-conversation-data';
import {useConversationScroll} from './use-conversation-scroll';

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

  const {now, isRunning, data, activityIds} = useConversationData(props, client, state);
  const nav = useConversationScroll(props, viewRows, activityIds);
  const compose = useConversationCompose({client, taskId: () => props.task.id, owned: () => data().owned, tr});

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
  const toolbarEnabled = useInputEnabled(() => !compose.composing());

  const toggleDetailed = () => nav.setDetailed(value => !value);

  const toolbarPills = createMemo(() =>
    buildConversationToolbarPills({
      width: props.width,
      hasSwitch: Boolean(props.onSwitch),
      isRunning: props.task.status === 'running',
      canMessage: compose.canMessage(),
      detailed: nav.detailed(),
      following: nav.following(),
      tr,
      onBack: props.onBack,
      onSwitch: props.onSwitch,
      onStop: props.onStop,
      onOpenCompose: compose.openCompose,
      onToggleDetailed: toggleDetailed,
      onToBottom: nav.toBottom,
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
      detailed: nav.detailed(),
      isRunning: props.task.status === 'running',
      tr,
      onBack: props.onBack,
      onOpenCompose: compose.openCompose,
      onFocusNextTool: () => nav.focusActivity(1),
      onToggleFocused: () => {
        const current = nav.focused();
        if (current && activityIds().includes(current)) nav.toggleActivity(current);
      },
      onToggleDetailed: toggleDetailed,
      onStop: props.onStop,
    }),
  );

  useConversationKeybindings({
    composing: compose.composing,
    sending: compose.sending,
    pending: compose.pending,
    focused: nav.focused,
    activityIds,
    setComposing: compose.setComposing,
    setDraft: compose.setDraft,
    sendMessage: compose.sendMessage,
    onBack: props.onBack,
    onStop: props.onStop,
    onSwitch: props.onSwitch,
    openCompose: compose.openCompose,
    toggleDetailed,
    scrollBy: nav.scrollBy,
    pageUp: nav.pageUp,
    pageDown: nav.pageDown,
    toTop: nav.toTop,
    toBottom: nav.toBottom,
    focusActivity: nav.focusActivity,
    toggleActivity: nav.toggleActivity,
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
    detailed: nav.detailed,
    expanded: nav.expanded,
    focused: nav.focused,
    scrollTop: nav.scrollTop,
    following: nav.following,
    scroll: nav.scroll,
    activityAnchors: nav.activityAnchors,
    configureScroll: nav.configureScroll,
    draft: compose.draft,
    composing: compose.composing,
    delivery: compose.delivery,
    sending: compose.sending,
    now,
    isRunning,
    data,
    toggleActivity: nav.toggleActivity,
    toBottom: nav.toBottom,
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
