import {Plus, Square, Terminal as TerminalIcon} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {TabsContent} from '@/components/ui/tabs';
import {TERMINAL_TASK_STATUSES} from '@/lib/tui/main';
import {TASKS_GRID_COLS, TASK_STATUS_COLORS, TASK_STATUS_LABELS} from '../constants';
import type {TasksScenePanelProps} from '../types';

export function TasksScenePanel({
  locale,
  tasks,
  detailsOpen,
  selectedTaskId,
  taskInstructInput,
  followUpNotice,
  onSelectTask,
  onSpawnSubagent,
  onStopTask,
  onInstructInputChange,
  onInstructTask,
}: TasksScenePanelProps) {
  const isVi = locale === 'vi';
  const selectedTask = tasks.find(item => item.id === selectedTaskId) ?? tasks[0];
  const isSelectedTerminal = selectedTask ? TERMINAL_TASK_STATUSES.has(selectedTask.status) : false;

  return (
    <TabsContent value="tasks" className="mt-0 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-(--tui-info)">/tasks</span>
          <span className="text-(--tui-muted)">
            {isVi
              ? 'Theo dõi shell nền & điều khiển hội thoại subagents trực tiếp'
              : 'Live background shells & interactive child subagent transcripts'}
          </span>
        </div>
        <Button
          type="button"
          variant="outline"
          size="xs"
          data-testid="tasks-spawn-agent"
          onClick={onSpawnSubagent}
          className="rounded-full border-(--tui-border) bg-(--tui-panel) px-3 font-mono text-[11px] text-(--tui-fg) shadow-none hover:border-(--tui-accent)"
        >
          <Plus className="size-3 text-(--tui-accent)" />
          <span>{isVi ? 'Phái Subagent (/plan)' : 'Spawn Subagent (/plan)'}</span>
        </Button>
      </div>

      <div className="overflow-x-auto rounded-xl border border-(--tui-border) bg-(--tui-panel) text-xs">
        <div
          className={`${TASKS_GRID_COLS} border-b border-(--tui-border) bg-(--tui-elevated) px-4 py-2 text-[11px] text-(--tui-muted)`}
        >
          <span>ID</span>
          <span>{isVi ? 'LOẠI' : 'KIND'}</span>
          <span>{isVi ? 'MỤC TIÊU' : 'TARGET'}</span>
          <span>{isVi ? 'TRẠNG THÁI' : 'STATE'}</span>
        </div>
        {tasks.map(task => {
          const isSelected = selectedTask?.id === task.id;
          return (
            <button
              key={task.id}
              type="button"
              data-testid={`task-row-${task.id}`}
              onClick={() => onSelectTask(task.id)}
              className={`${TASKS_GRID_COLS} w-full cursor-pointer border-b border-(--tui-border) px-4 py-2 text-left transition-colors last:border-b-0 ${
                isSelected ? 'bg-(--tui-elevated)' : 'hover:bg-(--tui-bg)'
              }`}
            >
              <span className="font-semibold text-(--tui-accent)">{task.id}</span>
              <span className="text-(--tui-muted)">{task.label}</span>
              <span className="truncate text-(--tui-fg)">{task.target}</span>
              <span className={TASK_STATUS_COLORS[task.status]}>
                {TASK_STATUS_LABELS[task.status][locale]} · {task.elapsedSec.toFixed(1)}s
              </span>
            </button>
          );
        })}
      </div>

      {selectedTask ? (
        <div
          data-testid="task-inspector"
          className="space-y-2.5 rounded-xl border border-(--tui-border) bg-(--tui-panel) p-4 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-(--tui-border) pb-2">
            <div className="flex items-center gap-2">
              <TerminalIcon className="size-3.5 text-(--tui-accent)" />
              <span className="font-semibold text-(--tui-fg)">
                {selectedTask.id} · {selectedTask.target}
              </span>
            </div>
            {selectedTask.status === 'running' || selectedTask.status === 'inspecting' ? (
              <button
                type="button"
                data-testid="task-stop-btn"
                onClick={() => onStopTask(selectedTask.id)}
                className="inline-flex cursor-pointer items-center gap-1 rounded border border-(--tui-border) bg-(--tui-bg) px-2.5 py-0.5 text-[11px] text-(--tui-diff-remove) hover:border-(--tui-diff-remove)"
              >
                <Square className="size-2.5 fill-current" />
                <span>{isVi ? '[x] Dừng' : '[x] Stop'}</span>
              </button>
            ) : null}
          </div>

          <div className="space-y-1 text-[11.5px] text-(--tui-muted)">
            {selectedTask.logs.map((logLine, idx) => (
              <div key={idx} className={logLine.startsWith('[user') ? 'text-(--tui-accent)' : ''}>
                {logLine}
              </div>
            ))}
            {detailsOpen ? (
              <div className="mt-1.5 rounded border border-(--tui-border) bg-(--tui-bg) px-2.5 py-1.5 text-[10.5px] text-(--tui-info)">
                payload: {selectedTask.rawPayload}
              </div>
            ) : null}
          </div>

          {selectedTask.kind === 'subagent' ? (
            <div className="space-y-2 border-t border-(--tui-border) pt-2.5">
              {isSelectedTerminal ? (
                <div data-testid="task-terminal-hint" className="text-[11px] text-(--tui-muted)">
                  {isVi
                    ? `Subagent ${selectedTask.id} đã kết thúc (${TASK_STATUS_LABELS[selectedTask.status].vi}) — không nhận chỉ thị tiếp.`
                    : `Subagent ${selectedTask.id} is ${selectedTask.status} — follow-up instructions are blocked.`}
                </div>
              ) : null}
              <div className="flex items-center gap-2">
                <input
                  data-testid="task-instruct-input"
                  type="text"
                  value={taskInstructInput}
                  onChange={e => onInstructInputChange(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      onInstructTask(selectedTask.id);
                    }
                  }}
                  placeholder={
                    isVi
                      ? `[i] Gửi chỉ thị tiếp cho ${selectedTask.id}...`
                      : `[i] Send follow-up instruction to ${selectedTask.id}...`
                  }
                  className="min-w-0 flex-1 rounded-lg border border-(--tui-border) bg-(--tui-bg) px-2.5 py-1 font-mono text-base text-(--tui-fg) placeholder:text-(--tui-muted) focus:border-(--tui-accent) focus:outline-none sm:text-[11px]"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  data-testid="task-instruct-submit"
                  onClick={() => onInstructTask(selectedTask.id)}
                  disabled={!taskInstructInput.trim()}
                  className="rounded-lg border-(--tui-border) bg-(--tui-bg) px-2.5 py-1 font-mono text-[11px] text-(--tui-fg) shadow-none hover:border-(--tui-accent)"
                >
                  {isVi ? 'Gửi' : 'Send'}
                </Button>
              </div>
              {followUpNotice && followUpNotice.taskId === selectedTask.id ? (
                <div
                  data-testid="task-instruct-notice"
                  className={`rounded-lg border px-2.5 py-1.5 text-[11px] ${
                    followUpNotice.tone === 'warn'
                      ? 'border-(--tui-accent)/45 bg-[color-mix(in_srgb,var(--tui-accent)_8%,transparent)] text-(--tui-accent)'
                      : 'border-(--tui-diff-add)/45 bg-[color-mix(in_srgb,var(--tui-diff-add)_8%,transparent)] text-(--tui-diff-add)'
                  }`}
                >
                  {followUpNotice.text}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </TabsContent>
  );
}
