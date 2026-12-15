import {RotateCcw, Shield, Star} from 'lucide-react';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {TUI_THEME_PRESETS} from '@/lib/cosmew-theme';
import {TRANSLATIONS} from '@/lib/i18n';
import {PUBLIC_CONTRACT_VERSION} from '@/lib/site-config';
import {PILL_BTN_CLS} from '../constants';
import type {ShowcaseMascotHeaderProps, ShowcaseTopBarProps} from '../types';

export function ShowcaseTopBar({
  locale,
  promptKb,
  turnCount,
  starsOn,
  themeId,
  onResetAll,
  onToggleStars,
  onSelectTheme,
}: ShowcaseTopBarProps) {
  const t = TRANSLATIONS[locale];
  const isVi = locale === 'vi';

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-(--tui-border) bg-(--tui-panel) px-5 py-3.5 text-xs">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-1.5" aria-hidden="true">
          <span className="size-2.5 rounded-full bg-red-500/80" />
          <span className="size-2.5 rounded-full bg-amber-400/80" />
          <span className="size-2.5 rounded-full bg-emerald-400/80" />
        </div>
        <span className="font-medium text-(--tui-fg)">{t.simulator.windowTitle}</span>
        <span
          data-testid="tui-telemetry"
          className="hidden border-l border-(--tui-border) pl-3 text-[11px] text-(--tui-muted) md:inline"
        >
          SQLite WAL · Keyring OK · Prompt {promptKb.toFixed(1)} KB · {turnCount} {isVi ? 'lượt' : 'turns'}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="xs"
          data-testid="tui-reset-btn"
          onClick={onResetAll}
          className={PILL_BTN_CLS}
        >
          <RotateCcw className="size-3" />
          <span>{t.simulator.replayStream}</span>
        </Button>
        <Button type="button" variant="outline" size="xs" onClick={onToggleStars} className={PILL_BTN_CLS}>
          <Star className="size-3" />
          <span>{starsOn ? t.simulator.starsOn : t.simulator.starsOff}</span>
        </Button>
        <div className="flex flex-wrap gap-1.5">
          {TUI_THEME_PRESETS.map(preset => (
            <Button
              key={preset.id}
              type="button"
              variant="outline"
              size="xs"
              onClick={() => onSelectTheme(preset.id)}
              aria-pressed={preset.id === themeId}
              className={
                preset.id === themeId
                  ? 'rounded-full border-(--tui-accent) bg-(--tui-elevated) px-3 text-(--tui-accent) shadow-none'
                  : 'rounded-full border-(--tui-border) bg-(--tui-bg) px-3 text-(--tui-muted) shadow-none hover:text-(--tui-fg)'
              }
            >
              {preset.label}
            </Button>
          ))}
        </div>
      </div>
    </div>
  );
}

export function ShowcaseMascotHeader({
  locale,
  mascotPixels,
  runtime,
  onCycleModel,
  onCycleEffort,
  onToggleSandbox,
}: ShowcaseMascotHeaderProps) {
  const isVi = locale === 'vi';

  return (
    <div className="relative z-10 flex flex-wrap items-center gap-5 border-b border-(--tui-border) pb-5">
      <svg
        viewBox="0 0 9 8"
        shapeRendering="crispEdges"
        role="img"
        aria-label={isVi ? 'Linh vật mèo ASCII Cosmew' : 'Cosmew ASCII cat mascot'}
        className="h-11 w-[50px] shrink-0 text-(--tui-accent)"
      >
        {mascotPixels.map(cell => (
          <rect key={`${cell.x}-${cell.y}`} x={cell.x} y={cell.y} width={1} height={1} fill="currentColor" />
        ))}
      </svg>

      <div className="flex min-w-0 flex-1 flex-col gap-2 sm:min-w-[240px]">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-xs font-bold tracking-[0.14em] text-(--tui-fg)">COSMEW</span>
          <Badge
            variant="outline"
            className="rounded-full border-(--tui-border) px-2.5 py-0.5 text-[11px] text-(--tui-muted)"
          >
            CONTRACT v{PUBLIC_CONTRACT_VERSION}
          </Badge>
          <button
            type="button"
            data-testid="tui-model-badge"
            onClick={onCycleModel}
            title={isVi ? 'Bấm để đổi model API' : 'Click to switch direct model API'}
            className="cursor-pointer rounded-full border border-(--tui-border) bg-(--tui-panel) px-2.5 py-0.5 text-[11px] text-(--tui-fg) transition-colors hover:border-(--tui-accent)"
          >
            model: <span className="text-(--tui-accent)">{runtime.modelId}</span>
          </button>
          <button
            type="button"
            data-testid="tui-effort-badge"
            onClick={onCycleEffort}
            title={isVi ? 'Bấm để đổi mức effort' : 'Click to cycle reasoning effort'}
            className="cursor-pointer rounded-full border border-(--tui-border) bg-(--tui-panel) px-2.5 py-0.5 text-[11px] text-(--tui-muted) transition-colors hover:border-(--tui-accent) hover:text-(--tui-fg)"
          >
            effort: <span className="text-(--tui-fg)">{runtime.effort}</span>
          </button>
          {runtime.sessionGrants.length > 0 ? (
            <Badge
              data-testid="tui-grants-badge"
              variant="outline"
              className="rounded-full border-(--tui-diff-add)/60 px-2.5 py-0.5 text-[11px] text-(--tui-diff-add)"
            >
              {isVi
                ? `quyền phiên: ${runtime.sessionGrants.length}`
                : `grants: ${runtime.sessionGrants.length} session`}
            </Badge>
          ) : null}
          {runtime.allowRules.length > 0 ? (
            <Badge
              data-testid="tui-allow-rules-badge"
              variant="outline"
              className="rounded-full border-(--tui-info)/60 px-2.5 py-0.5 text-[11px] text-(--tui-info)"
            >
              {isVi ? `luật luôn duyệt: ${runtime.allowRules.length}` : `allow rules: ${runtime.allowRules.length}`}
            </Badge>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs text-(--tui-muted)">
          <button
            type="button"
            data-testid="tui-sandbox-toggle"
            onClick={onToggleSandbox}
            className={
              runtime.sandboxEnabled
                ? 'inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-(--tui-diff-add)/70 bg-[color-mix(in_srgb,var(--tui-diff-add)_12%,transparent)] px-2.5 py-0.5 text-[11px] font-semibold text-(--tui-diff-add) transition-colors'
                : 'inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-(--tui-border) bg-(--tui-panel) px-2.5 py-0.5 text-[11px] text-(--tui-muted) transition-colors hover:border-(--tui-accent) hover:text-(--tui-fg)'
            }
          >
            <Shield className="size-3" />
            <span>
              {runtime.sandboxEnabled
                ? isVi
                  ? 'Sandbox: BẬT (Seatbelt)'
                  : 'Sandbox: ON (Seatbelt)'
                : isVi
                  ? 'Sandbox: TẮT (/sandbox)'
                  : 'Sandbox: OFF (/sandbox)'}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
