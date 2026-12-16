import {CornerDownLeft} from 'lucide-react';
import {DEFAULT_POLICY_DIFF} from '@/lib/tui-scenarios';
import type {SessionScenePanelProps} from '../types';
import {DiffSidePane} from './DiffSidePane';
import {PermissionPromptBox} from './PermissionPromptBox';
import {TranscriptEntryRow} from './TranscriptEntryRow';

export function SessionScenePanel({
  locale,
  runtime,
  activeMode,
  themeMode,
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
  onToggleDiff,
  onPromptChange,
  onPromptFocus,
  onPromptBlur,
  onPromptKeyDown,
  onSubmitPrompt,
  onPickCompletion,
  onClickQuickChip,
}: SessionScenePanelProps) {
  const isVi = locale === 'vi';
  const latestDiff = [...runtime.entries].reverse().find(e => e.kind === 'diff');
  const diffData = latestDiff && latestDiff.kind === 'diff' ? latestDiff : DEFAULT_POLICY_DIFF;

  return (
    <div className="flex flex-col">
      {/* Vùng thân: Transcript bên trái + DiffSidePane bên phải (khi mở) */}
      <div className={runtime.diffOpen ? 'grid grid-cols-1 lg:grid-cols-[1.12fr_0.88fr]' : 'block'}>
        <div
          ref={transcriptScrollRef}
          data-testid="tui-transcript"
          className="max-h-[340px] space-y-2.5 overflow-y-auto px-4 py-3 text-xs"
        >
          {runtime.entries.map(entry => (
            <TranscriptEntryRow key={entry.id} entry={entry} detailsOpen={runtime.detailsOpen} themeMode={themeMode} />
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

        {runtime.diffOpen ? (
          <DiffSidePane
            locale={locale}
            file={diffData.file}
            removed={diffData.removed}
            added={diffData.added}
            themeMode={themeMode}
            onClose={onToggleDiff}
          />
        ) : null}
      </div>

      {/* Hộp thoại hỏi quyền dọc thật */}
      {runtime.pendingApproval ? (
        <PermissionPromptBox
          locale={locale}
          approval={runtime.pendingApproval}
          activeMode={activeMode}
          sandboxEnabled={runtime.sandboxEnabled}
          onApproval={onApproval}
        />
      ) : null}

      {/* Composer đường kẻ ngang mảnh sát Cosmew TUI thật */}
      <div className="relative border-t border-(--tui-border) bg-(--tui-bg) px-4 py-2.5">
        {showCompletions && completions.length > 0 ? (
          <div
            ref={autocompletePopupRef}
            data-testid="tui-autocomplete"
            className="mb-2 max-h-48 overflow-y-auto rounded-lg border border-(--tui-accent)/55 bg-(--tui-panel) p-1.5 text-xs shadow-lg"
          >
            <div className="flex items-center justify-between px-2 py-1 text-[10.5px] text-(--tui-muted)">
              <span>{isVi ? 'Gợi ý thông minh (↑/↓ chọn · Tab điền)' : 'Autocomplete (↑/↓ move · Tab complete)'}</span>
              <span>{completions.length}</span>
            </div>
            {completions.map((item, idx) => (
              <button
                key={`${item.kind}-${item.value}`}
                type="button"
                onMouseDown={e => {
                  e.preventDefault();
                  onPickCompletion(item);
                }}
                className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded px-2.5 py-1.5 text-left transition-colors ${
                  idx === selectedCompletionIdx
                    ? 'bg-(--tui-elevated) text-(--tui-accent)'
                    : 'text-(--tui-fg) hover:bg-(--tui-elevated)/60'
                }`}
              >
                <span className="truncate font-semibold">{item.label}</span>
                <span className="truncate text-[11px] text-(--tui-muted)">{item.hint}</span>
              </button>
            ))}
          </div>
        ) : null}

        <div className="flex items-center gap-2">
          <span className="font-bold text-(--tui-accent)">❯</span>
          <input
            ref={promptInputRef}
            type="text"
            data-testid="tui-prompt-input"
            value={promptInput}
            onChange={e => onPromptChange(e.target.value)}
            onFocus={onPromptFocus}
            onBlur={e => onPromptBlur(e.relatedTarget)}
            onKeyDown={onPromptKeyDown}
            placeholder={
              isVi
                ? 'Hỏi bất cứ điều gì, hoặc gõ / cho lệnh, @ cho tệp...'
                : 'Ask anything, or type / for commands, @ for files...'
            }
            className="min-w-0 flex-1 bg-transparent font-mono text-xs text-(--tui-fg) placeholder:text-(--tui-muted)/70 focus:outline-none"
          />
          <button
            type="button"
            data-testid="tui-run-btn"
            disabled={isStreaming || !promptInput.trim()}
            onClick={() => onSubmitPrompt(promptInput)}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded border border-(--tui-border) bg-(--tui-panel) px-2.5 py-1 font-mono text-[11px] text-(--tui-fg) transition-colors hover:border-(--tui-accent) disabled:cursor-not-allowed disabled:opacity-40"
          >
            <span>{isVi ? 'Gửi' : 'Send'}</span>
            <CornerDownLeft className="size-3" />
          </button>
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[10.5px]">
          <span className="text-(--tui-muted)">{isVi ? 'Thử nhanh:' : 'Try:'}</span>
          {quickChips.map(chip => (
            <button
              key={chip.label}
              type="button"
              onClick={() => onClickQuickChip(chip)}
              className="cursor-pointer rounded border border-(--tui-border) bg-(--tui-panel) px-2 py-0.5 text-(--tui-muted) transition-colors hover:border-(--tui-accent) hover:text-(--tui-fg)"
            >
              {chip.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
