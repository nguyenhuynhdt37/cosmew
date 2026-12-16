import {Command as CommandIcon, Palette, RotateCcw} from 'lucide-react';
import {motion} from 'motion/react';
import {Button} from '@/components/ui/button';
import {Tabs, TabsList, TabsTrigger} from '@/components/ui/tabs';
import {TUI_THEME_PRESETS, type TuiSceneId} from '@/lib/cosmew-theme';
import {TRANSLATIONS} from '@/lib/i18n';
import {PUBLIC_RELEASE_VERSION} from '@/lib/site-config';
import type {ExternalControlBarProps, TerminalContextBarProps, TerminalMascotHeaderProps} from '../types';

const SCENES: readonly TuiSceneId[] = ['session', 'search', 'history', 'tasks', 'mcp'];

/** Thanh điều khiển demo nằm BÊN NGOÀI khung terminal để giữ trọn tính chân thực bên trong TUI. */
export function ExternalControlBar({
  locale,
  scene,
  themeId,
  onSelectScene,
  onSelectTheme,
  onOpenPalette,
  onResetAll,
}: ExternalControlBarProps) {
  const t = TRANSLATIONS[locale].simulator;

  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2.5">
      <Tabs value={scene} onValueChange={v => onSelectScene(v as TuiSceneId)}>
        <TabsList className="flex-wrap justify-start gap-1 rounded-xl border border-border bg-secondary/50 p-1 group-data-[orientation=horizontal]/tabs:h-auto">
          {SCENES.map(sceneId => {
            const active = sceneId === scene;
            return (
              <TabsTrigger
                key={sceneId}
                value={sceneId}
                data-testid={`tui-tab-${sceneId}`}
                className="relative h-7 flex-none rounded-lg border-0 px-3 font-mono text-xs text-muted-foreground shadow-none data-[state=active]:bg-transparent data-[state=active]:text-foreground data-[state=active]:shadow-none"
              >
                {active ? (
                  <motion.span
                    layoutId="tui-scene-pill"
                    transition={{type: 'spring', stiffness: 460, damping: 34}}
                    className="absolute inset-0 rounded-lg border border-border bg-background shadow-xs"
                  />
                ) : null}
                <span className="relative z-10">{t.scenarios[sceneId]}</span>
              </TabsTrigger>
            );
          })}
        </TabsList>
      </Tabs>

      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          type="button"
          variant="outline"
          size="xs"
          data-testid="tui-palette-btn"
          onClick={onOpenPalette}
          className="h-7 rounded-lg border-border bg-card px-2.5 font-mono text-[11px] text-foreground shadow-none hover:bg-secondary"
        >
          <CommandIcon className="size-3 text-primary" />
          <span>{t.paletteBtn}</span>
          <kbd className="ml-1 rounded border border-border bg-secondary px-1 text-[10px] text-muted-foreground">
            Alt+K
          </kbd>
        </Button>

        <div className="inline-flex items-center gap-1 rounded-lg border border-border bg-card p-0.5">
          <Palette className="ml-1.5 size-3 text-muted-foreground" aria-hidden="true" />
          {TUI_THEME_PRESETS.map(preset => (
            <button
              key={preset.id}
              type="button"
              onClick={() => onSelectTheme(preset.id)}
              aria-pressed={preset.id === themeId}
              className={`cursor-pointer rounded-md px-2 py-0.5 font-mono text-[10.5px] transition-colors ${
                preset.id === themeId
                  ? 'bg-secondary font-semibold text-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {preset.label.replace('COSMEW ', '').replace('GitHub ', 'GH ')}
            </button>
          ))}
        </div>

        <Button
          type="button"
          variant="outline"
          size="xs"
          data-testid="tui-reset-btn"
          onClick={onResetAll}
          className="h-7 rounded-lg border-border bg-card px-2.5 font-mono text-[11px] text-muted-foreground shadow-none hover:bg-secondary hover:text-foreground"
        >
          <RotateCcw className="size-3" />
          <span>{t.replayStream}</span>
        </Button>
      </div>
    </div>
  );
}

/** Thanh ngữ cảnh 1 dòng trên cùng sát turn-finished-120x40.txt. */
export function TerminalContextBar({
  locale,
  diffOpen,
  addedCount,
  removedCount,
  onToggleDiff,
}: TerminalContextBarProps) {
  const isVi = locale === 'vi';
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-(--tui-border) bg-(--tui-panel) px-4 py-2 text-[11.5px]">
      <div className="flex items-center gap-2.5">
        <span className="flex items-center gap-1.5" aria-hidden="true">
          <span className="size-2.5 rounded-full bg-red-500/75" />
          <span className="size-2.5 rounded-full bg-amber-400/75" />
          <span className="size-2.5 rounded-full bg-emerald-400/75" />
        </span>
        <span className="font-medium text-(--tui-fg)">{TRANSLATIONS[locale].simulator.windowTitle}</span>
      </div>

      <div className="flex items-center gap-2 text-[11px] text-(--tui-muted)">
        <button
          type="button"
          onClick={onToggleDiff}
          title={isVi ? 'Bấm để bật/tắt bảng Diff bên phải' : 'Click to toggle side Diff panel'}
          className={`inline-flex cursor-pointer items-center gap-1.5 rounded px-1.5 py-0.5 transition-colors ${
            diffOpen ? 'bg-(--tui-elevated) text-(--tui-fg)' : 'hover:bg-(--tui-elevated) hover:text-(--tui-fg)'
          }`}
        >
          <span>Δ 1 {isVi ? 'tệp' : 'file'}</span>
          <span className="text-(--tui-diff-add)">+{addedCount}</span>
          <span className="text-(--tui-diff-remove)">-{removedCount}</span>
          <span className="text-(--tui-accent)">●</span>
        </button>
        <span aria-hidden="true">·</span>
        <span>Fullscreen</span>
      </div>
    </div>
  );
}

/** Header mascot gọn 4 dòng sát turn-finished-120x40.txt. */
export function TerminalMascotHeader({
  locale,
  mascotPixels,
  runtime,
  onCycleModel,
  onCycleEffort,
  onToggleSandbox,
  onRunQuickCommand,
}: TerminalMascotHeaderProps) {
  const isVi = locale === 'vi';

  return (
    <div className="flex items-center gap-4 px-4 pt-3.5 pb-2.5 text-[11.5px] leading-[1.45]">
      <svg
        viewBox="0 0 9 8"
        shapeRendering="crispEdges"
        role="img"
        aria-label={isVi ? 'Linh vật mèo ASCII Cosmew' : 'Cosmew ASCII cat mascot'}
        className="h-12 w-[54px] shrink-0 text-(--tui-accent)"
      >
        {mascotPixels.map(cell => (
          <rect key={`${cell.x}-${cell.y}`} x={cell.x} y={cell.y} width={1} height={1} fill="currentColor" />
        ))}
      </svg>

      <div className="min-w-0 flex-1">
        <div className="font-semibold text-(--tui-fg)">Cosmew v{PUBLIC_RELEASE_VERSION}</div>
        <div className="flex flex-wrap items-center gap-1.5 text-(--tui-muted)">
          <button
            type="button"
            data-testid="tui-model-badge"
            onClick={onCycleModel}
            className="cursor-pointer text-(--tui-fg) underline decoration-(--tui-border) underline-offset-2 hover:text-(--tui-accent)"
          >
            {runtime.modelId}
          </button>
          <span>· Personal ·</span>
          <button
            type="button"
            data-testid="tui-effort-badge"
            onClick={onCycleEffort}
            className="cursor-pointer underline decoration-(--tui-border) underline-offset-2 hover:text-(--tui-fg)"
          >
            effort: {runtime.effort}
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-(--tui-muted)">
          <span>~/workspace/api-service</span>
          <span>·</span>
          <button
            type="button"
            data-testid="tui-sandbox-badge"
            onClick={onToggleSandbox}
            className={`cursor-pointer underline decoration-(--tui-border) underline-offset-2 ${
              runtime.sandboxEnabled ? 'text-(--tui-diff-add)' : 'hover:text-(--tui-fg)'
            }`}
          >
            {runtime.sandboxEnabled
              ? isVi
                ? 'sandbox đang bật (Seatbelt)'
                : 'sandbox on (Seatbelt)'
              : isVi
                ? 'sandbox tắt (mặc định)'
                : 'sandbox off (default)'}
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-(--tui-muted)">
          {(['/search', '/diff', '/tasks', '/mcp', '/help'] as const).map(cmd => (
            <button
              key={cmd}
              type="button"
              onClick={() => onRunQuickCommand(cmd)}
              className="cursor-pointer hover:text-(--tui-accent)"
            >
              {cmd}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
