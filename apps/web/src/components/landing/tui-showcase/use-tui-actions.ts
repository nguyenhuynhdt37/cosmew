import type {Dispatch, RefObject, SetStateAction} from 'react';
import {toast} from 'sonner';
import {nextPermissionModeId, type PermissionModeId, type TuiSceneId, type TuiThemePresetId} from '@/lib/cosmew-theme';
import {TRANSLATIONS} from '@/lib/i18n';
import type {Locale} from '@/lib/site-config';
import {
  TUI_EFFORTS,
  TUI_MODELS,
  adaptPendingApprovalForMode,
  buildPromptTurn,
  createInitialTuiState,
  createShellTask,
  executeSlashCommand,
  outEntry,
  resolvePendingApproval,
  type ApprovalDecision,
  type TranscriptEntry,
  type TuiRuntimeState,
} from '@/lib/tui/main';
import type {FollowUpNotice, ShowcaseStateSnapshot} from './types';
import {createWebSearchActions} from './use-web-search-actions';

export interface TuiActionsDeps {
  locale: Locale;
  runtime: TuiRuntimeState;
  isStreaming: boolean;
  stateRef: RefObject<ShowcaseStateSnapshot>;
  streamTimersRef: RefObject<number[]>;
  clearStreamTimers: () => void;
  setRuntime: Dispatch<SetStateAction<TuiRuntimeState>>;
  setModeId: Dispatch<SetStateAction<PermissionModeId>>;
  setThemeId: Dispatch<SetStateAction<TuiThemePresetId>>;
  setScene: Dispatch<SetStateAction<TuiSceneId>>;
  setPromptInput: Dispatch<SetStateAction<string>>;
  setShowCompletions: Dispatch<SetStateAction<boolean>>;
  setCommandHistory: Dispatch<SetStateAction<string[]>>;
  setHistoryCursor: Dispatch<SetStateAction<number>>;
  setIsStreaming: Dispatch<SetStateAction<boolean>>;
  setMcpQuery: Dispatch<SetStateAction<string>>;
  setSelectedTaskId: Dispatch<SetStateAction<string>>;
  setTaskInstructInput: Dispatch<SetStateAction<string>>;
  setFollowUpNotice: Dispatch<SetStateAction<FollowUpNotice | null>>;
}

export function createTuiActions(deps: TuiActionsDeps) {
  const {
    locale,
    runtime,
    isStreaming,
    stateRef,
    streamTimersRef,
    clearStreamTimers,
    setRuntime,
    setModeId,
    setThemeId,
    setScene,
    setPromptInput,
    setShowCompletions,
    setCommandHistory,
    setHistoryCursor,
    setIsStreaming,
    setMcpQuery,
    setSelectedTaskId,
    setTaskInstructInput,
    setFollowUpNotice,
  } = deps;
  const t = TRANSLATIONS[locale];
  const isVi = locale === 'vi';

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

  const toggleDiff = () => {
    setScene('session');
    setRuntime(prev => ({...prev, diffOpen: !prev.diffOpen}));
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
            ? `Ctrl+B: Đã đẩy lệnh '${newTask.target}' xuống nền (${newTask.id}). Mở /tasks để theo dõi.`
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
        diffOpen: res.nextDiffOpen ?? prev.diffOpen,
        promptKb: res.nextPromptKb ?? prev.promptKb,
        webSearch: res.nextWebSearch ?? prev.webSearch,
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
      historyItems: [
        {id: `h-${Date.now()}`, text: trimmed, scope: 'session', kind: 'prompt', age: {en: 'now', vi: 'vừa xong'}},
        ...prev.historyItems,
      ],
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
          diffOpen: plan.diffEntry ? true : prev.diffOpen,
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

  return {
    cyclePermissionMode,
    toggleDetails,
    toggleDiff,
    spawnBackgroundShell,
    handleApproval,
    cancelStream,
    submitInput,
    handleResetAll,
    cycleModel,
    cycleEffort,
    ...createWebSearchActions({locale, setRuntime}),
  };
}
