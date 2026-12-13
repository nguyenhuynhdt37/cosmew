import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {CornerDownLeft, Plus, RotateCcw, Search, Shield, Square, Star, Terminal as TerminalIcon, X} from 'lucide-react';
import {Toaster, toast} from 'sonner';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import {Tabs, TabsContent, TabsList, TabsTrigger} from '@/components/ui/tabs';
import {
  COSMEW_MASCOT_FRAMES,
  COSMEW_MASCOT_FRAME_MS,
  PERMISSION_MODES,
  TUI_THEME_PRESETS,
  nextPermissionModeId,
  type PermissionModeId,
  type TuiSceneId,
  type TuiThemePresetId,
} from '@/lib/cosmew-theme';
import {TRANSLATIONS} from '@/lib/i18n';
import {PUBLIC_CONTRACT_VERSION, type Locale} from '@/lib/site-config';
import {getQuickTryChips} from '@/lib/tui-scenarios';
import {
  REGISTRY_CANDIDATES,
  TUI_EFFORTS,
  TUI_MODELS,
  TERMINAL_TASK_STATUSES,
  adaptPendingApprovalForMode,
  applyTuiCompletion,
  buildMcpDoctorReport,
  buildPromptTurn,
  createInitialTuiState,
  createShellTask,
  createSubagentTask,
  executeSlashCommand,
  formatAlwaysRule,
  getTuiCompletions,
  outEntry,
  resolvePendingApproval,
  sendSubagentFollowUp,
  type ApprovalDecision,
  type CompletionItem,
  type McpServerItem,
  type OutputTone,
  type TaskItem,
  type TranscriptEntry,
  type TuiRuntimeState,
} from '@/lib/tui-runtime';

interface TuiShowcaseSectionProps {
  locale: Locale;
}

const DECODED_MASCOT_FRAMES = COSMEW_MASCOT_FRAMES.map(frame => {
  const cells: Array<{x: number; y: number}> = [];
  for (let row = 0; row < frame.length; row++) {
    const chars = [...(frame[row] ?? '')];
    for (let col = 0; col < chars.length; col++) {
      const ch = chars[col];
      if (ch === '█' || ch === '▀') cells.push({x: col, y: row * 2});
      if (ch === '█' || ch === '▄') cells.push({x: col, y: row * 2 + 1});
    }
  }
  return cells;
});

const OUTPUT_TONE_CLASSES: Record<OutputTone, string> = {
  success:
    'border-(--tui-diff-add)/45 bg-[color-mix(in_srgb,var(--tui-diff-add)_8%,transparent)] text-(--tui-diff-add)',
  error:
    'border-(--tui-diff-remove)/50 bg-[color-mix(in_srgb,var(--tui-diff-remove)_10%,transparent)] text-(--tui-diff-remove)',
  warn: 'border-(--tui-accent)/45 bg-[color-mix(in_srgb,var(--tui-accent)_8%,transparent)] text-(--tui-accent)',
  neutral: 'border-(--tui-border) bg-(--tui-bg) text-(--tui-fg)',
};

const TASK_STATUS_COLORS: Record<TaskItem['status'], string> = {
  running: 'text-(--tui-diff-add)',
  inspecting: 'text-(--tui-info)',
  stopped: 'text-(--tui-diff-remove)',
  cancelled: 'text-(--tui-diff-remove)',
  completed: 'text-(--tui-diff-add)',
};

const TASK_STATUS_LABELS: Record<TaskItem['status'], Record<Locale, string>> = {
  running: {en: 'running', vi: 'đang chạy'},
  inspecting: {en: 'inspecting', vi: 'đang kiểm tra'},
  stopped: {en: 'stopped', vi: 'đã dừng'},
  cancelled: {en: 'cancelled', vi: 'đã hủy'},
  completed: {en: 'completed', vi: 'hoàn tất'},
};

const MCP_GRID_COLS = 'grid min-w-[600px] grid-cols-[110px_115px_1fr_95px_185px] gap-2';
const TASKS_GRID_COLS = 'grid min-w-[520px] grid-cols-[80px_130px_1fr_135px] gap-2';
const PILL_BTN_CLS =
  'rounded-full border-(--tui-border) bg-(--tui-bg) px-3 text-(--tui-muted) shadow-none hover:border-(--tui-accent) hover:text-(--tui-fg)';
const MINI_BTN_CLS = 'cursor-pointer rounded border border-(--tui-border) bg-(--tui-bg) px-2 py-0.5 text-[10.5px]';

function TranscriptEntryRow({entry, detailsOpen}: {entry: TranscriptEntry; detailsOpen: boolean}) {
  if (entry.kind === 'user') {
    return (
      <div className="pt-1 text-[12.5px] font-medium text-(--tui-fg)">
        <span className="mr-2 text-(--tui-accent)">&gt;</span>
        <span>{entry.text}</span>
      </div>
    );
  }
  if (entry.kind === 'thinking') {
    return (
      <div className="space-y-1 text-(--tui-muted)">
        <div>* {entry.summary}</div>
        {detailsOpen ? (
          <div className="border-l border-(--tui-border) pl-3 text-[11px] opacity-90">{entry.detail}</div>
        ) : null}
      </div>
    );
  }
  if (entry.kind === 'tool') {
    return (
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-2 text-(--tui-info)">
          <span className="font-semibold">{entry.badge}</span>
          <span>{entry.summary}</span>
          <span className="text-(--tui-muted)">· {entry.latency}</span>
        </div>
        {detailsOpen ? (
          <div
            data-testid="tui-dispatcher-trace"
            className="rounded-lg border border-(--tui-border) bg-(--tui-bg) px-3 py-1.5 text-[11px] text-(--tui-info)"
          >
            {entry.dispatcherTrace}
          </div>
        ) : null}
      </div>
    );
  }
  if (entry.kind === 'diff') {
    const groups = [
      {
        prefix: 'rm',
        lines: entry.removed,
        cls: 'bg-[color-mix(in_srgb,var(--tui-diff-remove)_14%,transparent)] text-(--tui-diff-remove)',
      },
      {
        prefix: 'add',
        lines: entry.added,
        cls: 'bg-[color-mix(in_srgb,var(--tui-diff-add)_14%,transparent)] text-(--tui-diff-add)',
      },
    ];
    return (
      <div className="overflow-hidden rounded-xl border border-(--tui-border) bg-(--tui-bg) text-xs">
        <div className="border-b border-(--tui-border) px-3 py-1.5 text-[11px] text-(--tui-muted)">
          apply_patch · {entry.file}
        </div>
        {groups.flatMap(g =>
          g.lines.map((line, idx) => (
            <div key={`${g.prefix}-${idx}`} className={`px-3 py-1 ${g.cls}`}>
              {line}
            </div>
          )),
        )}
      </div>
    );
  }
  return (
    <div className={`space-y-1 rounded-xl border px-3.5 py-2.5 text-xs ${OUTPUT_TONE_CLASSES[entry.tone]}`}>
      {entry.lines.map((line, idx) => (
        <div key={idx} className="leading-relaxed">
          {line}
        </div>
      ))}
    </div>
  );
}

interface McpScenePanelProps {
  locale: Locale;
  runtime: TuiRuntimeState;
  mcpQuery: string;
  onMcpQueryChange: (value: string) => void;
  onToggleServer: (serverId: string) => void;
  onDoctor: (server: McpServerItem) => void;
  onOAuthRefresh: (server: McpServerItem) => void;
  onInstallRegistry: (candidate: McpServerItem) => void;
  onRemoveRegistry: (serverId: string) => void;
}

function McpScenePanel({
  locale,
  runtime,
  mcpQuery,
  onMcpQueryChange,
  onToggleServer,
  onDoctor,
  onOAuthRefresh,
  onInstallRegistry,
  onRemoveRegistry,
}: McpScenePanelProps) {
  const isVi = locale === 'vi';
  const enabledCount = runtime.mcpServers.filter(s => s.enabled).length;
  const availableRegistry = REGISTRY_CANDIDATES.filter(cand => !runtime.mcpServers.some(srv => srv.id === cand.id));
  const searchableTools = useMemo(() => {
    const q = mcpQuery.trim().toLowerCase();
    return runtime.mcpServers.flatMap(srv =>
      srv.sampleTools
        .map(tool => ({fqn: `mcp__${srv.name}__${tool}`, server: srv.name, enabled: srv.enabled}))
        .filter(item => !q || item.fqn.toLowerCase().includes(q) || item.server.toLowerCase().includes(q)),
    );
  }, [runtime.mcpServers, mcpQuery]);

  return (
    <TabsContent value="mcp" className="mt-0 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-(--tui-info)">/mcp</span>
          <span className="text-(--tui-muted)">
            ~/.cosmew/mcp.json ·{' '}
            {isVi
              ? `${enabledCount}/${runtime.mcpServers.length} đang bật`
              : `${enabledCount}/${runtime.mcpServers.length} enabled`}
          </span>
        </div>
        <div className="flex w-full items-center gap-1.5 rounded-lg border border-(--tui-border) bg-(--tui-panel) px-2.5 py-1 sm:w-auto">
          <Search className="size-3 shrink-0 text-(--tui-muted)" />
          <input
            data-testid="mcp-tool-search"
            type="text"
            value={mcpQuery}
            onChange={e => onMcpQueryChange(e.target.value)}
            placeholder={
              isVi ? 'tool_search (vd: pull_request, trace)...' : 'tool_search (e.g. pull_request, trace)...'
            }
            className="w-full bg-transparent font-mono text-base text-(--tui-fg) placeholder:text-(--tui-muted) focus:outline-none sm:w-52 sm:text-[11px]"
          />
        </div>
      </div>

      <div className="overflow-x-auto rounded-xl border border-(--tui-border) bg-(--tui-panel) text-xs">
        <div
          className={`${MCP_GRID_COLS} border-b border-(--tui-border) bg-(--tui-elevated) px-4 py-2 text-[11px] text-(--tui-muted)`}
        >
          <span>{isVi ? 'MÁY CHỦ' : 'SERVER'}</span>
          <span>{isVi ? 'GIAO THỨC' : 'TRANSPORT'}</span>
          <span>{isVi ? 'DANH MỤC' : 'CATALOG'}</span>
          <span>{isVi ? 'TRẠNG THÁI' : 'STATUS'}</span>
          <span>{isVi ? 'THAO TÁC' : 'ACTIONS'}</span>
        </div>
        {runtime.mcpServers.map(srv => (
          <div
            key={srv.id}
            data-testid={`mcp-row-${srv.id}`}
            className={`${MCP_GRID_COLS} items-center border-b border-(--tui-border) px-4 py-2 last:border-b-0`}
          >
            <span className="font-medium text-(--tui-fg)">{srv.name}</span>
            <span className="text-(--tui-muted)">{srv.transport}</span>
            <span>
              {srv.toolsCount} {isVi ? 'công cụ' : 'tools'} {srv.lazySearch ? '(tool_search)' : ''}
            </span>
            <span className={srv.enabled ? 'text-(--tui-diff-add)' : 'text-(--tui-muted)'}>
              {srv.enabled ? (isVi ? 'đang kết nối' : 'connected') : isVi ? 'đã tắt' : 'disabled'}
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid={`mcp-toggle-${srv.id}`}
                onClick={() => onToggleServer(srv.id)}
                className={`${MINI_BTN_CLS} text-(--tui-fg) hover:border-(--tui-accent)`}
              >
                {srv.enabled ? (isVi ? 'Tắt' : 'Disable') : isVi ? 'Bật' : 'Enable'}
              </button>
              <button
                type="button"
                data-testid={`mcp-doctor-${srv.id}`}
                onClick={() => onDoctor(srv)}
                className={`${MINI_BTN_CLS} text-(--tui-info) hover:border-(--tui-info)`}
              >
                Doctor
              </button>
              {srv.authKind === 'oauth' ? (
                <button
                  type="button"
                  onClick={() => onOAuthRefresh(srv)}
                  className={`${MINI_BTN_CLS} text-(--tui-accent) hover:border-(--tui-accent)`}
                >
                  OAuth
                </button>
              ) : null}
              {srv.installedFromRegistry ? (
                <button
                  type="button"
                  aria-label={isVi ? `Gỡ ${srv.name}` : `Remove ${srv.name}`}
                  onClick={() => onRemoveRegistry(srv.id)}
                  className="cursor-pointer rounded border border-(--tui-border) bg-(--tui-bg) p-0.5 text-(--tui-muted) hover:text-(--tui-diff-remove)"
                >
                  <X className="size-3" />
                </button>
              ) : null}
            </div>
          </div>
        ))}
      </div>

      {availableRegistry.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <span className="text-(--tui-muted)">MCP Registry:</span>
          {availableRegistry.map(cand => (
            <button
              key={cand.id}
              type="button"
              data-testid={`mcp-install-${cand.id}`}
              onClick={() => onInstallRegistry(cand)}
              className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-(--tui-border) bg-(--tui-panel) px-2.5 py-0.5 text-(--tui-fg) hover:border-(--tui-accent)"
            >
              <Plus className="size-3 text-(--tui-accent)" />
              <span>
                {cand.name} ({cand.transport.split(' ')[0]} · {cand.toolsCount} {isVi ? 'công cụ' : 'tools'})
              </span>
            </button>
          ))}
        </div>
      ) : null}

      <div className="rounded-xl border border-(--tui-border) bg-(--tui-panel) px-3.5 py-2 text-[11px]">
        <div className="mb-1 text-(--tui-muted)">
          tool_search {mcpQuery ? `("${mcpQuery}")` : isVi ? '(mẫu tải lười ADR 0119)' : '(ADR 0119 lazy catalog)'}:
        </div>
        <div className="flex flex-wrap gap-1.5">
          {searchableTools.length > 0 ? (
            searchableTools.map(item => (
              <span
                key={item.fqn}
                className={`rounded border border-(--tui-border) bg-(--tui-bg) px-2 py-0.5 ${
                  item.enabled ? 'text-(--tui-info)' : 'text-(--tui-muted) opacity-55'
                }`}
              >
                {item.fqn}
              </span>
            ))
          ) : (
            <span className="text-(--tui-muted)">
              {isVi ? 'Không có tool khớp từ khóa.' : 'No tools matched query.'}
            </span>
          )}
        </div>
      </div>

      <div data-testid="mcp-doctor-output" className="flex flex-wrap gap-2 text-xs">
        <span className="text-(--tui-info)">$ cosmew mcp doctor {runtime.mcpDoctorReport.server}</span>
        <span className={runtime.mcpDoctorReport.ok ? 'text-(--tui-diff-add)' : 'text-(--tui-accent)'}>
          · {runtime.mcpDoctorReport.line}
        </span>
      </div>
    </TabsContent>
  );
}

interface TasksScenePanelProps {
  locale: Locale;
  tasks: readonly TaskItem[];
  detailsOpen: boolean;
  selectedTaskId: string;
  taskInstructInput: string;
  followUpNotice: {taskId: string; tone: 'warn' | 'success'; text: string} | null;
  onSelectTask: (taskId: string) => void;
  onSpawnSubagent: () => void;
  onStopTask: (taskId: string) => void;
  onInstructInputChange: (value: string) => void;
  onInstructTask: (taskId: string) => void;
}

function TasksScenePanel({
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

export function TuiShowcaseSection({locale}: TuiShowcaseSectionProps) {
  const t = TRANSLATIONS[locale];
  const isVi = locale === 'vi';

  const [themeId, setThemeId] = useState<TuiThemePresetId>('cosmew-dark');
  const [modeId, setModeId] = useState<PermissionModeId>('default');
  const [scene, setScene] = useState<TuiSceneId>('session');
  const [starsOn, setStarsOn] = useState(true);
  const [mascotFrame, setMascotFrame] = useState(0);

  const [runtime, setRuntime] = useState<TuiRuntimeState>(() => createInitialTuiState(locale));
  const [promptInput, setPromptInput] = useState('');
  const [showCompletions, setShowCompletions] = useState(false);
  const [selectedCompletionIdx, setSelectedCompletionIdx] = useState(0);
  const [commandHistory, setCommandHistory] = useState<string[]>([]);
  const [historyCursor, setHistoryCursor] = useState(-1);
  const [isStreaming, setIsStreaming] = useState(false);

  const [mcpQuery, setMcpQuery] = useState('');
  const [selectedTaskId, setSelectedTaskId] = useState('bg-01');
  const [taskInstructInput, setTaskInstructInput] = useState('');
  const [followUpNotice, setFollowUpNotice] = useState<{
    taskId: string;
    tone: 'warn' | 'success';
    text: string;
  } | null>(null);
  const [isInView, setIsInView] = useState(false);

  const showcaseRef = useRef<HTMLDivElement>(null);
  const transcriptScrollRef = useRef<HTMLDivElement>(null);
  const promptInputRef = useRef<HTMLInputElement>(null);
  const autocompletePopupRef = useRef<HTMLDivElement>(null);
  const blurTimerRef = useRef<number | null>(null);
  const streamTimersRef = useRef<number[]>([]);
  const suppressNextPopupRef = useRef(false);

  const stateRef = useRef({runtime, modeId, themeId, scene});
  stateRef.current = {runtime, modeId, themeId, scene};

  const activeTheme = TUI_THEME_PRESETS.find(item => item.id === themeId) ?? TUI_THEME_PRESETS[0]!;
  const activeMode = PERMISSION_MODES.find(item => item.id === modeId) ?? PERMISSION_MODES[0]!;
  const mascotPixels = DECODED_MASCOT_FRAMES[mascotFrame] ?? DECODED_MASCOT_FRAMES[0]!;
  const completions = useMemo(() => getTuiCompletions(promptInput, locale), [promptInput, locale]);
  const quickChips = useMemo(() => getQuickTryChips(locale), [locale]);
  const hasRunningTask = runtime.tasks.some(task => task.status === 'running');

  useEffect(() => {
    setSelectedCompletionIdx(0);
    if (suppressNextPopupRef.current) {
      suppressNextPopupRef.current = false;
      setShowCompletions(false);
      return;
    }
    setShowCompletions(completions.length > 0);
  }, [completions]);

  const clearStreamTimers = () => {
    for (const id of streamTimersRef.current) window.clearTimeout(id);
    streamTimersRef.current = [];
  };

  useEffect(
    () => () => {
      clearStreamTimers();
      if (blurTimerRef.current !== null) window.clearTimeout(blurTimerRef.current);
    },
    [],
  );

  useEffect(() => {
    const el = showcaseRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setIsInView(true);
      return;
    }
    const observer = new IntersectionObserver(
      entries => {
        const entry = entries[0];
        if (entry) setIsInView(entry.isIntersecting);
      },
      {threshold: 0},
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const el = transcriptScrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [runtime.entries.length, runtime.pendingApproval?.id, runtime.detailsOpen, isStreaming]);

  useEffect(() => {
    if (!isInView) return;
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
    let timer: number | undefined;
    const sync = () => {
      window.clearInterval(timer);
      if (!preference.matches) {
        timer = window.setInterval(() => {
          setMascotFrame(prev => (prev + 1) % DECODED_MASCOT_FRAMES.length);
        }, COSMEW_MASCOT_FRAME_MS);
      }
    };
    sync();
    preference.addEventListener('change', sync);
    return () => {
      window.clearInterval(timer);
      preference.removeEventListener('change', sync);
    };
  }, [isInView]);

  useEffect(() => {
    if (!isInView || !hasRunningTask) return;
    const timer = window.setInterval(() => {
      setRuntime(prev => {
        if (!prev.tasks.some(task => task.status === 'running')) return prev;
        return {
          ...prev,
          tasks: prev.tasks.map(task => {
            if (task.status !== 'running') return task;
            const nextElapsed = Number((task.elapsedSec + 0.4).toFixed(1));
            if (nextElapsed < 6.4) return {...task, elapsedSec: nextElapsed};
            return {
              ...task,
              status: 'completed',
              elapsedSec: nextElapsed,
              logs: [
                ...task.logs,
                isVi
                  ? `[hoàn tất] Tác vụ ${task.id} đã kết thúc sạch (${nextElapsed.toFixed(1)}s).`
                  : `[done] Task ${task.id} finished cleanly in ${nextElapsed.toFixed(1)}s.`,
              ],
            };
          }),
        };
      });
    }, 400);
    return () => window.clearInterval(timer);
  }, [isInView, hasRunningTask, isVi]);

  const cyclePermissionMode = () => {
    const next = nextPermissionModeId(stateRef.current.modeId);
    setModeId(next);
    setRuntime(prev => {
      const hadPendingAndLocked = next === 'plan' && prev.pendingApproval !== null;
      const extraEntries =
        hadPendingAndLocked || prev.sessionGrants.length > 0
          ? [
              outEntry(
                'warn',
                isVi
                  ? `Đổi sang mode '${next}': thu hồi ${prev.sessionGrants.length} session grant${hadPendingAndLocked ? ' và từ chối prompt đang chờ' : ''}.`
                  : `Switched to mode '${next}': revoked ${prev.sessionGrants.length} session grant(s)${hadPendingAndLocked ? ' and denied pending prompt' : ''}.`,
              ),
            ]
          : [];
      return {
        ...prev,
        sessionGrants: [],
        pendingApproval: adaptPendingApprovalForMode(prev.pendingApproval, next),
        entries: [...prev.entries, ...extraEntries],
      };
    });
    toast.info(`${t.simulator.modeChangedToast} ${next}`);
  };

  const toggleDetails = () => {
    setRuntime(prev => {
      const next = !prev.detailsOpen;
      toast.info(
        isVi
          ? `Ctrl+O chi tiết ToolDispatcher: ${next ? 'BẬT' : 'TẮT'}`
          : `Ctrl+O ToolDispatcher trace: ${next ? 'ON' : 'OFF'}`,
      );
      return {...prev, detailsOpen: next};
    });
  };

  const spawnBackgroundShell = () => {
    const newTask = createShellTask(
      stateRef.current.runtime.tasks,
      'bun test apps/web --bail',
      stateRef.current.runtime.sandboxEnabled,
      locale,
    );
    setRuntime(prev => ({
      ...prev,
      tasks: [...prev.tasks, newTask],
      entries: [
        ...prev.entries,
        outEntry(
          'neutral',
          isVi
            ? `Ctrl+B: Đã đẩy lệnh '${newTask.target}' xuống nền (${newTask.id}). Mở tab /tasks để theo dõi.`
            : `Ctrl+B: Moved '${newTask.target}' to background (${newTask.id}). Open /tasks to inspect.`,
        ),
      ],
    }));
    setSelectedTaskId(newTask.id);
    toast.info(isVi ? `Đã đẩy ${newTask.id} xuống nền (Ctrl+B)` : `Moved ${newTask.id} to background (Ctrl+B)`);
  };

  const handleApproval = (action: ApprovalDecision) => {
    const approval = stateRef.current.runtime.pendingApproval;
    if (!approval) return;

    if (action !== 'deny' && stateRef.current.modeId === 'plan') {
      setRuntime(prev => ({
        ...prev,
        pendingApproval: null,
        entries: [...prev.entries, outEntry('error', t.simulator.deniedOutput)],
      }));
      toast.error(t.simulator.deniedToast);
      return;
    }

    const res = resolvePendingApproval(approval, action, stateRef.current.runtime.sandboxEnabled, locale);
    setRuntime(prev => ({
      ...prev,
      pendingApproval: null,
      outputTokens: prev.outputTokens + res.tokenOut,
      sessionGrants:
        res.granted && !prev.sessionGrants.includes(res.granted)
          ? [...prev.sessionGrants, res.granted]
          : prev.sessionGrants,
      allowRules:
        res.allowRule && !prev.allowRules.includes(res.allowRule)
          ? [...prev.allowRules, res.allowRule]
          : prev.allowRules,
      entries: [...prev.entries, res.entry],
    }));

    if (action === 'deny') {
      toast.warning(isVi ? 'Đã từ chối thực thi.' : 'Execution denied.');
    } else if (action === 'always') {
      toast.success(
        isVi ? `Đã duyệt & lưu allow rule '${res.allowRule}'.` : `Approved & saved allow rule '${res.allowRule}'.`,
      );
    } else {
      toast.success(
        action === 'session'
          ? isVi
            ? `Đã duyệt & cấp quyền cả phiên (${approval.capability}).`
            : `Approved & granted session capability (${approval.capability}).`
          : t.simulator.approvedToast,
      );
    }
  };

  const cancelStream = () => {
    clearStreamTimers();
    setIsStreaming(false);
    setRuntime(prev => ({
      ...prev,
      entries: [
        ...prev.entries,
        outEntry('warn', isVi ? '[Esc] Đã ngắt lượt chạy hiện tại.' : '[Esc] Interrupted active turn.'),
      ],
    }));
  };

  const submitInput = (rawText: string) => {
    const trimmed = rawText.trim();
    if (!trimmed || isStreaming) return;

    setShowCompletions(false);
    setPromptInput('');
    setHistoryCursor(-1);
    setCommandHistory(prev => (prev[prev.length - 1] === trimmed ? prev : [...prev.slice(-24), trimmed]));

    const cur = stateRef.current;
    const ctx = {state: cur.runtime, modeId: cur.modeId, themeId: cur.themeId, scene: cur.scene};

    if (trimmed.startsWith('/')) {
      const res = executeSlashCommand(trimmed, ctx, locale);
      if (res.nextModeId !== undefined) setModeId(res.nextModeId);
      if (res.nextThemeId !== undefined) setThemeId(res.nextThemeId);
      if (res.nextScene !== undefined) setScene(res.nextScene);
      setRuntime(prev => ({
        ...prev,
        modelId: res.nextModelId ?? prev.modelId,
        effort: res.nextEffort ?? prev.effort,
        sandboxEnabled: res.nextSandboxEnabled ?? prev.sandboxEnabled,
        detailsOpen: res.nextDetailsOpen ?? prev.detailsOpen,
        promptKb: res.nextPromptKb ?? prev.promptKb,
        sessionGrants: res.clearSessionGrants ? [] : prev.sessionGrants,
        pendingApproval: res.pendingApproval !== undefined ? res.pendingApproval : prev.pendingApproval,
        mcpDoctorReport: res.mcpDoctorReport ?? prev.mcpDoctorReport,
        tasks: res.addTasks ? [...prev.tasks, ...res.addTasks] : prev.tasks,
        entries: res.clearEntries ? [...res.nextEntries] : [...prev.entries, ...res.nextEntries],
      }));
      if (res.toastMessage) toast.info(res.toastMessage);
      return;
    }

    const plan = buildPromptTurn(trimmed, ctx, locale);
    setScene('session');
    setIsStreaming(true);

    setRuntime(prev => ({
      ...prev,
      turnCount: prev.turnCount + 1,
      promptKb: plan.nextPromptKb,
      inputTokens: prev.inputTokens + plan.tokenDelta.input,
      entries: [...prev.entries, plan.userEntry],
    }));

    const append = (entry: TranscriptEntry) => setRuntime(prev => ({...prev, entries: [...prev.entries, entry]}));

    streamTimersRef.current = [
      window.setTimeout(() => append(plan.thinkingEntry), 160),
      window.setTimeout(() => append(plan.toolEntry), 340),
      window.setTimeout(() => {
        setRuntime(prev => ({
          ...prev,
          outputTokens: prev.outputTokens + plan.tokenDelta.output,
          pendingApproval: plan.nextPendingApproval !== undefined ? plan.nextPendingApproval : prev.pendingApproval,
          entries: [
            ...prev.entries,
            ...(plan.diffEntry ? [plan.diffEntry] : []),
            ...(plan.outcomeEntry ? [plan.outcomeEntry] : []),
          ],
        }));
        setIsStreaming(false);
      }, 560),
    ];
  };

  const pickCompletion = (item: CompletionItem) => {
    if (blurTimerRef.current !== null) {
      window.clearTimeout(blurTimerRef.current);
      blurTimerRef.current = null;
    }
    const nextText = applyTuiCompletion(promptInput, item);
    const keepOpenForArgs = nextText.endsWith(' ') && nextText.trimStart().startsWith('/');
    suppressNextPopupRef.current = !keepOpenForArgs;
    setPromptInput(nextText);
    promptInputRef.current?.focus();
    setShowCompletions(keepOpenForArgs && getTuiCompletions(nextText, locale).length > 0);
  };

  const handlePromptKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (showCompletions && completions.length > 0) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const delta = event.key === 'ArrowDown' ? 1 : -1;
        setSelectedCompletionIdx(i => (i + delta + completions.length) % completions.length);
        return;
      }
      if (event.key === 'Tab' && !event.shiftKey) {
        event.preventDefault();
        const picked = completions[selectedCompletionIdx] ?? completions[0];
        if (picked) pickCompletion(picked);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setShowCompletions(false);
        return;
      }
    }

    if (event.key === 'Enter') {
      event.preventDefault();
      submitInput(promptInput);
      return;
    }

    if (event.key === 'ArrowUp' && !showCompletions && commandHistory.length > 0) {
      event.preventDefault();
      const nextIdx = historyCursor === -1 ? commandHistory.length - 1 : Math.max(0, historyCursor - 1);
      setHistoryCursor(nextIdx);
      setPromptInput(commandHistory[nextIdx] ?? '');
      return;
    }

    if (event.key === 'ArrowDown' && !showCompletions && historyCursor !== -1) {
      event.preventDefault();
      if (historyCursor >= commandHistory.length - 1) {
        setHistoryCursor(-1);
        setPromptInput('');
      } else {
        const nextIdx = historyCursor + 1;
        setHistoryCursor(nextIdx);
        setPromptInput(commandHistory[nextIdx] ?? '');
      }
    }
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (document.querySelector('[role="dialog"]')) return;
      const activeEl = document.activeElement;
      if (!activeEl || !showcaseRef.current?.contains(activeEl)) return;
      const isTyping = activeEl instanceof HTMLInputElement || activeEl instanceof HTMLTextAreaElement;

      if (event.shiftKey && event.key === 'Tab') {
        event.preventDefault();
        cyclePermissionMode();
        return;
      }
      const lowerKey = event.key.toLowerCase();
      if ((event.ctrlKey || event.metaKey) && (lowerKey === 'o' || lowerKey === 'b')) {
        event.preventDefault();
        if (lowerKey === 'o') toggleDetails();
        else spawnBackgroundShell();
        return;
      }

      if (event.ctrlKey && lowerKey === 'l') {
        event.preventDefault();
        submitInput('/clear');
        return;
      }
      if (event.key === 'Escape') {
        if (isStreaming) {
          event.preventDefault();
          cancelStream();
        } else if (stateRef.current.runtime.pendingApproval && !isTyping) {
          event.preventDefault();
          handleApproval('deny');
        }
        return;
      }
      if (isTyping) return;

      const pending = stateRef.current.runtime.pendingApproval;
      if (stateRef.current.scene === 'session' && pending) {
        const actionMap: Record<string, ApprovalDecision> = {
          '1': 'once',
          '2': 'session',
          '3': 'always',
          '4': 'deny',
        };
        const action = actionMap[event.key];
        if (action && (action !== 'always' || pending.allowAlways !== false)) {
          event.preventDefault();
          handleApproval(action);
          return;
        }
      }
      if (stateRef.current.scene === 'tasks' && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        const list = stateRef.current.runtime.tasks;
        if (list.length === 0) return;
        event.preventDefault();
        const curIdx = Math.max(
          0,
          list.findIndex(item => item.id === selectedTaskId),
        );
        const delta = event.key === 'ArrowRight' ? 1 : -1;
        setSelectedTaskId(list[(curIdx + delta + list.length) % list.length]!.id);
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isStreaming, selectedTaskId, locale]);

  const handleResetAll = () => {
    clearStreamTimers();
    setIsStreaming(false);
    setModeId('default');
    setScene('session');
    setPromptInput('');
    setMcpQuery('');
    setSelectedTaskId('bg-01');
    setTaskInstructInput('');
    setFollowUpNotice(null);
    setRuntime(createInitialTuiState(locale));
    toast.info(isVi ? 'Đã khôi phục phiên TUI mặc định.' : 'Reset TUI session to initial state.');
  };

  const cycleModel = () => {
    const nextModel = TUI_MODELS[(TUI_MODELS.indexOf(runtime.modelId) + 1) % TUI_MODELS.length]!;
    setRuntime(prev => ({...prev, modelId: nextModel}));
    toast.info(`model: ${nextModel}`);
  };

  const cycleEffort = () => {
    const nextEffort = TUI_EFFORTS[(TUI_EFFORTS.indexOf(runtime.effort) + 1) % TUI_EFFORTS.length]!;
    setRuntime(prev => ({...prev, effort: nextEffort}));
    toast.info(`effort: ${nextEffort}`);
  };

  const handleMcpOAuthRefresh = (server: McpServerItem) => {
    const line = isVi
      ? `${server.name}: Đã làm mới OAuth PKCE token & lưu vào OS Keyring (hết hạn sau 3600s)`
      : `${server.name}: Refreshed OAuth PKCE token in OS Keyring (expires in 3600s)`;
    setRuntime(prev => ({
      ...prev,
      mcpServers: prev.mcpServers.map(srv => (srv.id === server.id ? {...srv, enabled: true} : srv)),
      mcpDoctorReport: {server: server.name, ok: true, line},
    }));
    toast.success(isVi ? `Đã làm mới OAuth: ${server.name}` : `OAuth refreshed: ${server.name}`);
  };

  const handleInstallRegistryMcp = (candidate: McpServerItem) => {
    setRuntime(prev => {
      if (prev.mcpServers.some(s => s.id === candidate.id)) return prev;
      return {
        ...prev,
        mcpServers: [...prev.mcpServers, candidate],
        mcpDoctorReport: {
          server: candidate.name,
          ok: true,
          line: isVi
            ? `Đã cài '${candidate.name}' từ MCP Registry vào ~/.cosmew/mcp.json (${candidate.toolsCount} công cụ)`
            : `Installed '${candidate.name}' from MCP Registry into ~/.cosmew/mcp.json (${candidate.toolsCount} tools)`,
        },
      };
    });
    toast.success(`+ ${candidate.name}`);
  };

  const handleSpawnSubagentTask = () => {
    const newTask = createSubagentTask(runtime.tasks, {
      target: isVi ? 'code-auditor (chế độ plan)' : 'code-auditor (plan)',
      status: 'inspecting',
      elapsedSec: 0.4,
      parentTurn: runtime.turnCount,
      logs: id =>
        isVi
          ? [
              `[subagent:${id}] khởi chạy trong ngữ cảnh /plan chỉ đọc cô lập`,
              '[read] packages/core/src/tool-dispatcher.ts (dòng 1-64)',
              'Đang chờ chỉ thị tiếp [i] hoặc hoàn tất kiểm tra...',
            ]
          : [
              `[subagent:${id}] started in isolated /plan read-only context`,
              '[read] packages/core/src/tool-dispatcher.ts (lines 1-64)',
              'Awaiting follow-up instruction [i] or completing audit...',
            ],
    });
    setRuntime(prev => ({...prev, tasks: [...prev.tasks, newTask]}));
    setSelectedTaskId(newTask.id);
    setFollowUpNotice(null);
    toast.success(isVi ? `Đã phái ${newTask.id}` : `${newTask.id} spawned`);
  };

  const handleStopTask = (taskId: string) => {
    setRuntime(prev => ({
      ...prev,
      tasks: prev.tasks.map(task =>
        task.id === taskId
          ? {
              ...task,
              status: 'stopped',
              logs: [...task.logs, isVi ? '[x] Đã dừng theo lệnh người dùng.' : '[x] Stopped by user command.'],
            }
          : task,
      ),
    }));
  };

  const handleInstructTask = (taskId: string) => {
    const res = sendSubagentFollowUp(stateRef.current.runtime.tasks, taskId, taskInstructInput, locale);
    if (!res.accepted) {
      setFollowUpNotice({taskId, tone: 'warn', text: res.notice});
      toast.warning(res.notice);
      return;
    }
    setTaskInstructInput('');
    setRuntime(prev => ({...prev, tasks: res.tasks}));
    setFollowUpNotice({taskId, tone: 'success', text: res.notice});
  };

  const gateMessage =
    modeId === 'default'
      ? (runtime.pendingApproval?.summary[locale] ?? '')
      : modeId === 'acceptEdits'
        ? runtime.pendingApproval?.capability === 'bash'
          ? runtime.pendingApproval.summary[locale]
          : isVi
            ? 'Đã tự duyệt sửa file trong workspace · chỉ hỏi lệnh shell'
            : 'Workspace file edit auto-approved · shell command still prompts'
        : isVi
          ? 'Đang ở chế độ /plan · chặn mọi sửa file & thực thi shell'
          : 'Active /plan policy · all mutations and shell commands denied';

  const tuiStyle = {
    '--tui-bg': activeTheme.bg,
    '--tui-panel': activeTheme.panel,
    '--tui-elevated': activeTheme.elevated,
    '--tui-fg': activeTheme.fg,
    '--tui-muted': activeTheme.muted,
    '--tui-accent': activeTheme.accent,
    '--tui-border': activeTheme.border,
    '--tui-diff-add': activeTheme.diffAdded,
    '--tui-diff-remove': activeTheme.diffRemoved,
    '--tui-info': activeTheme.info,
    '--tui-mode': activeTheme.mode === 'light' ? activeMode.lightColor : activeMode.darkColor,
  } as CSSProperties;

  return (
    <Card
      ref={showcaseRef}
      data-tui-showcase
      tabIndex={-1}
      style={tuiStyle}
      className="relative gap-0 overflow-hidden rounded-2xl border border-border bg-(--tui-bg) py-0 font-mono text-(--tui-fg) shadow-[0_8px_24px_-12px_rgba(20,22,26,0.08)] focus:outline-none dark:shadow-[0_14px_34px_-16px_rgba(0,0,0,0.42)]"
    >
      {/* Top window bar */}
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
            SQLite WAL · Keyring OK · Prompt {runtime.promptKb.toFixed(1)} KB · {runtime.turnCount}{' '}
            {isVi ? 'lượt' : 'turns'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="xs"
            data-testid="tui-reset-btn"
            onClick={handleResetAll}
            className={PILL_BTN_CLS}
          >
            <RotateCcw className="size-3" />
            <span>{t.simulator.replayStream}</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => setStarsOn(s => !s)}
            className={PILL_BTN_CLS}
          >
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
                onClick={() => setThemeId(preset.id)}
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

      <div className="relative p-6 sm:p-7">
        {starsOn ? (
          <pre
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-6 top-4 overflow-hidden text-[11px] leading-[1.35] whitespace-pre text-(--tui-muted) opacity-20 select-none"
          >
            {'  .       +         .             *       .        +         .\n' +
              '      *       .          +            .        .        *     \n' +
              '  .        .      +          *     .       +        .         '}
          </pre>
        ) : null}

        {/* Mascot + Interactive Header Badges */}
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
                onClick={cycleModel}
                title={isVi ? 'Bấm để đổi model API' : 'Click to switch direct model API'}
                className="cursor-pointer rounded-full border border-(--tui-border) bg-(--tui-panel) px-2.5 py-0.5 text-[11px] text-(--tui-fg) transition-colors hover:border-(--tui-accent)"
              >
                model: <span className="text-(--tui-accent)">{runtime.modelId}</span>
              </button>
              <button
                type="button"
                data-testid="tui-effort-badge"
                onClick={cycleEffort}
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
                onClick={() => submitInput('/sandbox')}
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

        {/* 3 Real Interactive Scenes */}
        <Tabs value={scene} onValueChange={value => setScene(value as TuiSceneId)} className="relative z-10 mt-5 gap-4">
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
                    onClick={cancelStream}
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
                      onClick={() => handleApproval(btn.action)}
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
                      onClick={() => handleApproval('always')}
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
                    onClick={() => handleApproval('deny')}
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
                        onClick={() => pickCompletion(item)}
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
                  onChange={e => setPromptInput(e.target.value)}
                  onFocus={() => {
                    if (blurTimerRef.current !== null) {
                      window.clearTimeout(blurTimerRef.current);
                      blurTimerRef.current = null;
                    }
                    if (completions.length > 0) setShowCompletions(true);
                  }}
                  onBlur={e => {
                    if (autocompletePopupRef.current?.contains(e.relatedTarget as Node | null)) return;
                    if (blurTimerRef.current !== null) window.clearTimeout(blurTimerRef.current);
                    blurTimerRef.current = window.setTimeout(() => {
                      setShowCompletions(false);
                      blurTimerRef.current = null;
                    }, 180);
                  }}
                  onKeyDown={handlePromptKeyDown}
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
                  onClick={() => submitInput(promptInput)}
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
                    onClick={() => {
                      if (chip.runNow) {
                        submitInput(chip.value);
                      } else {
                        setPromptInput(prev => `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}${chip.value}`);
                        promptInputRef.current?.focus();
                      }
                    }}
                    className="cursor-pointer rounded-full border border-(--tui-border) bg-(--tui-panel) px-2.5 py-0.5 text-(--tui-muted) transition-colors hover:border-(--tui-accent) hover:text-(--tui-fg)"
                  >
                    {chip.label}
                  </button>
                ))}
              </div>
            </div>
          </TabsContent>

          <McpScenePanel
            locale={locale}
            runtime={runtime}
            mcpQuery={mcpQuery}
            onMcpQueryChange={setMcpQuery}
            onToggleServer={serverId =>
              setRuntime(prev => ({
                ...prev,
                mcpServers: prev.mcpServers.map(srv => (srv.id === serverId ? {...srv, enabled: !srv.enabled} : srv)),
              }))
            }
            onDoctor={srv =>
              setRuntime(prev => ({
                ...prev,
                mcpDoctorReport: buildMcpDoctorReport(prev.mcpServers, srv.name, locale),
              }))
            }
            onOAuthRefresh={handleMcpOAuthRefresh}
            onInstallRegistry={handleInstallRegistryMcp}
            onRemoveRegistry={serverId =>
              setRuntime(prev => ({...prev, mcpServers: prev.mcpServers.filter(s => s.id !== serverId)}))
            }
          />

          <TasksScenePanel
            locale={locale}
            tasks={runtime.tasks}
            detailsOpen={runtime.detailsOpen}
            selectedTaskId={selectedTaskId}
            taskInstructInput={taskInstructInput}
            followUpNotice={followUpNotice}
            onSelectTask={setSelectedTaskId}
            onSpawnSubagent={handleSpawnSubagentTask}
            onStopTask={handleStopTask}
            onInstructInputChange={setTaskInstructInput}
            onInstructTask={handleInstructTask}
          />
        </Tabs>

        {/* Interactive Status Footer */}
        <div className="relative z-10 mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-(--tui-border) pt-4 text-[11.5px]">
          <Button
            type="button"
            variant="outline"
            size="xs"
            data-testid="tui-mode-btn"
            onClick={cyclePermissionMode}
            title={t.simulator.shiftTabHint}
            className="shrink-0 rounded-full border-(--tui-mode) bg-(--tui-panel) px-3.5 py-1.5 font-mono text-(--tui-fg) shadow-none hover:bg-(--tui-elevated)"
          >
            <span className="size-2 rounded-full bg-(--tui-mode)" />
            <span>
              mode: <strong>{activeMode.id}</strong>
            </span>
            <span className="text-(--tui-mode)">[Shift+Tab]</span>
          </Button>

          <span className="min-w-[200px] flex-1 leading-snug text-(--tui-muted)">{activeMode.summary[locale]}</span>

          <div className="flex flex-wrap items-center gap-2 text-[11px] text-(--tui-muted)">
            <button
              type="button"
              data-testid="tui-ctrl-o-btn"
              onClick={toggleDetails}
              className={
                runtime.detailsOpen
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
              onClick={spawnBackgroundShell}
              className="cursor-pointer rounded border border-transparent px-1.5 py-0.5 hover:border-(--tui-border) hover:text-(--tui-fg)"
            >
              {isVi ? 'Ctrl+B chạy nền' : 'Ctrl+B background'}
            </button>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              data-testid="tui-help-btn"
              onClick={() => {
                setScene('session');
                submitInput('/help');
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
