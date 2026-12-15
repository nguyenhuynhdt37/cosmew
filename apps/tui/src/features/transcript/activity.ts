import {createContext} from 'solid-js';
import type {Renderable} from '@opentui/core';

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
