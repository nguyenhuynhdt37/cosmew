import {WebGLRenderer, type BufferGeometry, type Material, type Scene, type Texture} from 'three';
import {attachTaskFlowOrbitPointer} from './orbit-pointer';
import {createTaskFlowRenderLoop} from './render-loop';
import {buildTaskFlowScene} from './scene-builder';
import {CAMERA_CONFIG, getScenePalette} from './scene-specs';
import type {TaskFlowThreeEngineController, TaskFlowThreeEngineOptions} from './types';

function collectMaterialTextures(material: Material, textures: Set<Texture>) {
  for (const value of Object.values(material as unknown as Record<string, unknown>)) {
    if (value && typeof value === 'object' && 'isTexture' in value && (value as Texture).isTexture) {
      textures.add(value as Texture);
    }
  }
}

function disposeSceneResources(scene: Scene) {
  const geometries = new Set<BufferGeometry>();
  const materials = new Set<Material>();
  const textures = new Set<Texture>();

  scene.traverse(obj => {
    if ('geometry' in obj && obj.geometry) {
      geometries.add(obj.geometry as BufferGeometry);
    }
    if ('material' in obj && obj.material) {
      const matOrList = obj.material as Material | Material[];
      if (Array.isArray(matOrList)) {
        for (const mat of matOrList) {
          materials.add(mat);
          collectMaterialTextures(mat, textures);
        }
      } else {
        materials.add(matOrList);
        collectMaterialTextures(matOrList, textures);
      }
    }
    if ('dispose' in obj && typeof (obj as {dispose?: unknown}).dispose === 'function') {
      (obj as {dispose: () => void}).dispose();
    }
  });

  for (const tex of textures) tex.dispose();
  for (const mat of materials) mat.dispose();
  for (const geom of geometries) geom.dispose();
}

export function mountTaskFlowThreeEngine({
  container,
  canvas,
  nodes,
  initialStageIndex,
  initialZoomPercent,
  initialPlaybackState,
  getLabelElement,
  getSelfHealLabelElement,
  onSelectStage,
  onContextLost,
  onContextRestored,
}: TaskFlowThreeEngineOptions): TaskFlowThreeEngineController {
  const renderer = new WebGLRenderer({
    canvas,
    antialias: true,
    alpha: true,
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

  const rect = container.getBoundingClientRect();
  let width = Math.max(CAMERA_CONFIG.minWidth, Math.floor(rect.width || CAMERA_CONFIG.fallbackWidth));
  let height = Math.max(CAMERA_CONFIG.minHeight, Math.floor(rect.height || CAMERA_CONFIG.fallbackHeight));
  renderer.setSize(width, height, false);

  let isLight = document.documentElement.dataset.theme === 'light';
  let palette = getScenePalette(isLight);

  const {scene, camera, builtNodes, builtPipes, clickableMeshes, rebuildGrid} = buildTaskFlowScene(
    nodes,
    palette,
    width,
    height,
  );

  let contextLost = false;
  let disposed = false;

  const loop = createTaskFlowRenderLoop({
    renderer,
    scene,
    camera,
    builtNodes,
    builtPipes,
    initialWidth: width,
    initialHeight: height,
    initialPalette: palette,
    initialStageIndex,
    initialZoomPercent,
    initialPlaybackState,
    getLabelElement,
    getSelfHealLabelElement,
  });

  const orbitPointer = attachTaskFlowOrbitPointer({
    canvas,
    camera,
    clickableMeshes,
    canInteract: () => !disposed && !contextLost,
    onOrbitDelta: loop.nudgeOrbit,
    onSelectStage,
  });

  const syncRendererSize = (nextW?: number, nextH?: number) => {
    if (disposed || contextLost) return;
    const rectNow = container.getBoundingClientRect();
    const resolvedW = Math.max(
      CAMERA_CONFIG.minWidth,
      Math.floor(nextW ?? (rectNow.width || CAMERA_CONFIG.fallbackWidth)),
    );
    const resolvedH = Math.max(
      CAMERA_CONFIG.minHeight,
      Math.floor(nextH ?? (rectNow.height || CAMERA_CONFIG.fallbackHeight)),
    );
    if (Math.abs(resolvedW - width) > 2 || Math.abs(resolvedH - height) > 2 || nextW === undefined) {
      width = resolvedW;
      height = resolvedH;
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      renderer.setSize(width, height, false);
      loop.setViewportSize(width, height);
    }
  };

  const onWebglContextLost = (event: Event) => {
    event.preventDefault();
    contextLost = true;
    orbitPointer.cancelDrag();
    loop.setContextLost(true);
    onContextLost();
  };

  const onWebglContextRestored = () => {
    if (disposed) return;
    contextLost = false;
    loop.setContextLost(false);
    onContextRestored();
    syncRendererSize();
    loop.renderFrame(performance.now(), true);
    loop.syncLoop();
  };

  canvas.addEventListener('webglcontextlost', onWebglContextLost);
  canvas.addEventListener('webglcontextrestored', onWebglContextRestored);

  const themeObserver = new MutationObserver(() => {
    const nextIsLight = document.documentElement.dataset.theme === 'light';
    if (nextIsLight !== isLight) {
      isLight = nextIsLight;
      palette = getScenePalette(isLight);
      rebuildGrid(palette);
      loop.setPalette(palette);
      loop.renderStaticIfVisible();
    }
  });
  themeObserver.observe(document.documentElement, {attributes: true, attributeFilter: ['data-theme']});

  const resizeObserver = new ResizeObserver(entries => {
    const entry = entries[0];
    if (!entry) return;
    const nextW = Math.max(CAMERA_CONFIG.minWidth, Math.floor(entry.contentRect.width));
    const nextH = Math.max(CAMERA_CONFIG.minHeight, Math.floor(entry.contentRect.height));
    if (Math.abs(nextW - width) > 2 || Math.abs(nextH - height) > 2) {
      syncRendererSize(nextW, nextH);
      loop.renderStaticIfVisible();
    }
  });
  resizeObserver.observe(container);

  // Always draw one crisp initial frame before deciding whether the loop runs.
  loop.renderFrame(performance.now(), true);
  loop.syncLoop();

  return {
    setActiveStage: loop.setActiveStage,
    setZoomPercent: loop.setZoomPercent,
    setPlaybackState: loop.setPlaybackState,
    resetOrbit: loop.resetOrbit,
    dispose() {
      if (disposed) return;
      disposed = true;
      loop.markDisposed();

      orbitPointer.dispose();
      canvas.removeEventListener('webglcontextlost', onWebglContextLost);
      canvas.removeEventListener('webglcontextrestored', onWebglContextRestored);

      themeObserver.disconnect();
      resizeObserver.disconnect();

      disposeSceneResources(scene);

      scene.clear();
      builtNodes.clear();
      builtPipes.length = 0;
      clickableMeshes.length = 0;

      renderer.dispose();
    },
  };
}
