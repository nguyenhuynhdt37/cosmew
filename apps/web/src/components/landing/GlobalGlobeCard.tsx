import {useEffect, useRef} from 'react';
import createGlobe from 'cobe';
import {Cpu, Globe, ShieldCheck, Terminal} from 'lucide-react';
import {Badge} from '@/components/ui/badge';
import {Card} from '@/components/ui/card';
import {TRANSLATIONS} from '@/lib/i18n';
import type {Locale} from '@/lib/site-config';

interface GlobalGlobeCardProps {
  locale: Locale;
}

export function GlobalGlobeCard({locale}: GlobalGlobeCardProps) {
  const t = TRANSLATIONS[locale];
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;

    let size = Math.max(240, Math.floor(wrap.getBoundingClientRect().width || 380));
    let phi = 1.9;
    let theta = 0.24;
    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    let rafId = 0;

    const palette = () => {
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
    };

    const vnHub: [number, number] = [10.8231, 106.6297];
    const hubs: [number, number][] = [
      [1.3521, 103.8198],
      [35.6762, 139.6503],
      [51.5072, -0.1276],
      [52.52, 13.405],
      [37.7749, -122.4194],
      [-33.8688, 151.2093],
    ];

    const initial = palette();
    const globe = createGlobe(canvas, {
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
        {location: vnHub, size: 0.08, id: 'vn'},
        ...hubs.map((location, index) => ({location, size: 0.045, id: `hub-${index}`})),
      ],
      arcs: hubs.map((to, index) => ({from: vnHub, to, id: `arc-${index}`})),
    });

    const onDown = (event: PointerEvent) => {
      dragging = true;
      lastX = event.clientX;
      lastY = event.clientY;
      wrap.setPointerCapture(event.pointerId);
    };
    const onMove = (event: PointerEvent) => {
      if (!dragging) return;
      phi += (event.clientX - lastX) * 0.008;
      theta = Math.max(-0.85, Math.min(0.85, theta + (event.clientY - lastY) * 0.006));
      lastX = event.clientX;
      lastY = event.clientY;
      globe.update({phi, theta});
    };
    const onUp = () => {
      dragging = false;
    };

    wrap.addEventListener('pointerdown', onDown);
    wrap.addEventListener('pointermove', onMove);
    wrap.addEventListener('pointerup', onUp);
    wrap.addEventListener('pointercancel', onUp);

    const observer = new MutationObserver(() => globe.update(palette()));
    observer.observe(document.documentElement, {attributes: true, attributeFilter: ['data-theme']});

    const ro = new ResizeObserver(entries => {
      const nextWidth = Math.floor(entries[0]?.contentRect.width ?? 0);
      if (nextWidth > 120 && Math.abs(nextWidth - size) > 8) {
        size = nextWidth;
        globe.update({width: size, height: size});
      }
    });
    ro.observe(wrap);

    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const tick = () => {
      if (!dragging && !reducedMotion && !document.hidden) {
        phi += 0.0035;
        globe.update({phi, theta});
      }
      rafId = window.requestAnimationFrame(tick);
    };
    if (!reducedMotion) rafId = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(rafId);
      wrap.removeEventListener('pointerdown', onDown);
      wrap.removeEventListener('pointermove', onMove);
      wrap.removeEventListener('pointerup', onUp);
      wrap.removeEventListener('pointercancel', onUp);
      ro.disconnect();
      observer.disconnect();
      globe.destroy();
    };
  }, []);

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
                  <Globe className="size-4 text-primary" />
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
        <div ref={wrapRef} className="aspect-square w-full max-w-[380px] cursor-grab touch-none active:cursor-grabbing">
          <canvas ref={canvasRef} className="block size-full" aria-label={t.globalSection.globeHint} />
        </div>
        <div className="mt-4 inline-flex items-center gap-2 rounded-full border border-border bg-background px-4 py-1.5 text-center font-mono text-[11px] tracking-wider text-muted-foreground">
          <span className="size-2 rounded-full bg-primary" aria-hidden="true" />
          <span>{t.globalSection.globeHint}</span>
        </div>
      </Card>
    </div>
  );
}
