import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {CornerDownLeft, Plus, RotateCcw, Search, Shield, Square, Star, Terminal as TerminalIcon, X} from 'lucide-react';
import {toast} from 'sonner';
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
import {
  REGISTRY_CANDIDATES,
  TUI_EFFORTS,
  TUI_MODELS,
  applyTuiCompletion,
  buildPromptTurn,
  createInitialTuiState,
  executeSlashCommand,
  getTuiCompletions,
  nextTuiEntryId,
  resolvePendingApproval,
  type CompletionItem,
  type McpServerItem,
  type TaskItem,
  type TuiRuntimeState,
} from '@/lib/tui-runtime';

interface TuiShowcaseSectionProps {
  locale: Locale;
}

interface PixelCell {
  x: number;
  y: number;
}

function decodeHalfBlockFrame(frame: readonly string[]): PixelCell[] {
  const cells: PixelCell[] = [];
  for (let row = 0; row < frame.length; row++) {
    const line = frame[row] ?? '';
    const chars = [...line];
    for (let col = 0; col < chars.length; col++) {
      const ch = chars[col];
      if (ch === '█' || ch === '▀') {
        cells.push({x: col, y: row * 2});
      }
      if (ch === '█' || ch === '▄') {
        cells.push({x: col, y: row * 2 + 1});
      }
    }
  }
  return cells;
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
  const [historyCursor, setHistoryCursor] = useState<number>(-1);
  const [isStreaming, setIsStreaming] = useState(false);

  const [mcpQuery, setMcpQuery] = useState('');
  const [selectedTaskId, setSelectedTaskId] = useState<string>('bg-01');
  const [taskInstructInput, setTaskInstructInput] = useState('');

  const showcaseRef = useRef<HTMLDivElement>(null);
  const transcriptScrollRef = useRef<HTMLDivElement>(null);
  const promptInputRef = useRef<HTMLInputElement>(null);
  const streamTimersRef = useRef<number[]>([]);
  const suppressNextPopupRef = useRef(false);

  const stateRef = useRef({runtime, modeId, themeId, scene});
  stateRef.current = {runtime, modeId, themeId, scene};

  const activeTheme = TUI_THEME_PRESETS.find(item => item.id === themeId) ?? TUI_THEME_PRESETS[0]!;
  const activeMode = PERMISSION_MODES.find(item => item.id === modeId) ?? PERMISSION_MODES[0]!;
  const modeColor = activeTheme.mode === 'light' ? activeMode.lightColor : activeMode.darkColor;

  const mascotPixels = useMemo(
    () => decodeHalfBlockFrame(COSMEW_MASCOT_FRAMES[mascotFrame] ?? COSMEW_MASCOT_FRAMES[0]!),
    [mascotFrame],
  );

  const completions = useMemo(() => getTuiCompletions(promptInput, locale), [promptInput, locale]);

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
    for (const id of streamTimersRef.current) {
      window.clearTimeout(id);
    }
    streamTimersRef.current = [];
  };

  useEffect(() => clearStreamTimers, []);

  // Internal scroll only — never calls window scrollIntoView
  useEffect(() => {
    const el = transcriptScrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [runtime.entries.length, runtime.pendingApproval?.id, runtime.detailsOpen, isStreaming]);

  useEffect(() => {
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduced) return;
    const timer = window.setInterval(() => {
      setMascotFrame(prev => (prev + 1) % COSMEW_MASCOT_FRAMES.length);
    }, COSMEW_MASCOT_FRAME_MS);
    return () => window.clearInterval(timer);
  }, []);

  // Live background /tasks ticker
  useEffect(() => {
    const timer = window.setInterval(() => {
      setRuntime(prev => {
        const hasRunning = prev.tasks.some(task => task.status === 'running');
        if (!hasRunning) return prev;
        return {
          ...prev,
          tasks: prev.tasks.map(task => {
            if (task.status !== 'running') return task;
            const nextElapsed = Number((task.elapsedSec + 0.4).toFixed(1));
            if (nextElapsed >= 6.4) {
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
            }
            return {...task, elapsedSec: nextElapsed};
          }),
        };
      });
    }, 400);
    return () => window.clearInterval(timer);
  }, [isVi]);

  const cyclePermissionMode = () => {
    const current = stateRef.current.modeId;
    const next = nextPermissionModeId(current);
    setModeId(next);
    setRuntime(prev => {
      const hadPendingAndLocked = next === 'plan' && prev.pendingApproval !== null;
      const hadGrants = prev.sessionGrants.length > 0;
      const extraEntries =
        hadPendingAndLocked || hadGrants
          ? [
              {
                id: nextTuiEntryId('out'),
                kind: 'output' as const,
                tone: 'warn' as const,
                lines: [
                  isVi
                    ? `Đổi sang mode '${next}': thu hồi ${prev.sessionGrants.length} session grant${hadPendingAndLocked ? ' và từ chối prompt đang chờ' : ''}.`
                    : `Switched to mode '${next}': revoked ${prev.sessionGrants.length} session grant(s)${hadPendingAndLocked ? ' and denied pending prompt' : ''}.`,
                ],
              },
            ]
          : [];
      return {
        ...prev,
        sessionGrants: [],
        pendingApproval: next === 'plan' ? null : prev.pendingApproval,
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
    const bgCount = stateRef.current.runtime.tasks.filter(item => item.kind === 'shell').length + 1;
    const newId = `bg-0${bgCount}`;
    const newTask: TaskItem = {
      id: newId,
      kind: 'shell',
      label: 'shell (Ctrl+B)',
      target: 'bun test apps/web --bail',
      status: 'running',
      elapsedSec: 0.1,
      logs: [
        `$ bun test apps/web --bail`,
        `[ToolDispatcher] moved command to background /tasks (${newId})`,
        'running test files...',
      ],
      rawPayload: `{"taskId":"${newId}","trigger":"Ctrl+B","sandbox":${stateRef.current.runtime.sandboxEnabled}}`,
    };
    setRuntime(prev => ({
      ...prev,
      tasks: [...prev.tasks, newTask],
      entries: [
        ...prev.entries,
        {
          id: nextTuiEntryId('out'),
          kind: 'output',
          tone: 'neutral',
          lines: [
            isVi
              ? `Ctrl+B: Đã đẩy lệnh '${newTask.target}' xuống nền (${newId}). Mở tab /tasks để theo dõi.`
              : `Ctrl+B: Moved '${newTask.target}' to background (${newId}). Open /tasks to inspect.`,
          ],
        },
      ],
    }));
    setSelectedTaskId(newId);
    toast.info(isVi ? `Đã đẩy ${newId} xuống nền (Ctrl+B)` : `Moved ${newId} to background (Ctrl+B)`);
  };

  const handleApproval = (action: 'once' | 'session' | 'deny') => {
    const approval = stateRef.current.runtime.pendingApproval;
    if (!approval) return;

    if (action !== 'deny' && stateRef.current.modeId === 'plan') {
      setRuntime(prev => ({
        ...prev,
        pendingApproval: null,
        entries: [
          ...prev.entries,
          {
            id: nextTuiEntryId('out'),
            kind: 'output',
            tone: 'error',
            lines: [t.simulator.deniedOutput],
          },
        ],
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
      entries: [...prev.entries, res.entry],
    }));

    if (action === 'deny') {
      toast.warning(isVi ? 'Đã từ chối thực thi.' : 'Execution denied.');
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
        {
          id: nextTuiEntryId('out'),
          kind: 'output',
          tone: 'warn',
          lines: [isVi ? '[Esc] Đã ngắt lượt chạy hiện tại.' : '[Esc] Interrupted active turn.'],
        },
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

    const t1 = window.setTimeout(() => {
      setRuntime(prev => ({
        ...prev,
        entries: [...prev.entries, plan.thinkingEntry],
      }));
    }, 160);

    const t2 = window.setTimeout(() => {
      setRuntime(prev => ({
        ...prev,
        entries: [...prev.entries, plan.toolEntry],
      }));
    }, 340);

    const t3 = window.setTimeout(() => {
      setRuntime(prev => {
        const appended = [
          ...(plan.diffEntry ? [plan.diffEntry] : []),
          ...(plan.outcomeEntry ? [plan.outcomeEntry] : []),
        ];
        return {
          ...prev,
          outputTokens: prev.outputTokens + plan.tokenDelta.output,
          pendingApproval: plan.nextPendingApproval !== undefined ? plan.nextPendingApproval : prev.pendingApproval,
          entries: [...prev.entries, ...appended],
        };
      });
      setIsStreaming(false);
    }, 560);

    streamTimersRef.current = [t1, t2, t3];
  };

  const pickCompletion = (item: CompletionItem) => {
    const nextText = applyTuiCompletion(promptInput, item);
    const keepOpenForArgs = nextText.endsWith(' ') && nextText.trimStart().startsWith('/');
    suppressNextPopupRef.current = !keepOpenForArgs;
    setPromptInput(nextText);
    promptInputRef.current?.focus();
    const nextMatches = getTuiCompletions(nextText, locale);
    setShowCompletions(nextMatches.length > 0 && keepOpenForArgs);
  };

  const handlePromptKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (showCompletions && completions.length > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setSelectedCompletionIdx(i => (i + 1) % completions.length);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setSelectedCompletionIdx(i => (i - 1 + completions.length) % completions.length);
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

  // Safe scoped shortcuts inside TUI showcase
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (document.querySelector('[role="dialog"]')) return;
      const activeEl = document.activeElement;
      const container = showcaseRef.current;
      const isInside = Boolean(container && activeEl && container.contains(activeEl));
      const isTyping = activeEl instanceof HTMLInputElement || activeEl instanceof HTMLTextAreaElement;

      if (event.shiftKey && event.key === 'Tab') {
        if (isInside || activeEl === document.body) {
          event.preventDefault();
          cyclePermissionMode();
        }
        return;
      }

      if (!isInside && activeEl !== document.body) return;

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'o') {
        if (isInside || activeEl === document.body) {
          event.preventDefault();
          toggleDetails();
        }
        return;
      }

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'b') {
        if (isInside || activeEl === document.body) {
          event.preventDefault();
          spawnBackgroundShell();
        }
        return;
      }

      if (event.ctrlKey && event.key.toLowerCase() === 'l' && isInside) {
        event.preventDefault();
        submitInput('/clear');
        return;
      }

      if (event.key === 'Escape' && isInside) {
        if (isStreaming) {
          event.preventDefault();
          cancelStream();
        } else if (stateRef.current.runtime.pendingApproval && !isTyping) {
          event.preventDefault();
          handleApproval('deny');
        }
        return;
      }

      if (isInside && !isTyping) {
        if (stateRef.current.scene === 'session' && stateRef.current.runtime.pendingApproval) {
          if (event.key === '1') {
            event.preventDefault();
            handleApproval('once');
            return;
          }
          if (event.key === '2') {
            event.preventDefault();
            handleApproval('session');
            return;
          }
          if (event.key === '3') {
            event.preventDefault();
            handleApproval('deny');
            return;
          }
        }

        if (stateRef.current.scene === 'tasks' && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
          const list = stateRef.current.runtime.tasks;
          if (list.length > 0) {
            event.preventDefault();
            const curIdx = Math.max(
              0,
              list.findIndex(item => item.id === selectedTaskId),
            );
            const nextIdx =
              event.key === 'ArrowRight' ? (curIdx + 1) % list.length : (curIdx - 1 + list.length) % list.length;
            setSelectedTaskId(list[nextIdx]!.id);
          }
        }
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
    setRuntime(createInitialTuiState(locale));
    toast.info(isVi ? 'Đã khôi phục phiên TUI mặc định.' : 'Reset TUI session to initial state.');
  };

  const cycleModel = () => {
    const idx = TUI_MODELS.indexOf(runtime.modelId);
    const nextModel = TUI_MODELS[(idx + 1) % TUI_MODELS.length]!;
    setRuntime(prev => ({...prev, modelId: nextModel}));
    toast.info(`model: ${nextModel}`);
  };

  const cycleEffort = () => {
    const idx = TUI_EFFORTS.indexOf(runtime.effort);
    const nextEffort = TUI_EFFORTS[(idx + 1) % TUI_EFFORTS.length]!;
    setRuntime(prev => ({...prev, effort: nextEffort}));
    toast.info(`effort: ${nextEffort}`);
  };

  const toggleSandboxHeader = () => {
    submitInput('/sandbox');
  };

  // Interactive /mcp handlers
  const handleToggleMcpServer = (serverId: string) => {
    setRuntime(prev => ({
      ...prev,
      mcpServers: prev.mcpServers.map(srv => (srv.id === serverId ? {...srv, enabled: !srv.enabled} : srv)),
    }));
  };

  const handleMcpDoctor = (server: McpServerItem) => {
    const ok = server.enabled;
    const line = ok
      ? isVi
        ? `${server.name}: Kết nối ổn định · ${server.toolsCount} tools · ${server.authKind === 'oauth' ? 'OAuth token hợp lệ (OS Keyring)' : 'schema hợp lệ (<= 8 KiB)'}`
        : `${server.name}: Connection OK · ${server.toolsCount} tools · ${server.authKind === 'oauth' ? 'OAuth token valid (OS Keyring)' : 'schema bounded (<= 8 KiB)'}`
      : isVi
        ? `${server.name}: Đang tắt — hãy bật trước khi chạy kiểm tra`
        : `${server.name}: Currently disabled — enable before running checks`;
    setRuntime(prev => ({
      ...prev,
      mcpDoctorReport: {server: server.name, ok, line},
    }));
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
    toast.success(`OAuth refreshed: ${server.name}`);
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
            ? `Đã cài '${candidate.name}' từ MCP Registry vào ~/.cosmew/mcp.json (${candidate.toolsCount} tools)`
            : `Installed '${candidate.name}' from MCP Registry into ~/.cosmew/mcp.json (${candidate.toolsCount} tools)`,
        },
      };
    });
    toast.success(`+ ${candidate.name}`);
  };

  const handleRemoveRegistryMcp = (serverId: string) => {
    setRuntime(prev => ({
      ...prev,
      mcpServers: prev.mcpServers.filter(s => s.id !== serverId),
    }));
  };

  // Interactive /tasks handlers
  const handleSpawnSubagentTask = () => {
    const count = runtime.tasks.filter(item => item.kind === 'subagent').length + 1;
    const newId = `ag-0${count}`;
    const newTask: TaskItem = {
      id: newId,
      kind: 'subagent',
      label: 'subagent',
      target: 'code-auditor (plan)',
      status: 'inspecting',
      elapsedSec: 0.4,
      logs: [
        `[subagent:${newId}] started in isolated /plan read-only context`,
        '[read] packages/core/src/tool-dispatcher.ts (lines 1-64)',
        'Awaiting follow-up instruction [i] or completing audit...',
      ],
      rawPayload: `{"conversationId":"${newId}","mode":"plan","parentTurn":${runtime.turnCount}}`,
    };
    setRuntime(prev => ({...prev, tasks: [...prev.tasks, newTask]}));
    setSelectedTaskId(newId);
    toast.success(`${newId} spawned`);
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
    const text = taskInstructInput.trim();
    if (!text) return;
    setTaskInstructInput('');
    setRuntime(prev => ({
      ...prev,
      tasks: prev.tasks.map(task =>
        task.id === taskId
          ? {
              ...task,
              status: 'completed',
              logs: [
                ...task.logs,
                `[user -> ${task.id}] ${text}`,
                isVi
                  ? `[${task.id}] Đã kiểm tra xong theo chỉ thị: 0 rò rỉ sandbox/symlink, mọi test liên quan xanh.`
                  : `[${task.id}] Verified follow-up instruction: 0 sandbox/symlink violations, checks green.`,
              ],
            }
          : task,
      ),
    }));
  };

  const availableRegistry = REGISTRY_CANDIDATES.filter(cand => !runtime.mcpServers.some(srv => srv.id === cand.id));

  const searchableTools = useMemo(() => {
    const q = mcpQuery.trim().toLowerCase();
    const list: Array<{fqn: string; server: string; enabled: boolean}> = [];
    for (const srv of runtime.mcpServers) {
      for (const tool of srv.sampleTools) {
        const fqn = `mcp__${srv.name}__${tool}`;
        if (!q || fqn.toLowerCase().includes(q) || srv.name.toLowerCase().includes(q)) {
          list.push({fqn, server: srv.name, enabled: srv.enabled});
        }
      }
    }
    return list;
  }, [runtime.mcpServers, mcpQuery]);

  const selectedTask = runtime.tasks.find(item => item.id === selectedTaskId) ?? runtime.tasks[0]!;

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

  const quickChips = useMemo(
    () => [
      {label: '/sandbox', value: '/sandbox', runNow: true},
      {label: '/review', value: '/review', runNow: true},
      {label: '/usage', value: '/usage', runNow: true},
      {label: '/compact', value: '/compact', runNow: true},
      {label: '/doctor', value: '/doctor', runNow: true},
      {label: '@tool-policy.ts', value: '@packages/security/src/tool-policy.ts ', runNow: false},
      {
        label: isVi ? 'Vá DNS proxy sandbox' : 'Patch DNS rebinding check',
        value: isVi
          ? 'Vá kiểm tra DNS rebinding trong @packages/security/src/sandbox-proxy.ts'
          : 'Patch DNS rebinding check in @packages/security/src/sandbox-proxy.ts',
        runNow: true,
      },
    ],
    [isVi],
  );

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
    '--tui-mode': modeColor,
  } as CSSProperties;

  return (
    <Card
      ref={showcaseRef}
      data-tui-showcase
      style={tuiStyle}
      className="relative gap-0 overflow-hidden rounded-2xl border border-border bg-(--tui-bg) py-0 font-mono text-(--tui-fg) shadow-[0_8px_24px_-12px_rgba(20,22,26,0.08)] dark:shadow-[0_14px_34px_-16px_rgba(0,0,0,0.42)]"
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
            SQLite WAL · Keyring OK · Prompt {runtime.promptKb.toFixed(1)} KB · {runtime.turnCount} turns
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="xs"
            data-testid="tui-reset-btn"
            onClick={handleResetAll}
            className="rounded-full border-(--tui-border) bg-(--tui-bg) px-3 text-(--tui-muted) shadow-none hover:border-(--tui-accent) hover:text-(--tui-fg)"
          >
            <RotateCcw className="size-3" />
            <span>{t.simulator.replayStream}</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => setStarsOn(s => !s)}
            className="rounded-full border-(--tui-border) bg-(--tui-bg) px-3 text-(--tui-muted) shadow-none hover:border-(--tui-accent) hover:text-(--tui-fg)"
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
            aria-label="Cosmew ASCII cat mascot"
            className="h-11 w-[50px] shrink-0 text-(--tui-accent)"
          >
            {mascotPixels.map(cell => (
              <rect key={`${cell.x}-${cell.y}`} x={cell.x} y={cell.y} width={1} height={1} fill="currentColor" />
            ))}
          </svg>

          <div className="flex min-w-[240px] flex-1 flex-col gap-2">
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
                  grants: {runtime.sessionGrants.length} session
                </Badge>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs text-(--tui-muted)">
              <span>{isVi ? 'Bàn làm việc yên tĩnh. Câu trả lời rõ ràng.' : 'Quiet desk. Clear answers.'}</span>
              <button
                type="button"
                data-testid="tui-sandbox-toggle"
                onClick={toggleSandboxHeader}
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
              {runtime.entries.map(entry => {
                if (entry.kind === 'user') {
                  return (
                    <div key={entry.id} className="pt-1 text-[12.5px] font-medium text-(--tui-fg)">
                      <span className="mr-2 text-(--tui-accent)">&gt;</span>
                      <span>{entry.text}</span>
                    </div>
                  );
                }

                if (entry.kind === 'thinking') {
                  return (
                    <div key={entry.id} className="space-y-1 text-(--tui-muted)">
                      <div>* {entry.summary}</div>
                      {runtime.detailsOpen ? (
                        <div className="border-l border-(--tui-border) pl-3 text-[11px] opacity-90">{entry.detail}</div>
                      ) : null}
                    </div>
                  );
                }

                if (entry.kind === 'tool') {
                  return (
                    <div key={entry.id} className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2 text-(--tui-info)">
                        <span className="font-semibold">{entry.badge}</span>
                        <span>{entry.summary}</span>
                        <span className="text-(--tui-muted)">· {entry.latency}</span>
                      </div>
                      {runtime.detailsOpen ? (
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
                  return (
                    <div
                      key={entry.id}
                      className="overflow-hidden rounded-xl border border-(--tui-border) bg-(--tui-bg) text-xs"
                    >
                      <div className="border-b border-(--tui-border) px-3 py-1.5 text-[11px] text-(--tui-muted)">
                        apply_patch · {entry.file}
                      </div>
                      {entry.removed.map((line, idx) => (
                        <div
                          key={`rm-${idx}`}
                          className="bg-[color-mix(in_srgb,var(--tui-diff-remove)_14%,transparent)] px-3 py-1 text-(--tui-diff-remove)"
                        >
                          {line}
                        </div>
                      ))}
                      {entry.added.map((line, idx) => (
                        <div
                          key={`add-${idx}`}
                          className="bg-[color-mix(in_srgb,var(--tui-diff-add)_14%,transparent)] px-3 py-1 text-(--tui-diff-add)"
                        >
                          {line}
                        </div>
                      ))}
                    </div>
                  );
                }

                const toneClass =
                  entry.tone === 'success'
                    ? 'border-(--tui-diff-add)/45 bg-[color-mix(in_srgb,var(--tui-diff-add)_8%,transparent)] text-(--tui-diff-add)'
                    : entry.tone === 'error'
                      ? 'border-(--tui-diff-remove)/50 bg-[color-mix(in_srgb,var(--tui-diff-remove)_10%,transparent)] text-(--tui-diff-remove)'
                      : entry.tone === 'warn'
                        ? 'border-(--tui-accent)/45 bg-[color-mix(in_srgb,var(--tui-accent)_8%,transparent)] text-(--tui-accent)'
                        : 'border-(--tui-border) bg-(--tui-bg) text-(--tui-fg)';

                return (
                  <div key={entry.id} className={`space-y-1 rounded-xl border px-3.5 py-2.5 text-xs ${toneClass}`}>
                    {entry.lines.map((line, idx) => (
                      <div key={idx} className="leading-relaxed">
                        {line}
                      </div>
                    ))}
                  </div>
                );
              })}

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

            {/* Interactive Permission Approval Prompt */}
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
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    data-testid="tui-approve-once"
                    onClick={() => handleApproval('once')}
                    className="rounded-full border-(--tui-mode) bg-(--tui-bg) px-3.5 py-1 font-mono text-[11px] text-(--tui-fg) shadow-none hover:bg-(--tui-elevated)"
                  >
                    {t.simulator.allowOnceBtn}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    data-testid="tui-approve-session"
                    onClick={() => handleApproval('session')}
                    className="rounded-full border-(--tui-mode) bg-(--tui-bg) px-3.5 py-1 font-mono text-[11px] text-(--tui-fg) shadow-none hover:bg-(--tui-elevated)"
                  >
                    {t.simulator.allowSessionBtn}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    data-testid="tui-approve-deny"
                    onClick={() => handleApproval('deny')}
                    className="rounded-full border-(--tui-border) bg-(--tui-bg) px-3 py-1 font-mono text-[11px] text-(--tui-muted) shadow-none hover:border-(--tui-diff-remove) hover:text-(--tui-diff-remove)"
                  >
                    {isVi ? '[3] Từ chối [Esc]' : '[3] Deny [Esc]'}
                  </Button>
                </div>
              </div>
            ) : null}

            {/* Live Prompt Composer + Autocomplete + Quick-Try Chips */}
            <div className="relative space-y-2">
              {showCompletions && completions.length > 0 ? (
                <div
                  data-testid="tui-autocomplete-popup"
                  className="absolute right-0 bottom-full left-0 z-30 mb-1.5 overflow-hidden rounded-xl border border-(--tui-border) bg-(--tui-elevated) shadow-md"
                >
                  <div className="max-h-56 overflow-y-auto py-1">
                    {completions.map((item, idx) => {
                      const active = idx === selectedCompletionIdx;
                      return (
                        <button
                          key={`${item.kind}-${item.value}`}
                          type="button"
                          onMouseDown={e => {
                            e.preventDefault();
                            pickCompletion(item);
                          }}
                          className={
                            active
                              ? 'flex w-full cursor-pointer items-center justify-between gap-3 bg-(--tui-panel) px-3.5 py-1.5 text-left text-xs text-(--tui-accent)'
                              : 'flex w-full cursor-pointer items-center justify-between gap-3 px-3.5 py-1.5 text-left text-xs text-(--tui-fg) hover:bg-(--tui-panel)'
                          }
                        >
                          <span className="font-semibold">{item.label}</span>
                          <span className="truncate text-[11px] text-(--tui-muted)">{item.hint}</span>
                        </button>
                      );
                    })}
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
                    if (completions.length > 0) setShowCompletions(true);
                  }}
                  onBlur={() => {
                    window.setTimeout(() => setShowCompletions(false), 120);
                  }}
                  onKeyDown={handlePromptKeyDown}
                  placeholder={
                    isVi
                      ? 'Gõ prompt, lệnh /sandbox, @file, hoặc $skill... (Enter để chạy, Tab để gợi ý)'
                      : 'Type a prompt, /command, @file, or $skill... (Enter to run, Tab to complete)'
                  }
                  aria-label={isVi ? 'Ô nhập lệnh Cosmew TUI' : 'Cosmew TUI prompt composer'}
                  className="min-w-0 flex-1 bg-transparent font-mono text-xs text-(--tui-fg) placeholder:text-(--tui-muted)/70 focus:outline-none"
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

          {/* TAB 2: /mcp OAuth, Toggle, Doctor, Registry & tool_search */}
          <TabsContent value="mcp" className="mt-0 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-(--tui-info)">/mcp</span>
                <span className="text-(--tui-muted)">
                  ~/.cosmew/mcp.json ·{' '}
                  {isVi
                    ? `${runtime.mcpServers.filter(s => s.enabled).length}/${runtime.mcpServers.length} đang bật`
                    : `${runtime.mcpServers.filter(s => s.enabled).length}/${runtime.mcpServers.length} enabled`}
                </span>
              </div>

              <div className="flex items-center gap-1.5 rounded-lg border border-(--tui-border) bg-(--tui-panel) px-2.5 py-1">
                <Search className="size-3 text-(--tui-muted)" />
                <input
                  data-testid="mcp-tool-search"
                  type="text"
                  value={mcpQuery}
                  onChange={e => setMcpQuery(e.target.value)}
                  placeholder="tool_search (e.g. pull_request, trace)..."
                  className="w-52 bg-transparent font-mono text-[11px] text-(--tui-fg) placeholder:text-(--tui-muted)/70 focus:outline-none"
                />
              </div>
            </div>

            <div className="overflow-x-auto rounded-xl border border-(--tui-border) bg-(--tui-panel) text-xs">
              <div className="grid min-w-[600px] grid-cols-[110px_115px_1fr_95px_185px] gap-2 border-b border-(--tui-border) bg-(--tui-elevated) px-4 py-2 text-[11px] text-(--tui-muted)">
                <span>SERVER</span>
                <span>TRANSPORT</span>
                <span>CATALOG</span>
                <span>STATUS</span>
                <span>{isVi ? 'THAO TÁC' : 'ACTIONS'}</span>
              </div>
              {runtime.mcpServers.map(srv => (
                <div
                  key={srv.id}
                  data-testid={`mcp-row-${srv.id}`}
                  className="grid min-w-[600px] grid-cols-[110px_115px_1fr_95px_185px] items-center gap-2 border-b border-(--tui-border) px-4 py-2 last:border-b-0"
                >
                  <span className="font-medium text-(--tui-fg)">{srv.name}</span>
                  <span className="text-(--tui-muted)">{srv.transport}</span>
                  <span>
                    {srv.toolsCount} tools {srv.lazySearch ? '(tool_search)' : ''}
                  </span>
                  <span className={srv.enabled ? 'text-(--tui-diff-add)' : 'text-(--tui-muted)'}>
                    {srv.enabled ? 'connected' : 'disabled'}
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      data-testid={`mcp-toggle-${srv.id}`}
                      onClick={() => handleToggleMcpServer(srv.id)}
                      className="cursor-pointer rounded border border-(--tui-border) bg-(--tui-bg) px-2 py-0.5 text-[10.5px] text-(--tui-fg) hover:border-(--tui-accent)"
                    >
                      {srv.enabled ? (isVi ? 'Tắt' : 'Disable') : isVi ? 'Bật' : 'Enable'}
                    </button>
                    <button
                      type="button"
                      data-testid={`mcp-doctor-${srv.id}`}
                      onClick={() => handleMcpDoctor(srv)}
                      className="cursor-pointer rounded border border-(--tui-border) bg-(--tui-bg) px-2 py-0.5 text-[10.5px] text-(--tui-info) hover:border-(--tui-info)"
                    >
                      Doctor
                    </button>
                    {srv.authKind === 'oauth' ? (
                      <button
                        type="button"
                        onClick={() => handleMcpOAuthRefresh(srv)}
                        className="cursor-pointer rounded border border-(--tui-border) bg-(--tui-bg) px-2 py-0.5 text-[10.5px] text-(--tui-accent) hover:border-(--tui-accent)"
                      >
                        OAuth
                      </button>
                    ) : null}
                    {srv.installedFromRegistry ? (
                      <button
                        type="button"
                        aria-label={`Remove ${srv.name}`}
                        onClick={() => handleRemoveRegistryMcp(srv.id)}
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
                    onClick={() => handleInstallRegistryMcp(cand)}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-(--tui-border) bg-(--tui-panel) px-2.5 py-0.5 text-(--tui-fg) hover:border-(--tui-accent)"
                  >
                    <Plus className="size-3 text-(--tui-accent)" />
                    <span>
                      {cand.name} ({cand.transport.split(' ')[0]} · {cand.toolsCount} tools)
                    </span>
                  </button>
                ))}
              </div>
            ) : null}

            <div className="rounded-xl border border-(--tui-border) bg-(--tui-panel) px-3.5 py-2 text-[11px]">
              <div className="mb-1 text-(--tui-muted)">
                tool_search{' '}
                {mcpQuery ? `("${mcpQuery}")` : isVi ? '(mẫu tải lười ADR 0119)' : '(ADR 0119 lazy catalog)'}:
              </div>
              <div className="flex flex-wrap gap-1.5">
                {searchableTools.length > 0 ? (
                  searchableTools.map(item => (
                    <span
                      key={item.fqn}
                      className={
                        item.enabled
                          ? 'rounded border border-(--tui-border) bg-(--tui-bg) px-2 py-0.5 text-(--tui-info)'
                          : 'rounded border border-(--tui-border) bg-(--tui-bg) px-2 py-0.5 text-(--tui-muted) opacity-55'
                      }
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

          {/* TAB 3: /tasks Live Monitor + Subagent Inspector */}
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
                onClick={handleSpawnSubagentTask}
                className="rounded-full border-(--tui-border) bg-(--tui-panel) px-3 font-mono text-[11px] text-(--tui-fg) shadow-none hover:border-(--tui-accent)"
              >
                <Plus className="size-3 text-(--tui-accent)" />
                <span>{isVi ? 'Phái Subagent (/plan)' : 'Spawn Subagent (/plan)'}</span>
              </Button>
            </div>

            <div className="overflow-x-auto rounded-xl border border-(--tui-border) bg-(--tui-panel) text-xs">
              <div className="grid min-w-[520px] grid-cols-[80px_130px_1fr_135px] gap-2 border-b border-(--tui-border) bg-(--tui-elevated) px-4 py-2 text-[11px] text-(--tui-muted)">
                <span>ID</span>
                <span>KIND</span>
                <span>TARGET</span>
                <span>STATE</span>
              </div>
              {runtime.tasks.map(task => {
                const isSelected = selectedTask?.id === task.id;
                const stateColor =
                  task.status === 'running'
                    ? 'text-(--tui-diff-add)'
                    : task.status === 'inspecting'
                      ? 'text-(--tui-info)'
                      : task.status === 'stopped'
                        ? 'text-(--tui-diff-remove)'
                        : 'text-(--tui-diff-add)';
                return (
                  <button
                    key={task.id}
                    type="button"
                    data-testid={`task-row-${task.id}`}
                    onClick={() => setSelectedTaskId(task.id)}
                    className={
                      isSelected
                        ? 'grid w-full min-w-[520px] cursor-pointer grid-cols-[80px_130px_1fr_135px] gap-2 border-b border-(--tui-border) bg-(--tui-elevated) px-4 py-2 text-left last:border-b-0'
                        : 'grid w-full min-w-[520px] cursor-pointer grid-cols-[80px_130px_1fr_135px] gap-2 border-b border-(--tui-border) px-4 py-2 text-left transition-colors last:border-b-0 hover:bg-(--tui-bg)'
                    }
                  >
                    <span className="font-semibold text-(--tui-accent)">{task.id}</span>
                    <span className="text-(--tui-muted)">{task.label}</span>
                    <span className="truncate text-(--tui-fg)">{task.target}</span>
                    <span className={stateColor}>
                      {task.status} · {task.elapsedSec.toFixed(1)}s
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
                      onClick={() => handleStopTask(selectedTask.id)}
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
                  {runtime.detailsOpen ? (
                    <div className="mt-1.5 rounded border border-(--tui-border) bg-(--tui-bg) px-2.5 py-1.5 text-[10.5px] text-(--tui-info)">
                      payload: {selectedTask.rawPayload}
                    </div>
                  ) : null}
                </div>

                {selectedTask.kind === 'subagent' ? (
                  <div className="flex items-center gap-2 border-t border-(--tui-border) pt-2.5">
                    <input
                      data-testid="task-instruct-input"
                      type="text"
                      value={taskInstructInput}
                      onChange={e => setTaskInstructInput(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleInstructTask(selectedTask.id);
                        }
                      }}
                      placeholder={
                        isVi
                          ? `[i] Gửi chỉ thị tiếp cho ${selectedTask.id}...`
                          : `[i] Send follow-up instruction to ${selectedTask.id}...`
                      }
                      className="min-w-0 flex-1 rounded-lg border border-(--tui-border) bg-(--tui-bg) px-2.5 py-1 font-mono text-[11px] text-(--tui-fg) placeholder:text-(--tui-muted)/70 focus:border-(--tui-accent) focus:outline-none"
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      data-testid="task-instruct-submit"
                      onClick={() => handleInstructTask(selectedTask.id)}
                      disabled={!taskInstructInput.trim()}
                      className="rounded-lg border-(--tui-border) bg-(--tui-bg) px-2.5 py-1 font-mono text-[11px] text-(--tui-fg) shadow-none hover:border-(--tui-accent)"
                    >
                      {isVi ? 'Gửi' : 'Send'}
                    </Button>
                  </div>
                ) : null}
              </div>
            ) : null}
          </TabsContent>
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
    </Card>
  );
}
