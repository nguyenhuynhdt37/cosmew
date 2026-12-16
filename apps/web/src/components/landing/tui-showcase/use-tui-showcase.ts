import {useEffect, useMemo, useRef, useState} from 'react';
import {
  COSMEW_MASCOT_FRAME_MS,
  PERMISSION_MODES,
  TUI_THEME_PRESETS,
  type PermissionModeId,
  type TuiSceneId,
  type TuiThemePresetId,
} from '@/lib/cosmew-theme';
import type {Locale} from '@/lib/site-config';
import {getQuickTryChips} from '@/lib/tui-scenarios';
import {createInitialTuiState, getTuiCompletions, type TuiRuntimeState} from '@/lib/tui/main';
import {DECODED_MASCOT_FRAMES, buildTuiStyle} from './constants';
import type {FollowUpNotice, ShowcaseStateSnapshot} from './types';
import {createMcpTasksActions} from './use-mcp-tasks-actions';
import {createTuiActions} from './use-tui-actions';
import {useTuiKeyboard} from './use-tui-keyboard';

export function useTuiShowcase(locale: Locale) {
  const isVi = locale === 'vi';

  const [themeId, setThemeId] = useState<TuiThemePresetId>('cosmew-dark');
  const [modeId, setModeId] = useState<PermissionModeId>('default');
  const [scene, setScene] = useState<TuiSceneId>('session');
  const [paletteOpen, setPaletteOpen] = useState(false);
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
  const [followUpNotice, setFollowUpNotice] = useState<FollowUpNotice | null>(null);
  const [isInView, setIsInView] = useState(false);

  const showcaseRef = useRef<HTMLDivElement>(null);
  const transcriptScrollRef = useRef<HTMLDivElement>(null);
  const promptInputRef = useRef<HTMLInputElement>(null);
  const autocompletePopupRef = useRef<HTMLDivElement>(null);
  const blurTimerRef = useRef<number | null>(null);
  const streamTimersRef = useRef<number[]>([]);
  const suppressNextPopupRef = useRef(false);

  const stateRef = useRef<ShowcaseStateSnapshot>({runtime, modeId, themeId, scene});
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

  const actions = {
    ...createTuiActions({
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
    }),
    ...createMcpTasksActions({
      locale,
      runtime,
      taskInstructInput,
      stateRef,
      setRuntime,
      setSelectedTaskId,
      setTaskInstructInput,
      setFollowUpNotice,
    }),
  };

  const acceptHistoryText = (text: string) => {
    setScene('session');
    setPromptInput(text);
    window.setTimeout(() => promptInputRef.current?.focus(), 20);
  };

  const runPaletteCommand = (cmd: string) => {
    if (cmd.endsWith(' ')) {
      setScene('session');
      setPromptInput(cmd);
      window.setTimeout(() => promptInputRef.current?.focus(), 20);
      return;
    }
    actions.submitInput(cmd);
  };

  const keyboard = useTuiKeyboard({
    locale,
    promptInput,
    completions,
    showCompletions,
    selectedCompletionIdx,
    commandHistory,
    historyCursor,
    isStreaming,
    selectedTaskId,
    showcaseRef,
    promptInputRef,
    autocompletePopupRef,
    blurTimerRef,
    suppressNextPopupRef,
    stateRef,
    setPromptInput,
    setShowCompletions,
    setSelectedCompletionIdx,
    setHistoryCursor,
    setSelectedTaskId,
    cyclePermissionMode: actions.cyclePermissionMode,
    toggleDetails: actions.toggleDetails,
    spawnBackgroundShell: actions.spawnBackgroundShell,
    openHistory: () => setScene('history'),
    openPalette: () => setPaletteOpen(true),
    submitInput: actions.submitInput,
    cancelStream: actions.cancelStream,
    handleApproval: actions.handleApproval,
  });

  const tuiStyle = buildTuiStyle(activeTheme, activeMode);

  return {
    themeId,
    setThemeId,
    activeTheme,
    scene,
    setScene,
    paletteOpen,
    setPaletteOpen,
    runtime,
    promptInput,
    setPromptInput,
    showCompletions,
    selectedCompletionIdx,
    isStreaming,
    mcpQuery,
    setMcpQuery,
    selectedTaskId,
    setSelectedTaskId,
    taskInstructInput,
    setTaskInstructInput,
    followUpNotice,
    showcaseRef,
    transcriptScrollRef,
    promptInputRef,
    autocompletePopupRef,
    activeMode,
    mascotPixels,
    completions,
    quickChips,
    tuiStyle,
    actions,
    acceptHistoryText,
    runPaletteCommand,
    keyboard,
  };
}
