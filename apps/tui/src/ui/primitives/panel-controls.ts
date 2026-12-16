import type {BaseRenderable} from '@opentui/core';

// Các node gốc giữ quyền sở hữu điều khiển mà không cần kiểm tra tên component hay dựng lại chúng.
const controls = new WeakSet<BaseRenderable>();
export function markPanelControl(node: BaseRenderable): void {
  controls.add(node);
}
export function isPanelControl(node: unknown): boolean {
  return typeof node === 'object' && node !== null && controls.has(node as BaseRenderable);
}
