import {AnimatePresence, MotionConfig, motion} from 'motion/react';
import {Toaster} from 'sonner';
import {Card} from '@/components/ui/card';
import {DEFAULT_POLICY_DIFF} from '@/lib/tui-scenarios';
import type {TuiShowcaseSectionProps} from './types';
import {useTuiShowcase} from './use-tui-showcase';
import {HistorySearchPanel} from './views/HistorySearchPanel';
import {McpScenePanel} from './views/McpScenePanel';
import {SessionScenePanel} from './views/SessionScenePanel';
import {ExternalControlBar, TerminalContextBar, TerminalMascotHeader} from './views/ShowcaseHeader';
import {TasksScenePanel} from './views/TasksScenePanel';
import {TuiCommandPalette} from './views/TuiCommandPalette';
import {WebSearchOverlay} from './views/WebSearchOverlay';

export function TuiShowcaseSection({locale}: TuiShowcaseSectionProps) {
  const isVi = locale === 'vi';
  const ctrl = useTuiShowcase(locale);

  const latestDiff = [...ctrl.runtime.entries].reverse().find(e => e.kind === 'diff');
  const diffStats =
    latestDiff && latestDiff.kind === 'diff'
      ? {added: latestDiff.added.length, removed: latestDiff.removed.length}
      : {added: DEFAULT_POLICY_DIFF.added.length, removed: DEFAULT_POLICY_DIFF.removed.length};

  return (
    <MotionConfig reducedMotion="user">
      <div ref={ctrl.showcaseRef} data-tui-showcase tabIndex={-1} className="focus:outline-none">
        {/* Thanh chuyển kịch bản, bảng lệnh Alt+K & chọn theme nằm BÊN NGOÀI terminal */}
        <ExternalControlBar
          locale={locale}
          scene={ctrl.scene}
          themeId={ctrl.themeId}
          onSelectScene={ctrl.setScene}
          onSelectTheme={ctrl.setThemeId}
          onOpenPalette={() => ctrl.setPaletteOpen(true)}
          onResetAll={ctrl.actions.handleResetAll}
        />

        {/* Khung cửa sổ TUI sát thực tế Cosmew v0.5.4 */}
        <Card
          style={ctrl.tuiStyle}
          className="relative gap-0 overflow-hidden rounded-2xl border border-border bg-(--tui-bg) py-0 font-mono text-(--tui-fg) shadow-[0_8px_24px_-12px_rgba(20,22,26,0.1)] dark:shadow-[0_14px_34px_-16px_rgba(0,0,0,0.45)]"
        >
          <TerminalContextBar
            locale={locale}
            diffOpen={ctrl.runtime.diffOpen}
            addedCount={diffStats.added}
            removedCount={diffStats.removed}
            onToggleDiff={ctrl.actions.toggleDiff}
          />

          {ctrl.scene === 'session' || ctrl.scene === 'history' ? (
            <TerminalMascotHeader
              locale={locale}
              mascotPixels={ctrl.mascotPixels}
              runtime={ctrl.runtime}
              onCycleModel={ctrl.actions.cycleModel}
              onCycleEffort={ctrl.actions.cycleEffort}
              onToggleSandbox={() => ctrl.actions.submitInput('/sandbox')}
              onRunQuickCommand={ctrl.actions.submitInput}
            />
          ) : null}

          <AnimatePresence initial={false} mode="wait">
            <motion.div
              key={ctrl.scene}
              initial={{opacity: 0, y: 4}}
              animate={{opacity: 1, y: 0}}
              exit={{opacity: 0, y: -3}}
              transition={{duration: 0.14}}
            >
              {ctrl.scene === 'session' ? (
                <SessionScenePanel
                  locale={locale}
                  runtime={ctrl.runtime}
                  activeMode={ctrl.activeMode}
                  themeMode={ctrl.activeTheme.mode}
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
                  onToggleDiff={ctrl.actions.toggleDiff}
                  onPromptChange={ctrl.setPromptInput}
                  onPromptFocus={ctrl.keyboard.handlePromptFocus}
                  onPromptBlur={ctrl.keyboard.handlePromptBlur}
                  onPromptKeyDown={ctrl.keyboard.handlePromptKeyDown}
                  onSubmitPrompt={ctrl.actions.submitInput}
                  onPickCompletion={ctrl.keyboard.pickCompletion}
                  onClickQuickChip={ctrl.keyboard.handleClickQuickChip}
                />
              ) : null}

              {ctrl.scene === 'search' ? (
                <WebSearchOverlay
                  locale={locale}
                  webSearch={ctrl.runtime.webSearch}
                  onSelectPreference={ctrl.actions.selectWebSearchPreference}
                  onSaveKey={ctrl.actions.saveWebSearchKey}
                  onDeleteKey={ctrl.actions.deleteWebSearchKey}
                  onTestProvider={ctrl.actions.testWebSearchProvider}
                  onClose={() => ctrl.setScene('session')}
                />
              ) : null}

              {ctrl.scene === 'history' ? (
                <HistorySearchPanel
                  locale={locale}
                  items={ctrl.runtime.historyItems}
                  onAccept={ctrl.acceptHistoryText}
                  onCancel={() => ctrl.setScene('session')}
                />
              ) : null}

              {ctrl.scene === 'tasks' ? (
                <div className="p-4">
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
                </div>
              ) : null}

              {ctrl.scene === 'mcp' ? (
                <div className="p-4">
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
                </div>
              ) : null}
            </motion.div>
          </AnimatePresence>

          {/* Footer 2 dòng chuẩn Cosmew TUI thật (turn-finished-120x40.txt) */}
          <div className="border-t border-(--tui-border) bg-(--tui-panel) px-4 py-2 text-[11px] text-(--tui-muted)">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[10.5px] opacity-85">
              <span>{isVi ? 'enter gửi' : 'enter send'}</span>
              <span>·</span>
              <span>{isVi ? 'shift+tab quyền' : 'shift+tab permissions'}</span>
              <span>·</span>
              <button
                type="button"
                onClick={() => ctrl.setPaletteOpen(true)}
                className="cursor-pointer hover:text-(--tui-fg)"
              >
                {isVi ? 'alt+k bảng lệnh' : 'alt+k palette'}
              </button>
              <span>·</span>
              <button
                type="button"
                onClick={() => ctrl.setScene('history')}
                className="cursor-pointer hover:text-(--tui-fg)"
              >
                {isVi ? 'ctrl+r lịch sử' : 'ctrl+r history'}
              </button>
              <span>·</span>
              <button
                type="button"
                data-testid="tui-ctrl-o-btn"
                onClick={ctrl.actions.toggleDetails}
                className={`cursor-pointer ${ctrl.runtime.detailsOpen ? 'text-(--tui-info)' : 'hover:text-(--tui-fg)'}`}
              >
                {isVi ? 'ctrl+o chi tiết' : 'ctrl+o details'}
              </button>
              <span>·</span>
              <button
                type="button"
                data-testid="tui-ctrl-b-btn"
                onClick={ctrl.actions.spawnBackgroundShell}
                className="cursor-pointer hover:text-(--tui-fg)"
              >
                {isVi ? 'ctrl+b chạy nền' : 'ctrl+b background'}
              </button>
            </div>

            <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-testid="tui-mode-btn"
                  onClick={ctrl.actions.cyclePermissionMode}
                  className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-(--tui-mode) hover:underline"
                >
                  <span>⏸</span>
                  <span>{ctrl.activeMode.id}</span>
                </button>
                <span>·</span>
                <span className="text-(--tui-fg)">{ctrl.runtime.modelId}</span>
                <span>·</span>
                <span>{ctrl.runtime.sandboxEnabled ? 'sandbox on' : 'sandbox off'}</span>
                {ctrl.runtime.sessionGrants.length > 0 ? (
                  <>
                    <span>·</span>
                    <span className="text-(--tui-diff-add)">
                      {isVi
                        ? `${ctrl.runtime.sessionGrants.length} quyền phiên`
                        : `${ctrl.runtime.sessionGrants.length} session grant`}
                    </span>
                  </>
                ) : null}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  data-testid="tui-help-btn"
                  onClick={() => {
                    ctrl.setScene('session');
                    ctrl.actions.submitInput('/help');
                  }}
                  className="cursor-pointer hover:text-(--tui-fg)"
                >
                  ? help
                </button>
                <span>·</span>
                <span>fullscreen</span>
              </div>
            </div>
          </div>
        </Card>

        <TuiCommandPalette
          locale={locale}
          open={ctrl.paletteOpen}
          onOpenChange={ctrl.setPaletteOpen}
          onRunCommand={ctrl.runPaletteCommand}
          onSelectScene={ctrl.setScene}
          onCycleMode={ctrl.actions.cyclePermissionMode}
          onToggleDiff={ctrl.actions.toggleDiff}
        />
        <Toaster containerAriaLabel={isVi ? 'Thông báo mô phỏng' : 'Demo notifications'} />
      </div>
    </MotionConfig>
  );
}
