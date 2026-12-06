import {useEffect, useRef, useState} from 'react';
import type {Locale} from '@/lib/site-config';
import type {TaskFlowEngineNodeInput, TaskFlowNodeId, TaskFlowThreeEngineController} from './task-flow-three-engine';

export interface TaskFlowThreeCanvasProps {
  locale: Locale;
  activeStageIndex: number;
  onSelectStage: (stageIndex: number) => void;
  resetTrigger: number;
  orbitHint: string;
}

interface NodeSpec extends TaskFlowEngineNodeInput {
  readonly glyph: string;
  readonly dotClass: string;
  readonly activePillClass: string;
  readonly svgColor: string;
  readonly label: Record<Locale, string>;
}

const MIN_ZOOM = 75;
const MAX_ZOOM = 140;
const ZOOM_STEP = 15;

const NODE_SPECS: readonly NodeSpec[] = [
  {
    id: 'intake',
    stageIndex: 0,
    pos: [-6.15, -0.15, 0.55],
    labelOffset: 1.05,
    glyph: '▲',
    dotClass: 'bg-[#0ea5e9]',
    activePillClass:
      'border-sky-600/75 bg-sky-50/95 text-sky-800 dark:border-sky-400/80 dark:bg-[#112436]/95 dark:text-sky-200',
    svgColor: '#0ea5e9',
    label: {en: '01 · Prompt', vi: '01 · Prompt'},
  },
  {
    id: 'orchestrate',
    stageIndex: 1,
    pos: [-3.55, 0.25, -0.55],
    labelOffset: 1.28,
    glyph: '◆',
    dotClass: 'bg-[#d77757]',
    activePillClass:
      'border-[#c2410c]/75 bg-orange-50/95 text-[#9a3412] dark:border-[#d77757]/85 dark:bg-[#2b1914]/95 dark:text-[#fba082]',
    svgColor: '#d77757',
    label: {en: '02 · Core Loop', vi: '02 · Core Loop'},
  },
  {
    id: 'subExplorer',
    stageIndex: 2,
    pos: [-0.65, 0.55, -2.55],
    labelOffset: 1.12,
    glyph: '⬡',
    dotClass: 'bg-[#8b5cf6]',
    activePillClass:
      'border-violet-600/75 bg-violet-50/95 text-violet-800 dark:border-violet-400/80 dark:bg-[#211a3a]/95 dark:text-violet-200',
    svgColor: '#8b5cf6',
    label: {en: 'Subagent (/plan)', vi: 'Subagent (/plan)'},
  },
  {
    id: 'coderMcp',
    stageIndex: 2,
    pos: [-0.55, 0.0, 0.05],
    labelOffset: 1.12,
    glyph: '⬢',
    dotClass: 'bg-[#f59e0b]',
    activePillClass:
      'border-amber-600/75 bg-amber-50/95 text-amber-900 dark:border-amber-400/80 dark:bg-[#2c2110]/95 dark:text-amber-200',
    svgColor: '#f59e0b',
    label: {en: 'Coder + MCP', vi: 'Coder + MCP'},
  },
  {
    id: 'bgShell',
    stageIndex: 2,
    pos: [-0.45, -0.55, 2.55],
    labelOffset: 0.98,
    glyph: '◎',
    dotClass: 'bg-[#14b8a6]',
    activePillClass:
      'border-teal-600/75 bg-teal-50/95 text-teal-900 dark:border-teal-400/80 dark:bg-[#102a2a]/95 dark:text-teal-200',
    svgColor: '#14b8a6',
    label: {en: 'Bg /tasks (Ctrl+B)', vi: 'Nền /tasks (Ctrl+B)'},
  },
  {
    id: 'dispatcher',
    stageIndex: 3,
    pos: [2.25, 0.05, 0.15],
    labelOffset: 1.28,
    glyph: '❖',
    dotClass: 'bg-[#f43f5e]',
    activePillClass:
      'border-rose-600/75 bg-rose-50/95 text-rose-800 dark:border-rose-400/80 dark:bg-[#2e1520]/95 dark:text-rose-200',
    svgColor: '#f43f5e',
    label: {en: '04 · ToolDispatcher', vi: '04 · ToolDispatcher'},
  },
  {
    id: 'sandboxVerify',
    stageIndex: 4,
    pos: [4.55, -0.35, 1.75],
    labelOffset: 1.15,
    glyph: '▣',
    dotClass: 'bg-[#10b981]',
    activePillClass:
      'border-emerald-600/75 bg-emerald-50/95 text-emerald-800 dark:border-emerald-400/80 dark:bg-[#112a20]/95 dark:text-emerald-200',
    svgColor: '#10b981',
    label: {en: '05 · Sandbox QA', vi: '05 · Sandbox QA'},
  },
  {
    id: 'sqliteWal',
    stageIndex: 5,
    pos: [6.25, 0.35, -1.35],
    labelOffset: 1.18,
    glyph: '⛁',
    dotClass: 'bg-[#3b82f6]',
    activePillClass:
      'border-blue-600/75 bg-blue-50/95 text-blue-800 dark:border-blue-400/80 dark:bg-[#13203b]/95 dark:text-blue-200',
    svgColor: '#3b82f6',
    label: {en: '06 · SQLite WAL', vi: '06 · SQLite WAL'},
  },
];

const SVG_COORDS: Record<TaskFlowNodeId, readonly [number, number]> = {
  intake: [70, 88],
  orchestrate: [205, 88],
  subExplorer: [345, 40],
  coderMcp: [345, 88],
  bgShell: [345, 136],
  dispatcher: [485, 88],
  sandboxVerify: [605, 88],
  sqliteWal: [700, 88],
};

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

  const [hasEnteredNearViewport, setHasEnteredNearViewport] = useState(false);
  const [hasTriggeredEngineLoad, setHasTriggeredEngineLoad] = useState(false);
  const [isInViewport, setIsInViewport] = useState(false);
  const [isTabVisible, setIsTabVisible] = useState(true);
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);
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
    setIsTabVisible(document.visibilityState !== 'hidden');
    const handleVisibilityChange = () => {
      setIsTabVisible(document.visibilityState !== 'hidden');
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    const media = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    setPrefersReducedMotion(Boolean(media?.matches));
    const handleMotionChange = (event: MediaQueryListEvent) => {
      setPrefersReducedMotion(event.matches);
    };
    media?.addEventListener?.('change', handleMotionChange);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      media?.removeEventListener?.('change', handleMotionChange);
    };
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    if (typeof IntersectionObserver === 'undefined') {
      setHasEnteredNearViewport(true);
      setIsInViewport(true);
      return;
    }

    const preloadObserver = new IntersectionObserver(
      entries => {
        if (entries.some(entry => entry.isIntersecting)) {
          setHasEnteredNearViewport(true);
          preloadObserver.disconnect();
        }
      },
      {rootMargin: '250px'},
    );
    preloadObserver.observe(container);

    const visibilityObserver = new IntersectionObserver(
      entries => {
        const entry = entries[0];
        if (entry) {
          setIsInViewport(entry.isIntersecting);
        }
      },
      {threshold: 0.01},
    );
    visibilityObserver.observe(container);

    return () => {
      preloadObserver.disconnect();
      visibilityObserver.disconnect();
    };
  }, []);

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
        const {mountTaskFlowThreeEngine} = await import('./task-flow-three-engine');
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
        <div
          data-testid="three-svg-fallback"
          className="absolute inset-0 flex flex-col items-center justify-center gap-4 p-6 text-center font-mono text-xs text-muted-foreground"
        >
          <svg
            viewBox="0 0 760 180"
            className="w-full max-w-3xl text-foreground"
            role="img"
            aria-label={locale === 'vi' ? 'Sơ đồ thực thi 6 giai đoạn Cosmew' : 'Cosmew 6-stage execution graph'}
          >
            <path
              d="M70 88 L205 88 M205 88 L345 40 M205 88 L345 88 M205 88 L345 136 M345 40 L485 88 M345 88 L485 88 M345 136 L485 88 M485 88 L605 88 M605 88 L700 88"
              stroke="currentColor"
              strokeOpacity="0.28"
              strokeWidth="2.5"
              fill="none"
            />
            <path
              d="M605 88 Q405 4 205 88"
              stroke="#fb923c"
              strokeOpacity={activeStageIndex === 4 ? '0.9' : '0.35'}
              strokeWidth={activeStageIndex === 4 ? '2.5' : '1.75'}
              strokeDasharray="5 4"
              fill="none"
            />
            {NODE_SPECS.map(node => {
              const [cx, cy] = SVG_COORDS[node.id];
              const active = node.stageIndex === activeStageIndex;
              const r = active ? 15 : 11;
              const stroke = node.svgColor;
              const fill = active ? node.svgColor : 'var(--card)';

              return (
                <g
                  key={node.id}
                  role="button"
                  tabIndex={0}
                  aria-label={node.label[locale]}
                  onClick={() => onSelectStage(node.stageIndex)}
                  onKeyDown={event => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      onSelectStage(node.stageIndex);
                    }
                  }}
                  className="cursor-pointer focus:outline-none"
                >
                  {node.id === 'intake' ? (
                    <polygon
                      points={`${cx},${cy - r} ${cx + r},${cy + r} ${cx - r},${cy + r}`}
                      fill={fill}
                      stroke={stroke}
                      strokeWidth="2.5"
                    />
                  ) : node.id === 'orchestrate' || node.id === 'dispatcher' ? (
                    <polygon
                      points={`${cx},${cy - r} ${cx + r},${cy} ${cx},${cy + r} ${cx - r},${cy}`}
                      fill={fill}
                      stroke={stroke}
                      strokeWidth="2.5"
                    />
                  ) : node.id === 'sandboxVerify' ? (
                    <rect
                      x={cx - r}
                      y={cy - r}
                      width={r * 2}
                      height={r * 2}
                      rx="2"
                      fill={fill}
                      stroke={stroke}
                      strokeWidth="2.5"
                    />
                  ) : node.id === 'sqliteWal' ? (
                    <ellipse cx={cx} cy={cy} rx={r + 2} ry={r - 2} fill={fill} stroke={stroke} strokeWidth="2.5" />
                  ) : (
                    <circle cx={cx} cy={cy} r={r} fill={fill} stroke={stroke} strokeWidth="2.5" />
                  )}
                </g>
              );
            })}
          </svg>
          <p className="max-w-md text-[11px] leading-relaxed text-muted-foreground">
            {webglFailed || contextLost
              ? locale === 'vi'
                ? 'Đang hiển thị sơ đồ 2D (WebGL tạm thời không khả dụng) · Chọn khối hoặc mốc bên dưới'
                : '2D diagram active (WebGL unavailable) · Select any node or stage below'
              : prefersReducedMotion
                ? locale === 'vi'
                  ? 'Chế độ giảm chuyển động đang bật · Chọn mốc bên dưới để kiểm tra'
                  : 'Reduced motion active · Select any stage below to inspect'
                : compactOrbitHint}
          </p>
        </div>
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
