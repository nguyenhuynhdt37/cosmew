import {Vector3, type PerspectiveCamera, type Scene, type WebGLRenderer} from 'three';
import type {BuiltNode, BuiltPipe} from './scene-builder';
import {CAMERA_CONFIG, DEFAULT_ORBIT, ORBIT_BOUNDS, SELF_HEAL_LABEL_POS} from './scene-specs';
import type {ScenePalette, TaskFlowNodeId, TaskFlowPlaybackState} from './types';

export interface TaskFlowRenderLoopOptions {
  readonly renderer: WebGLRenderer;
  readonly scene: Scene;
  readonly camera: PerspectiveCamera;
  readonly builtNodes: ReadonlyMap<TaskFlowNodeId, BuiltNode>;
  readonly builtPipes: readonly BuiltPipe[];
  readonly initialWidth: number;
  readonly initialHeight: number;
  readonly initialPalette: ScenePalette;
  readonly initialStageIndex: number;
  readonly initialZoomPercent: number;
  readonly initialPlaybackState: TaskFlowPlaybackState;
  readonly getLabelElement: (id: TaskFlowNodeId) => HTMLElement | null;
  readonly getSelfHealLabelElement: () => HTMLElement | null;
}

export interface TaskFlowRenderLoop {
  renderFrame: (now: number, snapImmediate?: boolean) => void;
  renderStaticIfVisible: () => void;
  syncLoop: () => void;
  stopLoop: () => void;
  setViewportSize: (width: number, height: number) => void;
  setPalette: (palette: ScenePalette) => void;
  setActiveStage: (stageIndex: number) => void;
  setZoomPercent: (zoomPercent: number) => void;
  setPlaybackState: (state: TaskFlowPlaybackState) => void;
  nudgeOrbit: (dx: number, dy: number) => void;
  resetOrbit: () => void;
  setContextLost: (lost: boolean) => void;
  markDisposed: () => void;
}

export function createTaskFlowRenderLoop({
  renderer,
  scene,
  camera,
  builtNodes,
  builtPipes,
  initialWidth,
  initialHeight,
  initialPalette,
  initialStageIndex,
  initialZoomPercent,
  initialPlaybackState,
  getLabelElement,
  getSelfHealLabelElement,
}: TaskFlowRenderLoopOptions): TaskFlowRenderLoop {
  let width = initialWidth;
  let height = initialHeight;
  let palette = initialPalette;
  let activeStageIndex = initialStageIndex;
  let zoomPercent = initialZoomPercent;
  let playback: TaskFlowPlaybackState = {...initialPlaybackState};
  let contextLost = false;
  let disposed = false;

  let targetAzimuth: number = DEFAULT_ORBIT.azimuth;
  let targetPolar: number = DEFAULT_ORBIT.polar;
  let currentAzimuth = targetAzimuth;
  let currentPolar = targetPolar;
  let lookTargetX: number = DEFAULT_ORBIT.lookX;
  let currentLookX: number = DEFAULT_ORBIT.lookX;
  let currentRadiusScale = zoomPercent / 100;

  const projVec = new Vector3();
  const selfHealProjVec = new Vector3(...SELF_HEAL_LABEL_POS);

  let rafId = 0;
  let lastTs = performance.now();
  let simTime = 0;

  const shouldAnimate = () =>
    !disposed && !contextLost && playback.isInViewport && playback.isTabVisible && !playback.prefersReducedMotion;

  const stopLoop = () => {
    if (rafId !== 0) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
    }
  };

  const renderFrame = (now: number, snapImmediate = false) => {
    if (disposed || contextLost) return;

    const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
    lastTs = now;
    const isReduced = playback.prefersReducedMotion;
    if (!isReduced && playback.isInViewport && playback.isTabVisible) {
      simTime += dt;
    }

    const stageIdx = activeStageIndex;
    const desiredFocusX = (stageIdx - 2.5) * 0.16;
    const targetZoomFactor = zoomPercent / 100;

    if (snapImmediate || isReduced) {
      lookTargetX = desiredFocusX;
      currentLookX = desiredFocusX;
      currentAzimuth = targetAzimuth;
      currentPolar = targetPolar;
      currentRadiusScale = targetZoomFactor;
    } else {
      lookTargetX += (desiredFocusX - lookTargetX) * 0.04;
      currentLookX += (lookTargetX - currentLookX) * 0.08;
      currentAzimuth += (targetAzimuth - currentAzimuth) * 0.1;
      currentPolar += (targetPolar - currentPolar) * 0.1;
      currentRadiusScale += (targetZoomFactor - currentRadiusScale) * 0.14;
    }

    const aspect = width / Math.max(1, height);
    const distScale =
      aspect < CAMERA_CONFIG.aspectThreshold
        ? Math.min(
            CAMERA_CONFIG.maxDistScale,
            CAMERA_CONFIG.aspectThreshold / Math.max(aspect, CAMERA_CONFIG.minAspect),
          )
        : 1;
    const camRadius = (CAMERA_CONFIG.baseRadius * distScale) / currentRadiusScale;

    camera.position.x = currentLookX + Math.sin(currentAzimuth) * Math.cos(currentPolar) * camRadius;
    camera.position.y = CAMERA_CONFIG.camOffsetY + Math.sin(currentPolar) * camRadius;
    camera.position.z = Math.cos(currentAzimuth) * Math.cos(currentPolar) * camRadius;
    camera.lookAt(currentLookX, CAMERA_CONFIG.lookAtY, 0);

    for (const built of builtNodes.values()) {
      const nodePal = palette.nodes[built.spec.id];
      const isActive = built.spec.stageIndex === stageIdx;
      const fillColor = isActive ? nodePal.activeFill : nodePal.idleFill;
      const edgeColor = isActive ? nodePal.activeEdge : nodePal.idleEdge;

      for (const mat of built.materials) {
        mat.color.setHex(fillColor);
      }
      for (const eMat of built.edgeMats) {
        eMat.color.setHex(edgeColor);
      }
      for (const xMat of built.extraMats) {
        xMat.color.setHex(edgeColor);
        xMat.opacity = isActive ? 0.92 : 0.48;
      }
      built.beaconMat.color.setHex(edgeColor);
      built.stemMat.color.setHex(edgeColor);
      built.stemMat.opacity = isActive ? 0.65 : 0.3;
      built.padRingMat.color.setHex(edgeColor);
      built.padRingMat.opacity = isActive ? 0.72 : 0.35;

      const targetScale = isActive ? 1.1 : 1.0;
      if (isActive) {
        built.group.position.y = built.baseY + (isReduced ? 0 : Math.sin(simTime * 2.5) * 0.08);
      } else {
        built.group.position.y = built.baseY;
      }

      if (snapImmediate || isReduced) {
        built.group.scale.setScalar(targetScale);
      } else {
        const nextScale = built.group.scale.x + (targetScale - built.group.scale.x) * 0.12;
        built.group.scale.setScalar(nextScale);
      }

      if (!isReduced) {
        const rate = isActive ? 0.75 : 0.25;
        if (built.spec.id === 'bgShell' && built.spinners[0]) {
          built.spinners[0].rotation.z = simTime * (isActive ? 1.4 : 0.45);
        } else {
          for (const spinMesh of built.spinners) {
            spinMesh.rotation.y = (built.spec.id === 'sandboxVerify' ? Math.PI / 4 : 0) + simTime * rate * 0.65;
          }
        }

        built.extraRings.forEach((ring, idx) => {
          const dir = idx % 2 === 0 ? 1 : -1;
          ring.rotation.y = simTime * rate * dir;
        });
      }

      const btn = getLabelElement(built.spec.id);
      if (btn) {
        projVec.set(built.group.position.x, built.group.position.y + built.spec.labelOffset, built.group.position.z);
        projVec.project(camera);
        const px = (projVec.x * 0.5 + 0.5) * width;
        const py = (-projVec.y * 0.5 + 0.5) * height;
        const inBounds = projVec.z < 1 && px > 28 && px < width - 28 && py > 24 && py < height - 16;
        btn.style.transform = `translate3d(${px.toFixed(1)}px, ${py.toFixed(1)}px, 0) translate(-50%, -100%)`;
        btn.style.opacity = inBounds ? '1' : '0';
        btn.style.pointerEvents = inBounds ? 'auto' : 'none';
      }
    }

    const selfHealLabel = getSelfHealLabelElement();
    if (selfHealLabel) {
      projVec.copy(selfHealProjVec).project(camera);
      const sx = (projVec.x * 0.5 + 0.5) * width;
      const sy = (-projVec.y * 0.5 + 0.5) * height;
      const show = projVec.z < 1 && sx > 36 && sx < width - 36 && sy > 18 && sy < height - 24;
      selfHealLabel.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(-50%, -50%)`;
      selfHealLabel.style.opacity = show ? (stageIdx === 4 ? '1' : '0.78') : '0';
    }

    for (const pipe of builtPipes) {
      const pipeActive = pipe.spec.activeStages.includes(stageIdx);
      const activeColor =
        pipe.spec.colorNode === 'loop' ? palette.loopActive : palette.nodes[pipe.spec.colorNode].activeEdge;
      const idleColor = pipe.spec.colorNode === 'loop' ? palette.loopIdle : palette.nodes[pipe.spec.colorNode].idleEdge;

      pipe.tubeMat.color.setHex(pipeActive ? activeColor : idleColor);
      pipe.tubeMat.opacity = pipeActive ? 0.92 : 0.28;

      for (const pulse of pipe.pulses) {
        pulse.mesh.visible = pipeActive;
        if (pipeActive) {
          pulse.mat.color.setHex(activeColor);
          const t = isReduced ? pulse.offset : (simTime * pipe.spec.speed + pulse.offset) % 1;
          pipe.curve.getPointAt(t, pulse.mesh.position);
        }
      }
    }

    renderer.render(scene, camera);
  };

  const renderStaticIfVisible = () => {
    if (!disposed && !contextLost && !shouldAnimate() && playback.isInViewport && playback.isTabVisible) {
      renderFrame(performance.now(), true);
    }
  };

  const tick = (now: number) => {
    rafId = 0;
    if (!shouldAnimate()) return;
    renderFrame(now, false);
    if (shouldAnimate()) {
      rafId = window.requestAnimationFrame(tick);
    }
  };

  const syncLoop = () => {
    if (shouldAnimate()) {
      if (rafId === 0) {
        lastTs = performance.now();
        rafId = window.requestAnimationFrame(tick);
      }
    } else {
      stopLoop();
    }
  };

  return {
    renderFrame,
    renderStaticIfVisible,
    syncLoop,
    stopLoop,
    setViewportSize(nextW: number, nextH: number) {
      width = nextW;
      height = nextH;
    },
    setPalette(nextPalette: ScenePalette) {
      palette = nextPalette;
    },
    setActiveStage(stageIndex: number) {
      if (disposed || activeStageIndex === stageIndex) return;
      activeStageIndex = stageIndex;
      renderStaticIfVisible();
    },
    setZoomPercent(nextZoomPercent: number) {
      if (disposed || zoomPercent === nextZoomPercent) return;
      zoomPercent = nextZoomPercent;
      renderStaticIfVisible();
    },
    setPlaybackState(nextPlaybackState: TaskFlowPlaybackState) {
      if (disposed) return;
      const wasActiveStatic = playback.isInViewport && playback.isTabVisible;
      playback = {...nextPlaybackState};
      const isNowActive = playback.isInViewport && playback.isTabVisible;
      if (!shouldAnimate()) {
        stopLoop();
        if (isNowActive && (!wasActiveStatic || playback.prefersReducedMotion)) {
          renderFrame(performance.now(), true);
        }
        return;
      }
      syncLoop();
    },
    nudgeOrbit(dx: number, dy: number) {
      targetAzimuth = Math.max(
        ORBIT_BOUNDS.minAzimuth,
        Math.min(ORBIT_BOUNDS.maxAzimuth, targetAzimuth - dx * ORBIT_BOUNDS.azimuthSensitivity),
      );
      targetPolar = Math.max(
        ORBIT_BOUNDS.minPolar,
        Math.min(ORBIT_BOUNDS.maxPolar, targetPolar + dy * ORBIT_BOUNDS.polarSensitivity),
      );
      renderStaticIfVisible();
    },
    resetOrbit() {
      if (disposed) return;
      targetAzimuth = DEFAULT_ORBIT.azimuth;
      targetPolar = DEFAULT_ORBIT.polar;
      lookTargetX = DEFAULT_ORBIT.lookX;
      renderStaticIfVisible();
    },
    setContextLost(lost: boolean) {
      contextLost = lost;
      if (lost) {
        stopLoop();
      }
    },
    markDisposed() {
      disposed = true;
      stopLoop();
    },
  };
}
