import type {ScrollBoxRenderable} from '@opentui/core';
import {createSignal, onCleanup, type Accessor} from 'solid-js';
import {rowWithin} from '../../../ui/primitives/windowed-rows';
import type {ActivityAnchor} from '../../transcript/activity';
import type {AgentConversationProps} from './types';

export function useConversationScroll(
  props: AgentConversationProps,
  viewRows: Accessor<number>,
  activityIds: Accessor<string[]>,
) {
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

  onCleanup(() => {
    props.onPresentation?.({
      detailed: detailed(),
      expanded: expanded(),
      focused: focused(),
      top: scrollTop(),
      following: following(),
    });
  });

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

  return {
    detailed,
    setDetailed,
    expanded,
    focused,
    scrollTop,
    following,
    scroll,
    activityAnchors,
    configureScroll,
    toggleActivity,
    focusActivity,
    scrollBy,
    pageUp,
    pageDown,
    toTop,
    toBottom,
  };
}
