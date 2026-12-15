import {CornerDownLeft} from 'lucide-react';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {TabsContent} from '@/components/ui/tabs';
import {TRANSLATIONS} from '@/lib/i18n';
import {formatAlwaysRule} from '@/lib/tui/main';
import type {SessionScenePanelProps} from '../types';
import {TranscriptEntryRow} from './TranscriptEntryRow';

export function SessionScenePanel({
  locale,
  runtime,
  activeMode,
  gateMessage,
  isStreaming,
  promptInput,
  showCompletions,
  completions,
  selectedCompletionIdx,
  quickChips,
  transcriptScrollRef,
  promptInputRef,
  autocompletePopupRef,
  onCancelStream,
  onApproval,
  onPromptChange,
  onPromptFocus,
  onPromptBlur,
  onPromptKeyDown,
  onSubmitPrompt,
  onPickCompletion,
  onClickQuickChip,
}: SessionScenePanelProps) {
  const t = TRANSLATIONS[locale];
  const isVi = locale === 'vi';

  return (
    <TabsContent value="session" className="mt-0 space-y-3">
      <div
        ref={transcriptScrollRef}
        data-testid="tui-transcript"
        className="max-h-[380px] space-y-2.5 overflow-y-auto rounded-xl border border-(--tui-border) bg-(--tui-panel) p-4 text-xs"
      >
        {runtime.entries.map(entry => (
          <TranscriptEntryRow key={entry.id} entry={entry} detailsOpen={runtime.detailsOpen} />
        ))}

        {isStreaming ? (
          <div className="flex items-center justify-between gap-2 pt-1 text-[11px] text-(--tui-accent)">
            <span>
              ⠋{' '}
              {isVi
                ? `Đang luồng phản hồi từ ${runtime.modelId} qua ToolDispatcher...`
                : `Streaming ${runtime.modelId} through ToolDispatcher...`}
            </span>
            <button
              type="button"
              onClick={onCancelStream}
              className="cursor-pointer rounded border border-(--tui-border) px-2 py-0.5 text-[10.5px] text-(--tui-muted) hover:text-(--tui-fg)"
            >
              {isVi ? '[Esc] Dừng' : '[Esc] Stop'}
            </button>
          </div>
        ) : null}
      </div>

      {runtime.pendingApproval ? (
        <div
          data-testid="tui-approval-gate"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-(--tui-mode) bg-(--tui-panel) px-4 py-3 text-xs"
        >
          <div className="flex flex-wrap items-center gap-2.5">
            <Badge
              variant="outline"
              className="rounded-full border-(--tui-mode) px-2.5 py-0.5 font-mono text-[11px] font-bold text-(--tui-mode)"
            >
              {activeMode.badge}
            </Badge>
            <span>{gateMessage}</span>
          </div>
          <div className="flex flex-wrap gap-2">
            {(
              [
                {action: 'once', testId: 'tui-approve-once', label: t.simulator.allowOnceBtn},
                {action: 'session', testId: 'tui-approve-session', label: t.simulator.allowSessionBtn},
              ] as const
            ).map(btn => (
              <Button
                key={btn.action}
                type="button"
                variant="outline"
                size="xs"
                data-testid={btn.testId}
                onClick={() => onApproval(btn.action)}
                className="rounded-full border-(--tui-mode) bg-(--tui-bg) px-3.5 py-1 font-mono text-[11px] text-(--tui-fg) shadow-none hover:bg-(--tui-elevated)"
              >
                {btn.label}
              </Button>
            ))}
            {runtime.pendingApproval.allowAlways !== false ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                data-testid="tui-approve-always"
                title={formatAlwaysRule(runtime.pendingApproval)}
                onClick={() => onApproval('always')}
                className="rounded-full border-(--tui-mode) bg-(--tui-bg) px-3.5 py-1 font-mono text-[11px] text-(--tui-fg) shadow-none hover:bg-(--tui-elevated)"
              >
                {isVi ? '[3] Luôn cho phép' : '[3] Always'}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              size="xs"
              data-testid="tui-approve-deny"
              onClick={() => onApproval('deny')}
              className="rounded-full border-(--tui-border) bg-(--tui-bg) px-3 py-1 font-mono text-[11px] text-(--tui-muted) shadow-none hover:border-(--tui-diff-remove) hover:text-(--tui-diff-remove)"
            >
              {isVi ? '[4] Từ chối [Esc]' : '[4] Deny [Esc]'}
            </Button>
          </div>
        </div>
      ) : null}

      {/* Live Prompt Composer + Autocomplete + Quick-Try Chips */}
      <div className="relative space-y-2">
        {showCompletions && completions.length > 0 ? (
          <div
            ref={autocompletePopupRef}
            data-testid="tui-autocomplete-popup"
            className="absolute right-0 bottom-full left-0 z-30 mb-1.5 overflow-hidden rounded-xl border border-(--tui-border) bg-(--tui-elevated) shadow-md"
          >
            <div className="max-h-56 overflow-y-auto py-1">
              {completions.map((item, idx) => (
                <button
                  key={`${item.kind}-${item.value}`}
                  type="button"
                  onMouseDown={e => e.preventDefault()}
                  onClick={() => onPickCompletion(item)}
                  className={`flex w-full cursor-pointer items-center justify-between gap-3 px-3.5 py-1.5 text-left text-xs ${
                    idx === selectedCompletionIdx
                      ? 'bg-(--tui-panel) text-(--tui-accent)'
                      : 'text-(--tui-fg) hover:bg-(--tui-panel)'
                  }`}
                >
                  <span className="font-semibold">{item.label}</span>
                  <span className="truncate text-[11px] text-(--tui-muted)">{item.hint}</span>
                </button>
              ))}
            </div>
            <div className="border-t border-(--tui-border) bg-(--tui-panel) px-3.5 py-1 text-[10.5px] text-(--tui-muted)">
              {isVi
                ? '↑↓ chọn · Tab chèn · Enter chạy · Esc đóng'
                : '↑↓ navigate · Tab insert · Enter run · Esc dismiss'}
            </div>
          </div>
        ) : null}

        <div className="flex items-center gap-2 rounded-xl border border-(--tui-border) bg-(--tui-panel) px-3.5 py-2 focus-within:border-(--tui-accent)">
          <span className="font-bold text-(--tui-accent)" aria-hidden="true">
            &gt;
          </span>
          <input
            ref={promptInputRef}
            data-testid="tui-prompt-input"
            type="text"
            value={promptInput}
            onChange={e => onPromptChange(e.target.value)}
            onFocus={onPromptFocus}
            onBlur={e => onPromptBlur(e.relatedTarget)}
            onKeyDown={onPromptKeyDown}
            placeholder={
              isVi
                ? 'Gõ prompt, lệnh /sandbox, @file, hoặc $skill... (Enter để chạy, Tab để gợi ý)'
                : 'Type a prompt, /command, @file, or $skill... (Enter to run, Tab to complete)'
            }
            aria-label={isVi ? 'Ô nhập lệnh Cosmew TUI' : 'Cosmew TUI prompt composer'}
            className="min-w-0 flex-1 bg-transparent font-mono text-base text-(--tui-fg) placeholder:text-(--tui-muted) focus:outline-none sm:text-xs"
          />
          <Button
            type="button"
            variant="outline"
            size="xs"
            data-testid="tui-prompt-submit"
            disabled={!promptInput.trim() || isStreaming}
            onClick={() => onSubmitPrompt(promptInput)}
            className="shrink-0 rounded-lg border-(--tui-border) bg-(--tui-bg) px-2.5 py-1 font-mono text-[11px] text-(--tui-fg) shadow-none hover:border-(--tui-accent)"
          >
            <span>{isVi ? 'Chạy' : 'Run'}</span>
            <CornerDownLeft className="size-3" />
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <span className="mr-1 text-(--tui-muted)">{isVi ? 'Thử nhanh:' : 'Try:'}</span>
          {quickChips.map(chip => (
            <button
              key={chip.label}
              type="button"
              onClick={() => onClickQuickChip(chip)}
              className="cursor-pointer rounded-full border border-(--tui-border) bg-(--tui-panel) px-2.5 py-0.5 text-(--tui-muted) transition-colors hover:border-(--tui-accent) hover:text-(--tui-fg)"
            >
              {chip.label}
            </button>
          ))}
        </div>
      </div>
    </TabsContent>
  );
}
