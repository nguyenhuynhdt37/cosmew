import type {BaseRenderable} from '@opentui/core';

// Native nodes keep control ownership without inspecting component names or rebuilding them.
const controls = new WeakSet<BaseRenderable>();
export function markPanelControl(node: BaseRenderable): void {
  controls.add(node);
}
export function isPanelControl(node: unknown): boolean {
  return typeof node === 'object' && node !== null && controls.has(node as BaseRenderable);
}
