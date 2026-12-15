import {Raycaster, Vector2, type Object3D, type PerspectiveCamera} from 'three';
import {ORBIT_BOUNDS} from './scene-specs';

export interface TaskFlowOrbitPointerOptions {
  readonly canvas: HTMLCanvasElement;
  readonly camera: PerspectiveCamera;
  readonly clickableMeshes: Object3D[];
  readonly canInteract: () => boolean;
  readonly onOrbitDelta: (dx: number, dy: number) => void;
  readonly onSelectStage: (stageIndex: number) => void;
}

export interface TaskFlowOrbitPointerController {
  cancelDrag: () => void;
  dispose: () => void;
}

export function attachTaskFlowOrbitPointer({
  canvas,
  camera,
  clickableMeshes,
  canInteract,
  onOrbitDelta,
  onSelectStage,
}: TaskFlowOrbitPointerOptions): TaskFlowOrbitPointerController {
  let pointerDragging = false;
  let pointerDownX = 0;
  let pointerDownY = 0;
  let draggedDistance = 0;

  const raycaster = new Raycaster();
  const ndc = new Vector2();

  const onPointerDown = (event: PointerEvent) => {
    if (!canInteract()) return;
    pointerDragging = true;
    pointerDownX = event.clientX;
    pointerDownY = event.clientY;
    draggedDistance = 0;
    try {
      canvas.setPointerCapture(event.pointerId);
    } catch {
      // Ignore capture failures on synthetic pointer events.
    }
  };

  const onPointerMove = (event: PointerEvent) => {
    if (!pointerDragging || !canInteract()) return;
    const dx = event.clientX - pointerDownX;
    const dy = event.clientY - pointerDownY;
    draggedDistance += Math.abs(dx) + Math.abs(dy);
    pointerDownX = event.clientX;
    pointerDownY = event.clientY;
    onOrbitDelta(dx, dy);
  };

  const onPointerUp = (event: PointerEvent) => {
    if (pointerDragging) {
      pointerDragging = false;
      try {
        canvas.releasePointerCapture(event.pointerId);
      } catch {
        // Ignore release errors when pointer capture already ended.
      }
    }
    if (!canInteract()) return;
    if (draggedDistance < ORBIT_BOUNDS.clickDragThreshold) {
      const box = canvas.getBoundingClientRect();
      if (box.width > 0 && box.height > 0) {
        ndc.x = ((event.clientX - box.left) / box.width) * 2 - 1;
        ndc.y = -((event.clientY - box.top) / box.height) * 2 + 1;
        raycaster.setFromCamera(ndc, camera);
        const hits = raycaster.intersectObjects(clickableMeshes, false);
        const firstHit = hits[0]?.object;
        const stageIdx = firstHit?.userData?.stageIndex;
        if (typeof stageIdx === 'number') {
          onSelectStage(stageIdx);
        }
      }
    }
  };

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerUp);

  return {
    cancelDrag() {
      pointerDragging = false;
    },
    dispose() {
      pointerDragging = false;
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerUp);
    },
  };
}
