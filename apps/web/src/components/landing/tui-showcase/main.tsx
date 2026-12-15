import {Toaster} from 'sonner';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import {Tabs, TabsList, TabsTrigger} from '@/components/ui/tabs';
import type {TuiSceneId} from '@/lib/cosmew-theme';
import {TRANSLATIONS} from '@/lib/i18n';
import {STARFIELD_ASCII} from './constants';
import type {TuiShowcaseSectionProps} from './types';
import {useTuiShowcase} from './use-tui-showcase';
import {McpScenePanel} from './views/McpScenePanel';
import {SessionScenePanel} from './views/SessionScenePanel';
import {ShowcaseMascotHeader, ShowcaseTopBar} from './views/ShowcaseHeader';
import {TasksScenePanel} from './views/TasksScenePanel';

export function TuiShowcaseSection({locale}: TuiShowcaseSectionProps) {
  const t = TRANSLATIONS[locale];
  const isVi = locale === 'vi';
  const ctrl = useTuiShowcase(locale);

  return (
    <Card
      ref={ctrl.showcaseRef}
      data-tui-showcase
      tabIndex={-1}
      style={ctrl.tuiStyle}
      className="relative gap-0 overflow-hidden rounded-2xl border border-border bg-(--tui-bg) py-0 font-mono text-(--tui-fg) shadow-[0_8px_24px_-12px_rgba(20,22,26,0.08)] focus:outline-none dark:shadow-[0_14px_34px_-16px_rgba(0,0,0,0.42)]"
    >
      {/* Top window bar */}
      <ShowcaseTopBar
        locale={locale}
        promptKb={ctrl.runtime.promptKb}
        turnCount={ctrl.runtime.turnCount}
        starsOn={ctrl.starsOn}
        themeId={ctrl.themeId}
        onResetAll={ctrl.actions.handleResetAll}
        onToggleStars={ctrl.toggleStars}
        onSelectTheme={ctrl.setThemeId}
      />

      <div className="relative p-6 sm:p-7">
        {ctrl.starsOn ? (
          <pre
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-6 top-4 overflow-hidden text-[11px] leading-[1.35] whitespace-pre text-(--tui-muted) opacity-20 select-none"
          >
            {STARFIELD_ASCII}
          </pre>
        ) : null}

        {/* Mascot + Interactive Header Badges */}
        <ShowcaseMascotHeader
          locale={locale}
          mascotPixels={ctrl.mascotPixels}
          runtime={ctrl.runtime}
          onCycleModel={ctrl.actions.cycleModel}
          onCycleEffort={ctrl.actions.cycleEffort}
          onToggleSandbox={() => ctrl.actions.submitInput('/sandbox')}
        />

        {/* 3 Real Interactive Scenes */}
        <Tabs
          value={ctrl.scene}
          onValueChange={value => ctrl.setScene(value as TuiSceneId)}
          className="relative z-10 mt-5 gap-4"
        >
          <TabsList className="h-auto flex-wrap justify-start gap-2 rounded-full bg-(--tui-panel) p-1.5">
            {(['session', 'mcp', 'tasks'] as const).map(tabKey => (
              <TabsTrigger
                key={tabKey}
                value={tabKey}
                data-testid={`tui-tab-${tabKey}`}
                className="rounded-full border border-transparent px-3.5 py-1.5 font-mono text-xs text-(--tui-muted) shadow-none data-[state=active]:border-(--tui-accent) data-[state=active]:bg-(--tui-elevated) data-[state=active]:text-(--tui-fg) data-[state=active]:shadow-none"
              >
                {t.simulator.tabs[tabKey]}
              </TabsTrigger>
            ))}
          </TabsList>

          {/* TAB 1: /chat Live Transcript + Approval Gate + Prompt Composer */}
          <SessionScenePanel
            locale={locale}
            runtime={ctrl.runtime}
            activeMode={ctrl.activeMode}
            gateMessage={ctrl.gateMessage}
            isStreaming={ctrl.isStreaming}
            promptInput={ctrl.promptInput}
            showCompletions={ctrl.showCompletions}
            completions={ctrl.completions}
            selectedCompletionIdx={ctrl.selectedCompletionIdx}
            quickChips={ctrl.quickChips}
            transcriptScrollRef={ctrl.transcriptScrollRef}
            promptInputRef={ctrl.promptInputRef}
            autocompletePopupRef={ctrl.autocompletePopupRef}
            onCancelStream={ctrl.actions.cancelStream}
            onApproval={ctrl.actions.handleApproval}
            onPromptChange={ctrl.setPromptInput}
            onPromptFocus={ctrl.keyboard.handlePromptFocus}
            onPromptBlur={ctrl.keyboard.handlePromptBlur}
            onPromptKeyDown={ctrl.keyboard.handlePromptKeyDown}
            onSubmitPrompt={ctrl.actions.submitInput}
            onPickCompletion={ctrl.keyboard.pickCompletion}
            onClickQuickChip={ctrl.keyboard.handleClickQuickChip}
          />

          <McpScenePanel
            locale={locale}
            runtime={ctrl.runtime}
            mcpQuery={ctrl.mcpQuery}
            onMcpQueryChange={ctrl.setMcpQuery}
            onToggleServer={ctrl.actions.handleToggleMcpServer}
            onDoctor={ctrl.actions.handleDoctorMcpServer}
            onOAuthRefresh={ctrl.actions.handleMcpOAuthRefresh}
            onInstallRegistry={ctrl.actions.handleInstallRegistryMcp}
            onRemoveRegistry={ctrl.actions.handleRemoveRegistryMcp}
          />

          <TasksScenePanel
            locale={locale}
            tasks={ctrl.runtime.tasks}
            detailsOpen={ctrl.runtime.detailsOpen}
            selectedTaskId={ctrl.selectedTaskId}
            taskInstructInput={ctrl.taskInstructInput}
            followUpNotice={ctrl.followUpNotice}
            onSelectTask={ctrl.setSelectedTaskId}
            onSpawnSubagent={ctrl.actions.handleSpawnSubagentTask}
            onStopTask={ctrl.actions.handleStopTask}
            onInstructInputChange={ctrl.setTaskInstructInput}
            onInstructTask={ctrl.actions.handleInstructTask}
          />
        </Tabs>

        {/* Interactive Status Footer */}
        <div className="relative z-10 mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-(--tui-border) pt-4 text-[11.5px]">
          <Button
            type="button"
            variant="outline"
            size="xs"
            data-testid="tui-mode-btn"
            onClick={ctrl.actions.cyclePermissionMode}
            title={t.simulator.shiftTabHint}
            className="shrink-0 rounded-full border-(--tui-mode) bg-(--tui-panel) px-3.5 py-1.5 font-mono text-(--tui-fg) shadow-none hover:bg-(--tui-elevated)"
          >
            <span className="size-2 rounded-full bg-(--tui-mode)" />
            <span>
              mode: <strong>{ctrl.activeMode.id}</strong>
            </span>
            <span className="text-(--tui-mode)">[Shift+Tab]</span>
          </Button>

          <span className="min-w-[200px] flex-1 leading-snug text-(--tui-muted)">
            {ctrl.activeMode.summary[locale]}
          </span>

          <div className="flex flex-wrap items-center gap-2 text-[11px] text-(--tui-muted)">
            <button
              type="button"
              data-testid="tui-ctrl-o-btn"
              onClick={ctrl.actions.toggleDetails}
              className={
                ctrl.runtime.detailsOpen
                  ? 'cursor-pointer rounded border border-(--tui-info) bg-(--tui-panel) px-2 py-0.5 text-(--tui-info)'
                  : 'cursor-pointer rounded border border-transparent px-1.5 py-0.5 hover:border-(--tui-border) hover:text-(--tui-fg)'
              }
            >
              {isVi ? 'Ctrl+O chi tiết' : 'Ctrl+O details'}
            </button>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              data-testid="tui-ctrl-b-btn"
              onClick={ctrl.actions.spawnBackgroundShell}
              className="cursor-pointer rounded border border-transparent px-1.5 py-0.5 hover:border-(--tui-border) hover:text-(--tui-fg)"
            >
              {isVi ? 'Ctrl+B chạy nền' : 'Ctrl+B background'}
            </button>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              data-testid="tui-help-btn"
              onClick={() => {
                ctrl.setScene('session');
                ctrl.actions.submitInput('/help');
              }}
              className="cursor-pointer rounded border border-transparent px-1.5 py-0.5 hover:border-(--tui-border) hover:text-(--tui-fg)"
            >
              /help
            </button>
          </div>
        </div>
      </div>
      <Toaster containerAriaLabel={isVi ? 'Thông báo mô phỏng' : 'Demo notifications'} />
    </Card>
  );
}
