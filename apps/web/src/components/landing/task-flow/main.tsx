import {useEffect, useRef, useState} from 'react';
import {Compass, Pause, Play, RotateCcw, ShieldCheck, Terminal} from 'lucide-react';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import {LONG_TASK_STAGES, SECURITY_PIPELINE_STEPS} from '@/lib/cosmew-theme';
import {TRANSLATIONS} from '@/lib/i18n';
import {STAGE_VISUAL_META} from './node-specs';
import {TaskFlowThreeCanvas} from './TaskFlowThreeCanvas';
import type {TaskFlowThreeSectionProps} from './types';
import {useVisibilityState} from './use-visibility-state';

export function TaskFlowThreeSection({locale}: TaskFlowThreeSectionProps) {
  const t = TRANSLATIONS[locale];
  const sectionRef = useRef<HTMLDivElement>(null);
  const [activeStageIndex, setActiveStageIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const {isInViewport, isTabVisible, prefersReducedMotion} = useVisibilityState(sectionRef);
  const [resetTrigger, setResetTrigger] = useState(0);
  const [inspectGuardrailId, setInspectGuardrailId] = useState(SECURITY_PIPELINE_STEPS[0]!.id);

  const effectivePlaying = isPlaying && !prefersReducedMotion;
  const canAutoAdvance = effectivePlaying && isInViewport && isTabVisible;

  useEffect(() => {
    if (!canAutoAdvance) return;
    const timer = window.setInterval(() => {
      setActiveStageIndex(prev => (prev + 1) % LONG_TASK_STAGES.length);
    }, 2800);
    return () => window.clearInterval(timer);
  }, [canAutoAdvance]);

  const currentStage = LONG_TASK_STAGES[activeStageIndex] ?? LONG_TASK_STAGES[0]!;
  const activeGuardrail =
    SECURITY_PIPELINE_STEPS.find(step => step.id === inspectGuardrailId) ?? SECURITY_PIPELINE_STEPS[0]!;

  const handleSelectStage = (stageIndex: number) => {
    setActiveStageIndex(stageIndex);
    setIsPlaying(false);
  };

  const handleReplay = () => {
    setActiveStageIndex(0);
    setIsPlaying(!prefersReducedMotion);
  };

  return (
    <div ref={sectionRef} className="space-y-5">
      <Card className="relative gap-0 overflow-hidden rounded-2xl border border-border bg-card/95 py-0 shadow-[0_18px_48px_-24px_rgba(20,22,26,0.14)] ring-1 ring-black/[0.03] ring-inset dark:bg-[#0e1117] dark:shadow-[0_24px_64px_-28px_rgba(0,0,0,0.75)] dark:ring-white/[0.05]">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-primary/55 to-transparent"
        />
        {/* Top HUD Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-secondary/65 px-5 py-3.5 backdrop-blur-xs dark:bg-[#131722]/90">
          <div className="flex flex-wrap items-center gap-2.5 font-mono text-xs">
            <span className="size-2 rounded-full bg-primary shadow-[0_0_8px_var(--primary)]" aria-hidden="true" />
            <span className="font-semibold tracking-wider text-foreground">{t.securitySection.liveBadge}</span>
            <Badge variant="outline" className="rounded-full border-border bg-background/90 px-2.5 py-0.5 text-[11px]">
              {currentStage.elapsed}
            </Badge>
            <Badge
              variant="outline"
              className="rounded-full border-primary/40 bg-primary/12 px-2.5 py-0.5 text-[11px] text-primary"
            >
              {currentStage.eventTag}
            </Badge>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={prefersReducedMotion}
              aria-pressed={effectivePlaying}
              aria-label={
                effectivePlaying
                  ? locale === 'vi'
                    ? 'Tạm dừng tự động chạy các giai đoạn'
                    : 'Pause stage auto-play'
                  : locale === 'vi'
                    ? 'Tự động chạy các giai đoạn'
                    : 'Auto-play stages'
              }
              onClick={() => setIsPlaying(p => !p)}
              className="h-7 min-h-7 min-w-7 rounded-full bg-background px-3 font-mono text-xs shadow-none"
            >
              {effectivePlaying ? <Pause className="size-3 text-primary" /> : <Play className="size-3 text-primary" />}
              <span>{effectivePlaying ? t.securitySection.autoPlayLabel : t.securitySection.pausedLabel}</span>
            </Button>

            <Button
              type="button"
              variant="outline"
              size="xs"
              aria-label={locale === 'vi' ? 'Chạy lại từ giai đoạn đầu tiên' : 'Replay workflow from stage one'}
              onClick={handleReplay}
              className="h-7 min-h-7 min-w-7 rounded-full bg-background px-3 font-mono text-xs shadow-none"
            >
              <RotateCcw className="size-3" />
              <span>{t.securitySection.replayLabel}</span>
            </Button>

            <Button
              type="button"
              variant="outline"
              size="xs"
              aria-label={locale === 'vi' ? 'Đặt lại góc nhìn và thu phóng 3D' : 'Reset 3D camera view and zoom'}
              onClick={() => setResetTrigger(n => n + 1)}
              className="h-7 min-h-7 min-w-7 rounded-full bg-background px-3 font-mono text-xs shadow-none"
            >
              <Compass className="size-3" />
              <span>{t.securitySection.resetViewLabel}</span>
            </Button>
          </div>
        </div>

        {/* 3D WebGL Scene */}
        <TaskFlowThreeCanvas
          locale={locale}
          activeStageIndex={activeStageIndex}
          onSelectStage={handleSelectStage}
          resetTrigger={resetTrigger}
          orbitHint={t.securitySection.orbitHint}
        />

        {/* Interactive Visual Legend: Geometry + Color Key */}
        <div
          className="flex flex-wrap items-center gap-2 border-t border-border bg-background/75 px-5 py-2.5 font-mono text-[11px]"
          data-testid="three-visual-legend"
        >
          {STAGE_VISUAL_META.map(meta => {
            const isActive = activeStageIndex === meta.stageIndex;
            return (
              <button
                key={meta.stageIndex}
                type="button"
                data-testid={`legend-chip-${meta.stageIndex}`}
                onClick={() => handleSelectStage(meta.stageIndex)}
                className={
                  isActive
                    ? `inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-foreground transition-colors ${meta.activeCardClass}`
                    : 'inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-border bg-card px-2.5 py-1 text-muted-foreground transition-colors hover:border-foreground/35 hover:text-foreground'
                }
              >
                <span className="inline-flex items-center gap-0.5" aria-hidden="true">
                  {meta.dots.map((dotClass, dotIdx) => (
                    <span key={dotIdx} className={`size-2 rounded-full ${dotClass}`} />
                  ))}
                </span>
                <span aria-hidden="true" className="text-[10px] opacity-85">
                  {meta.glyph}
                </span>
                <span className={isActive ? 'font-semibold text-foreground' : 'font-medium'}>
                  {meta.legendLabel[locale]}
                </span>
              </button>
            );
          })}
        </div>

        {/* Live Event Log Strip */}
        <div className="flex items-center gap-2.5 border-t border-border bg-secondary/35 px-5 py-2.5 font-mono text-xs text-muted-foreground">
          <Terminal className="size-3.5 shrink-0 text-primary" />
          <code className="truncate text-foreground">{currentStage.terminalLog}</code>
        </div>

        {/* Interactive 6-Phase Timeline */}
        <div className="grid grid-cols-2 gap-2.5 border-t border-border bg-background/50 p-4 sm:grid-cols-3 lg:grid-cols-6">
          {LONG_TASK_STAGES.map((stage, index) => {
            const isActive = index === activeStageIndex;
            const isPast = index < activeStageIndex;
            const meta = STAGE_VISUAL_META[index] ?? STAGE_VISUAL_META[0]!;
            return (
              <button
                key={stage.id}
                type="button"
                onClick={() => handleSelectStage(index)}
                className={
                  isActive
                    ? `flex cursor-pointer flex-col items-start gap-1 rounded-xl border px-3.5 py-2.5 text-left font-mono transition-colors ${meta.activeCardClass}`
                    : isPast
                      ? 'flex cursor-pointer flex-col items-start gap-1 rounded-xl border border-emerald-600/35 bg-card px-3.5 py-2.5 text-left font-mono transition-colors hover:border-primary/40 dark:border-emerald-400/25'
                      : 'flex cursor-pointer flex-col items-start gap-1 rounded-xl border border-border bg-card px-3.5 py-2.5 text-left font-mono transition-colors hover:border-primary/40'
                }
              >
                <div className="flex w-full items-center justify-between gap-1 text-[10.5px]">
                  <span className={isActive ? meta.activeCodeClass : 'text-muted-foreground'}>
                    {stage.code} · {stage.elapsed}
                  </span>
                  <span className="inline-flex items-center gap-0.5" aria-hidden="true">
                    {meta.dots.map((dotClass, dotIdx) => (
                      <span
                        key={dotIdx}
                        className={`size-1.5 rounded-full ${dotClass} ${isActive || isPast ? 'opacity-100' : 'opacity-65'}`}
                      />
                    ))}
                  </span>
                </div>
                <span className="text-xs font-semibold text-foreground">{stage.shortLabel[locale]}</span>
              </button>
            );
          })}
        </div>
      </Card>

      {/* Active Phase Narrative + ToolDispatcher 6 Guardrails */}
      <Card className="gap-0 rounded-2xl border border-border bg-card/95 p-6 shadow-[0_12px_36px_-24px_rgba(20,22,26,0.12)] ring-1 ring-black/[0.03] ring-inset sm:p-7 dark:bg-[#0e1117] dark:shadow-[0_20px_52px_-28px_rgba(0,0,0,0.65)] dark:ring-white/[0.05]">
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1.05fr_1.25fr]">
          <div>
            <p className="mb-2 font-mono text-[11px] font-semibold tracking-wider text-primary uppercase">
              {currentStage.code} // {currentStage.elapsed} · {currentStage.eventTag}
            </p>
            <h3 className="mb-2.5 font-display text-xl font-bold text-foreground">{currentStage.title[locale]}</h3>
            <p className="text-sm leading-relaxed text-muted-foreground">{currentStage.detail[locale]}</p>
          </div>

          <div className="rounded-xl border border-border bg-background/70 p-4 sm:p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 font-mono text-[11px] font-semibold tracking-wider text-foreground uppercase">
                <ShieldCheck className="size-3.5 text-primary" />
                <span>{t.securitySection.dispatcherSubheading}</span>
              </span>
              <span className="font-mono text-[10.5px] text-muted-foreground">{t.securitySection.stepPrompt}</span>
            </div>

            <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
              {SECURITY_PIPELINE_STEPS.map(step => {
                const selected = step.id === activeGuardrail.id;
                return (
                  <button
                    key={step.id}
                    type="button"
                    onClick={() => setInspectGuardrailId(step.id)}
                    className={
                      selected
                        ? 'cursor-pointer rounded-lg border border-primary bg-primary/10 px-2.5 py-2 text-left font-mono text-[11px] text-foreground transition-colors'
                        : 'cursor-pointer rounded-lg border border-border bg-card px-2.5 py-2 text-left font-mono text-[11px] text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground'
                    }
                  >
                    <span className="mr-1.5 text-primary">{step.code}</span>
                    <span className="font-medium">{step.title[locale]}</span>
                  </button>
                );
              })}
            </div>

            <div className="border-t border-border pt-3">
              <p className="mb-1 font-mono text-xs font-semibold text-primary">
                {activeGuardrail.code} · {activeGuardrail.title[locale]}
              </p>
              <p className="text-xs leading-relaxed text-muted-foreground">{activeGuardrail.detail[locale]}</p>
            </div>
          </div>
        </div>
      </Card>
    </div>
  );
}
