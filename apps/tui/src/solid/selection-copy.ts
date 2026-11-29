import type {CliRenderer} from '@opentui/core';

/** Receipt boundary: hosts publish only after clipboard transport accepts rendered selection text. */
const listeners = new WeakMap<CliRenderer, Set<(text: string) => void>>();
export function onSelectionCopied(renderer: CliRenderer, listener: (text: string) => void): () => void {
  let owned = listeners.get(renderer);
  if (!owned) listeners.set(renderer, (owned = new Set()));
  owned.add(listener);
  return () => {
    owned.delete(listener);
    if (!owned.size) listeners.delete(renderer);
  };
}
export function notifySelectionCopied(renderer: CliRenderer, text: string): void {
  if (!text) return;
  for (const listener of listeners.get(renderer) ?? []) listener(text);
}
