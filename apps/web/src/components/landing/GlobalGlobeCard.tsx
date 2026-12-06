import {useEffect, useRef, useState} from 'react';
import type {Globe} from 'cobe';
import {Cpu, Globe as GlobeIcon, ShieldCheck, Terminal} from 'lucide-react';
import {Badge} from '@/components/ui/badge';
import {Card} from '@/components/ui/card';
import {TRANSLATIONS} from '@/lib/i18n';
import type {Locale} from '@/lib/site-config';

interface GlobalGlobeCardProps {
  locale: Locale;
}

const VN_HUB: [number, number] = [10.8231, 106.6297];
const GLOBAL_HUBS: [number, number][] = [
  [1.3521, 103.8198],
  [35.6762, 139.6503],
  [51.5072, -0.1276],
  [52.52, 13.405],
  [37.7749, -122.4194],
  [-33.8688, 151.2093],
];

function supportsWebGL(): boolean {
  try {
    const probe = document.createElement('canvas');
    return Boolean(probe.getContext('webgl2') || probe.getContext('webgl'));
  } catch {
    return false;
  }
}

function getGlobePalette() {
  const isLight = document.documentElement.dataset.theme === 'light';
  return {
    dark: isLight ? 0 : 1,
    baseColor: (isLight ? [0.86, 0.86, 0.84] : [0.22, 0.24, 0.29]) as [number, number, number],
    markerColor: [0.84, 0.47, 0.34] as [number, number, number],
    glowColor: (isLight ? [0.93, 0.93, 0.91] : [0.12, 0.13, 0.17]) as [number, number, number],
    arcColor: [0.84, 0.47, 0.34] as [number, number, number],
    mapBrightness: isLight ? 4.2 : 5.8,
    diffuse: isLight ? 1.15 : 1.35,
  };
}

function GlobeSvgFallback({locale, label, unavailable}: {locale: Locale; label: string; unavailable: boolean}) {
  return (
    <div
      data-testid="globe-svg-fallback"
      className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-4 text-center"
    >
      <svg viewBox="0 0 240 240" className="size-4/5 max-w-[280px]" role="img" aria-label={label}>
        <defs>
          <radialGradient id="cosmew-globe-grad" cx="42%" cy="36%" r="65%">
            <stop offset="0%" stopColor="currentColor" stopOpacity="0.1" />
            <stop offset="100%" stopColor="currentColor" stopOpacity="0.02" />
          </radialGradient>
        </defs>
        <circle
          cx="120"
          cy="120"
          r="94"
          fill="url(#cosmew-globe-grad)"
          stroke="currentColor"
          strokeOpacity="0.22"
          strokeWidth="1.5"
        />
        <ellipse
          cx="120"
          cy="120"
          rx="94"
          ry="34"
          fill="none"
          stroke="currentColor"
          strokeOpacity="0.14"
          strokeWidth="1"
        />
        <ellipse
          cx="120"
          cy="120"
          rx="48"
          ry="94"
          fill="none"
          stroke="currentColor"
          strokeOpacity="0.14"
          strokeWidth="1"
        />
        <line x1="26" y1="120" x2="214" y2="120" stroke="currentColor" strokeOpacity="0.12" strokeWidth="1" />
        <line x1="120" y1="26" x2="120" y2="214" stroke="currentColor" strokeOpacity="0.12" strokeWidth="1" />

        {/* Arcs from Vietnam hub to global distribution nodes */}
        <path d="M138 124 Q146 138 140 144" fill="none" stroke="#d77757" strokeOpacity="0.8" strokeWidth="1.4" />
        <path d="M138 124 Q162 96 174 96" fill="none" stroke="#d77757" strokeOpacity="0.8" strokeWidth="1.4" />
        <path d="M138 124 Q102 68 82 78" fill="none" stroke="#d77757" strokeOpacity="0.7" strokeWidth="1.4" />
        <path d="M138 124 Q112 72 96 76" fill="none" stroke="#d77757" strokeOpacity="0.7" strokeWidth="1.4" />
        <path d="M138 124 Q88 94 52 94" fill="none" stroke="#d77757" strokeOpacity="0.65" strokeWidth="1.4" />
        <path d="M138 124 Q168 148 180 164" fill="none" stroke="#d77757" strokeOpacity="0.75" strokeWidth="1.4" />

        {/* Vietnam hub */}
        <circle cx="138" cy="124" r="5" fill="#d77757" />
        <circle cx="138" cy="124" r="9" fill="none" stroke="#d77757" strokeOpacity="0.45" strokeWidth="1.2" />

        {/* Global hubs */}
        <circle cx="140" cy="144" r="3" fill="#d77757" />
        <circle cx="174" cy="96" r="3" fill="#d77757" />
        <circle cx="82" cy="78" r="3" fill="#d77757" />
        <circle cx="96" cy="76" r="3" fill="#d77757" />
        <circle cx="52" cy="94" r="3" fill="#d77757" />
        <circle cx="180" cy="164" r="3" fill="#d77757" />
      </svg>
      {unavailable && (
        <span className="font-mono text-[10.5px] text-muted-foreground">
          {locale === 'vi' ? 'Bản đồ 2D (WebGL không khả dụng)' : '2D map fallback (WebGL unavailable)'}
        </span>
      )}
    </div>
  );
}

export function GlobalGlobeCard({locale}: GlobalGlobeCardProps) {
  const t = TRANSLATIONS[locale];
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasHostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const [hasEnteredNearViewport, setHasEnteredNearViewport] = useState(false);
  const [isInViewport, setIsInViewport] = useState(false);
  const [isTabVisible, setIsTabVisible] = useState(true);
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);
  const [globeReady, setGlobeReady] = useState(false);
  const [globeFailed, setGlobeFailed] = useState(false);
  const [contextLost, setContextLost] = useState(false);

  const playbackRef = useRef({isInViewport, isTabVisible, prefersReducedMotion});
  playbackRef.current = {isInViewport, isTabVisible, prefersReducedMotion};

  const syncSpinRef = useRef<(() => void) | null>(null);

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
    const wrap = wrapRef.current;
    if (!wrap) return;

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
    preloadObserver.observe(wrap);

    const visibilityObserver = new IntersectionObserver(
      entries => {
        const entry = entries[0];
        if (entry) {
          setIsInViewport(entry.isIntersecting);
        }
      },
      {threshold: 0.01},
    );
    visibilityObserver.observe(wrap);

    return () => {
      preloadObserver.disconnect();
      visibilityObserver.disconnect();
    };
  }, []);

  useEffect(() => {
    if (!hasEnteredNearViewport || globeFailed) return;

    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    const canvasHost = canvasHostRef.current;
    if (!canvas || !wrap || !canvasHost) return;

    if (!supportsWebGL()) {
      setGlobeFailed(true);
      return;
    }

    let cancelled = false;
    let disposed = false;
    let isContextLost = false;
    let globe: Globe | null = null;
    let rafId = 0;

    let size = Math.max(240, Math.floor(wrap.getBoundingClientRect().width || 380));
    let phi = 1.9;
    let theta = 0.24;
    let dragging = false;
    let lastX = 0;
    let lastY = 0;

    const stopSpin = () => {
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    const shouldSpin = () => {
      const state = playbackRef.current;
      return !disposed && !isContextLost && state.isInViewport && state.isTabVisible && !state.prefersReducedMotion;
    };

    const tick = () => {
      rafId = 0;
      if (!shouldSpin() || !globe) return;
      if (!dragging) {
        phi += 0.0035;
        globe.update({phi, theta});
      }
      if (shouldSpin()) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const syncSpin = () => {
      if (shouldSpin()) {
        if (rafId === 0) {
          rafId = window.requestAnimationFrame(tick);
        }
      } else {
        stopSpin();
      }
    };
    syncSpinRef.current = syncSpin;

    const onDown = (event: PointerEvent) => {
      if (disposed || isContextLost) return;
      dragging = true;
      lastX = event.clientX;
      lastY = event.clientY;
      try {
        wrap.setPointerCapture(event.pointerId);
      } catch {
        // Ignore pointer capture errors on synthetic events.
      }
    };

    const onMove = (event: PointerEvent) => {
      if (!dragging || disposed || isContextLost || !globe) return;
      phi += (event.clientX - lastX) * 0.008;
      theta = Math.max(-0.85, Math.min(0.85, theta + (event.clientY - lastY) * 0.006));
      lastX = event.clientX;
      lastY = event.clientY;
      globe.update({phi, theta});
    };

    const onUp = (event: PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      try {
        wrap.releasePointerCapture(event.pointerId);
      } catch {
        // Ignore release errors when pointer capture already ended.
      }
    };

    const onWebglContextLost = (event: Event) => {
      event.preventDefault();
      isContextLost = true;
      dragging = false;
      stopSpin();
      if (!cancelled) {
        setContextLost(true);
      }
    };

    const onWebglContextRestored = () => {
      if (disposed || !globe) return;
      isContextLost = false;
      if (!cancelled) {
        setContextLost(false);
      }
      globe.update({phi, theta, width: size, height: size, ...getGlobePalette()});
      syncSpin();
    };

    let themeObserver: MutationObserver | null = null;
    let resizeObserver: ResizeObserver | null = null;

    void (async () => {
      try {
        const {default: createGlobe} = await import('cobe');
        if (cancelled) return;

        const initial = getGlobePalette();
        const instance = createGlobe(canvas, {
          width: size,
          height: size,
          phi,
          theta,
          mapSamples: 14000,
          mapBrightness: initial.mapBrightness,
          baseColor: initial.baseColor,
          markerColor: initial.markerColor,
          glowColor: initial.glowColor,
          arcColor: initial.arcColor,
          arcWidth: 0.75,
          arcHeight: 0.25,
          diffuse: initial.diffuse,
          devicePixelRatio: Math.min(window.devicePixelRatio || 1, 2),
          dark: initial.dark,
          markers: [
            {location: VN_HUB, size: 0.08, id: 'vn'},
            ...GLOBAL_HUBS.map((location, index) => ({location, size: 0.045, id: `hub-${index}`})),
          ],
          arcs: GLOBAL_HUBS.map((to, index) => ({from: VN_HUB, to, id: `arc-${index}`})),
        });

        // Verify cobe actually attached its WebGL wrapper instead of returning a silent noop fallback.
        if (canvas.parentElement === canvasHost) {
          instance.destroy();
          if (!cancelled) setGlobeFailed(true);
          return;
        }

        if (cancelled) {
          instance.destroy();
          return;
        }

        globe = instance;

        wrap.addEventListener('pointerdown', onDown);
        wrap.addEventListener('pointermove', onMove);
        wrap.addEventListener('pointerup', onUp);
        wrap.addEventListener('pointercancel', onUp);
        canvas.addEventListener('webglcontextlost', onWebglContextLost);
        canvas.addEventListener('webglcontextrestored', onWebglContextRestored);

        themeObserver = new MutationObserver(() => {
          if (!disposed && !isContextLost) {
            globe?.update(getGlobePalette());
          }
        });
        themeObserver.observe(document.documentElement, {attributes: true, attributeFilter: ['data-theme']});

        resizeObserver = new ResizeObserver(entries => {
          const nextWidth = Math.floor(entries[0]?.contentRect.width ?? 0);
          if (nextWidth > 120 && Math.abs(nextWidth - size) > 8) {
            size = nextWidth;
            if (!disposed && !isContextLost) {
              globe?.update({width: size, height: size});
            }
          }
        });
        resizeObserver.observe(wrap);

        setGlobeReady(true);
        syncSpin();
      } catch {
        if (!cancelled) {
          setGlobeFailed(true);
        }
      }
    })();

    return () => {
      cancelled = true;
      disposed = true;
      syncSpinRef.current = null;
      stopSpin();
      wrap.removeEventListener('pointerdown', onDown);
      wrap.removeEventListener('pointermove', onMove);
      wrap.removeEventListener('pointerup', onUp);
      wrap.removeEventListener('pointercancel', onUp);
      canvas.removeEventListener('webglcontextlost', onWebglContextLost);
      canvas.removeEventListener('webglcontextrestored', onWebglContextRestored);
      resizeObserver?.disconnect();
      themeObserver?.disconnect();
      globe?.destroy();
      globe = null;
      if (canvas.parentElement && canvas.parentElement !== canvasHost) {
        const injectedWrapper = canvas.parentElement;
        canvasHost.appendChild(canvas);
        if (injectedWrapper.parentElement === canvasHost && injectedWrapper.childNodes.length === 0) {
          injectedWrapper.remove();
        }
      }
      setGlobeReady(false);
    };
  }, [hasEnteredNearViewport, globeFailed]);

  useEffect(() => {
    if (globeReady) {
      syncSpinRef.current?.();
    }
  }, [isInViewport, isTabVisible, prefersReducedMotion, globeReady]);

  const showGlobeCanvas = globeReady && !globeFailed && !contextLost;

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1.15fr_0.85fr]">
      <Card className="rounded-2xl border border-border bg-card p-7 shadow-none sm:p-9">
        <p className="mb-3 font-mono text-[11.5px] font-semibold tracking-[0.12em] text-primary uppercase">
          {t.globalSection.eyebrow}
        </p>
        <h2 className="mb-3 font-display text-2xl font-bold tracking-tight text-foreground sm:text-4xl">
          {t.globalSection.heading}
        </h2>
        <p className="mb-7 max-w-2xl text-[15px] leading-relaxed text-muted-foreground">{t.globalSection.lead}</p>

        <div className="space-y-2.5">
          {t.globalSection.targets.map(target => (
            <div
              key={target.pkg}
              className="grid grid-cols-1 items-center gap-2 rounded-xl border border-border bg-background px-4 py-3 text-sm transition-colors hover:border-primary/40 sm:grid-cols-[1.3fr_1fr_auto]"
            >
              <span className="inline-flex items-center gap-2.5 font-mono text-xs font-semibold text-foreground">
                {target.pkg.includes('darwin') ? (
                  <Cpu className="size-4 text-primary" />
                ) : target.pkg.includes('windows') ? (
                  <Terminal className="size-4 text-primary" />
                ) : (
                  <GlobeIcon className="size-4 text-primary" />
                )}
                <span>{target.pkg}</span>
              </span>
              <span className="text-xs text-muted-foreground">{target.arch}</span>
              <Badge
                variant="outline"
                className="w-fit rounded-full border-border bg-secondary px-3 font-mono text-[11px] text-foreground"
              >
                {target.runner}
              </Badge>
            </div>
          ))}
        </div>

        <div className="mt-6 inline-flex items-center gap-2 rounded-full border border-border bg-background px-4 py-2 font-mono text-xs text-muted-foreground">
          <ShieldCheck className="size-4 text-primary" />
          <span>{t.globalSection.provenanceNote}</span>
        </div>
      </Card>

      <Card className="flex flex-col items-center justify-center rounded-2xl border border-border bg-card p-7 shadow-none sm:p-9">
        <div
          ref={wrapRef}
          className={
            showGlobeCanvas
              ? 'relative aspect-square w-full max-w-[380px] cursor-grab touch-none active:cursor-grabbing'
              : 'relative aspect-square w-full max-w-[380px]'
          }
        >
          {!globeFailed && (
            <div
              ref={canvasHostRef}
              className={showGlobeCanvas ? 'size-full' : 'pointer-events-none invisible size-full opacity-0'}
            >
              <canvas ref={canvasRef} className="block size-full" aria-label={t.globalSection.globeHint} />
            </div>
          )}
          {!showGlobeCanvas && (
            <GlobeSvgFallback
              locale={locale}
              label={t.globalSection.globeHint}
              unavailable={globeFailed || contextLost}
            />
          )}
        </div>
        <div className="mt-4 inline-flex items-center gap-2 rounded-full border border-border bg-background px-4 py-1.5 text-center font-mono text-[11px] tracking-wider text-muted-foreground">
          <span className="size-2 rounded-full bg-primary" aria-hidden="true" />
          <span>{t.globalSection.globeHint}</span>
        </div>
      </Card>
    </div>
  );
}
