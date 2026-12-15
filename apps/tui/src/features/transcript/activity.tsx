/** @jsxImportSource @opentui/solid */
import {createContext, onCleanup, useContext} from 'solid-js';
import type {Renderable} from '@opentui/core';
import type {JSX} from '@opentui/solid';
import {Box} from '../../ui/primitives/primitives';
export interface ActivityAnchor {
  itemId: string;
  node: Renderable;
}
export const ActivityNavigation = createContext<{
  anchors: Map<string, ActivityAnchor>;
  toggle(itemId: string, id: string): void;
  expandHint: string;
  compactExpandHint?: string;
  collapseHint?: string;
  compactCollapseHint?: string;
  focusedCollapseHint?: string;
} | null>(null);
/** One native measured target for mouse activation and keyboard reveal. */
export function ActivityRow(props: {itemId: string; id: string; width: number; children: JSX.Element}) {
  const navigation = useContext(ActivityNavigation);
  let registered: Renderable | undefined;
  onCleanup(() => {
    if (navigation?.anchors.get(props.id)?.node === registered) navigation?.anchors.delete(props.id);
  });
  return (
    <Box
      ref={node => {
        registered = node;
        navigation?.anchors.set(props.id, {itemId: props.itemId, node});
      }}
      onMouseDown={event => {
        if (event.button !== 0 || event.modifiers.shift || event.modifiers.alt || event.modifiers.ctrl) return;
        navigation?.toggle(props.itemId, props.id);
        event.stopPropagation();
      }}
      alignSelf="flex-start"
      maxWidth={props.width}
      minWidth={0}
      flexShrink={0}
    >
      {props.children}
    </Box>
  );
}
