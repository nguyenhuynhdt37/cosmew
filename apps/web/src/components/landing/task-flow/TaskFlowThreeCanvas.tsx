import {useEffect, useRef, useState} from 'react';
import type {Locale} from '@/lib/site-config';
import {MAX_ZOOM, MIN_ZOOM, NODE_SPECS, ZOOM_STEP} from './node-specs';
import {TaskFlowFallbackSvg} from './TaskFlowFallbackSvg';
import type {TaskFlowThreeCanvasProps, TaskFlowThreeEngineController} from './types';
import {useVisibilityState} from './use-visibility-state';

function getCompactOrbitHint(orbitHint: string, locale: Locale): string {
  const cleaned = orbitHint
    .replace(/\bShift\s*\+\s*drag\b/gi, '')
    .replace(/\b(?:press\s+)?R\b(?:\s+to\s+reset)?/gi, '')
    .split('·')[0]
    ?.trim();
  if (cleaned && cleaned.length <= 28) {
    return locale === 'vi' ? `${cleaned} · Chạm khối` : `${cleaned} · Tap node`;
  }
  return locale === 'vi' ? 'Kéo xoay · Chạm khối' : 'Drag to orbit · Tap node';
}

export function TaskFlowThreeCanvas({
  locale,
  activeStageIndex,
  onSelectStage,
  resetTrigger,
  orbitHint,
}: TaskFlowThreeCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const labelRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const selfHealLabelRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<TaskFlowThreeEngineController | null>(null);

  const {hasEnteredNearViewport, isInViewport, isTabVisible, prefersReducedMotion} = useVisibilityState(containerRef, {
    preloadRootMargin: '250px',
  });
  const [hasTriggeredEngineLoad, setHasTriggeredEngineLoad] = useState(false);
  const [engineReady, setEngineReady] = useState(false);
  const [webglFailed, setWebglFailed] = useState(false);
  const [contextLost, setContextLost] = useState(false);
  const [zoomPercent, setZoomPercent] = useState(100);

  const zoomRef = useRef(zoomPercent);
  zoomRef.current = zoomPercent;

  const activeStageRef = useRef(activeStageIndex);
  activeStageRef.current = activeStageIndex;

  const playbackRef = useRef({isInViewport, isTabVisible, prefersReducedMotion});
  playbackRef.current = {isInViewport, isTabVisible, prefersReducedMotion};

  const onSelectStageRef = useRef(onSelectStage);
  onSelectStageRef.current = onSelectStage;

  useEffect(() => {
    if (hasEnteredNearViewport && !prefersReducedMotion) {
      setHasTriggeredEngineLoad(true);
    }
  }, [hasEnteredNearViewport, prefersReducedMotion]);

  useEffect(() => {
    if (!hasTriggeredEngineLoad || webglFailed) return;
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    let cancelled = false;

    void (async () => {
      try {
        const {mountTaskFlowThreeEngine} = await import('./mount-engine');
        if (cancelled) return;

        const engine = mountTaskFlowThreeEngine({
          container,
          canvas,
          nodes: NODE_SPECS.map(({id, stageIndex, pos, labelOffset}) => ({id, stageIndex, pos, labelOffset})),
          initialStageIndex: activeStageRef.current,
          initialZoomPercent: zoomRef.current,
          initialPlaybackState: playbackRef.current,
          getLabelElement: id => labelRefs.current[id] ?? null,
          getSelfHealLabelElement: () => selfHealLabelRef.current,
          onSelectStage: stageIdx => onSelectStageRef.current(stageIdx),
          onContextLost: () => {
            if (!cancelled) setContextLost(true);
          },
          onContextRestored: () => {
            if (!cancelled) setContextLost(false);
          },
        });

        if (cancelled) {
          engine.dispose();
          return;
        }

        engineRef.current = engine;
        setEngineReady(true);
      } catch {
        if (!cancelled) {
          setWebglFailed(true);
        }
      }
    })();

    return () => {
      cancelled = true;
      engineRef.current?.dispose();
      engineRef.current = null;
      setEngineReady(false);
    };
  }, [hasTriggeredEngineLoad, webglFailed]);

  useEffect(() => {
    if (engineReady) {
      engineRef.current?.setActiveStage(activeStageIndex);
    }
  }, [activeStageIndex, engineReady]);

  useEffect(() => {
    if (engineReady) {
      engineRef.current?.setZoomPercent(zoomPercent);
    }
  }, [zoomPercent, engineReady]);

  useEffect(() => {
    if (engineReady) {
      engineRef.current?.setPlaybackState({isInViewport, isTabVisible, prefersReducedMotion});
    }
  }, [isInViewport, isTabVisible, prefersReducedMotion, engineReady]);

  useEffect(() => {
    if (resetTrigger > 0) {
      engineRef.current?.resetOrbit();
      setZoomPercent(100);
    }
  }, [resetTrigger]);

  const adjustZoom = (delta: number) => {
    setZoomPercent(prev => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, prev + delta)));
  };

  const showInteractive3D = engineReady && !webglFailed && !contextLost;
  const showFallbackSvg = !showInteractive3D;
  const compactOrbitHint = getCompactOrbitHint(orbitHint, locale);

  return (
    <div ref={containerRef} className="relative h-[460px] w-full overflow-hidden sm:h-[560px]">
      {hasTriggeredEngineLoad && !webglFailed && (
        <canvas
          ref={canvasRef}
          className={
            showInteractive3D
              ? 'block size-full cursor-grab touch-none select-none active:cursor-grabbing'
              : 'pointer-events-none invisible block size-full opacity-0 select-none'
          }
          aria-label={orbitHint}
        />
      )}

      {showFallbackSvg && (
        <TaskFlowFallbackSvg
          locale={locale}
          activeStageIndex={activeStageIndex}
          onSelectStage={onSelectStage}
          webglFailed={webglFailed}
          contextLost={contextLost}
          prefersReducedMotion={prefersReducedMotion}
          compactOrbitHint={compactOrbitHint}
        />
      )}

      {showInteractive3D && (
        <>
          {/* Top-left orbit hint badge */}
          <div className="pointer-events-none absolute top-3.5 left-3 z-10 max-w-[calc(100%-10.5rem)] truncate rounded-full border border-border bg-background/90 px-2.5 py-1 font-mono text-[10px] text-muted-foreground backdrop-blur-sm sm:left-4 sm:max-w-none sm:px-3 sm:text-[10.5px]">
            <span className="sm:hidden">{compactOrbitHint}</span>
            <span className="hidden sm:inline">{orbitHint}</span>
          </div>

          {/* Top-right Zoom controls (- / 100% / +) */}
          <div
            className="absolute top-3.5 right-3 z-10 flex items-center gap-1 rounded-full border border-border bg-background/90 px-1.5 py-1 font-mono text-[11px] text-foreground backdrop-blur-sm sm:right-4"
            data-testid="three-zoom-controls"
          >
            <button
              type="button"
              onClick={() => adjustZoom(-ZOOM_STEP)}
              disabled={zoomPercent <= MIN_ZOOM}
              aria-label={locale === 'vi' ? 'Thu nhỏ đồ thị 3D' : 'Zoom out 3D graph'}
              className="flex size-7 min-h-7 min-w-7 cursor-pointer items-center justify-center rounded-full text-sm transition-colors hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-40"
            >
              −
            </button>
            <span className="min-w-[2.5rem] text-center font-semibold tabular-nums sm:min-w-[3rem]">
              {zoomPercent}%
            </span>
            <button
              type="button"
              onClick={() => adjustZoom(ZOOM_STEP)}
              disabled={zoomPercent >= MAX_ZOOM}
              aria-label={locale === 'vi' ? 'Phóng to đồ thị 3D' : 'Zoom in 3D graph'}
              className="flex size-7 min-h-7 min-w-7 cursor-pointer items-center justify-center rounded-full text-sm transition-colors hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-40"
            >
              +
            </button>
          </div>

          {/* Projected 3D Self-Heal feedback badge */}
          <div
            ref={selfHealLabelRef}
            className={
              activeStageIndex === 4
                ? 'pointer-events-none absolute top-0 left-0 z-10 rounded-full border border-orange-500/80 bg-orange-50/95 px-3 py-1 font-mono text-[11px] font-semibold whitespace-nowrap text-orange-800 transition-opacity duration-200 dark:border-orange-400/80 dark:bg-[#2b1914]/95 dark:text-orange-200'
                : 'pointer-events-none absolute top-0 left-0 z-10 rounded-full border border-orange-500/40 bg-background/90 px-3 py-1 font-mono text-[11px] whitespace-nowrap text-orange-700 transition-opacity duration-200 dark:border-orange-400/40 dark:text-orange-300'
            }
            style={{opacity: 0}}
          >
            {locale === 'vi' ? '↻ Vòng tự sửa (QA)' : '↻ Self-Heal Loop'}
          </div>

          {/* Projected clickable HTML node labels */}
          {NODE_SPECS.map(node => {
            const isActive = node.stageIndex === activeStageIndex;
            return (
              <button
                key={node.id}
                ref={el => {
                  labelRefs.current[node.id] = el;
                }}
                type="button"
                onClick={() => onSelectStage(node.stageIndex)}
                className={
                  isActive
                    ? `absolute top-0 left-0 z-10 inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1.5 font-mono text-[11.5px] font-bold whitespace-nowrap transition-colors sm:text-xs ${node.activePillClass}`
                    : 'absolute top-0 left-0 z-10 inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-border bg-background/90 px-3 py-1.5 font-mono text-[11.5px] whitespace-nowrap text-foreground/90 backdrop-blur-sm transition-colors hover:border-foreground/40 sm:text-xs'
                }
                style={{opacity: 0}}
              >
                <span className={`size-2.5 shrink-0 rounded-full ${node.dotClass}`} aria-hidden="true" />
                <span aria-hidden="true">{node.glyph}</span>
                <span>{node.label[locale]}</span>
              </button>
            );
          })}
        </>
      )}
    </div>
  );
}
