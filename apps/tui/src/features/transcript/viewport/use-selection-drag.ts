import {createSignal, onCleanup} from 'solid-js';
import type {useRenderer} from '@opentui/solid';

export function useSelectionDrag(renderer: ReturnType<typeof useRenderer>) {
  const [draggingSelection, setDraggingSelection] = createSignal(false);
  const selectionChanged = () => {
    const selection = renderer.getSelection();
    setDraggingSelection(
      Boolean(
        selection?.isDragging && (selection.anchor.x !== selection.focus.x || selection.anchor.y !== selection.focus.y),
      ),
    );
  };
  // OpenTUI emits selection only when a drag finishes. Observe its selection
  // mutations as they happen so native and programmatic clears need no frame polling.
  const {startSelection, updateSelection, clearSelection} = renderer;
  renderer.startSelection = (...args) => {
    startSelection.call(renderer, ...args);
    selectionChanged();
  };
  renderer.updateSelection = (...args) => {
    updateSelection.call(renderer, ...args);
    selectionChanged();
  };
  renderer.clearSelection = () => {
    clearSelection.call(renderer);
    selectionChanged();
  };
  renderer.on('selection', selectionChanged);
  onCleanup(() => {
    Object.assign(renderer, {startSelection, updateSelection, clearSelection});
    renderer.off('selection', selectionChanged);
  });
  return draggingSelection;
}
