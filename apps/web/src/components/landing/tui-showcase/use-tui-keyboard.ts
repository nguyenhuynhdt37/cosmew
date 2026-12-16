import {
  useEffect,
  type Dispatch,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
  type SetStateAction,
} from 'react';
import type {Locale} from '@/lib/site-config';
import type {QuickTryChip} from '@/lib/tui-scenarios';
import {applyTuiCompletion, getTuiCompletions, type ApprovalDecision, type CompletionItem} from '@/lib/tui/main';
import type {ShowcaseStateSnapshot} from './types';

export interface TuiKeyboardDeps {
  locale: Locale;
  promptInput: string;
  completions: readonly CompletionItem[];
  showCompletions: boolean;
  selectedCompletionIdx: number;
  commandHistory: readonly string[];
  historyCursor: number;
  isStreaming: boolean;
  selectedTaskId: string;
  showcaseRef: RefObject<HTMLDivElement | null>;
  promptInputRef: RefObject<HTMLInputElement | null>;
  autocompletePopupRef: RefObject<HTMLDivElement | null>;
  blurTimerRef: RefObject<number | null>;
  suppressNextPopupRef: RefObject<boolean>;
  stateRef: RefObject<ShowcaseStateSnapshot>;
  setPromptInput: Dispatch<SetStateAction<string>>;
  setShowCompletions: Dispatch<SetStateAction<boolean>>;
  setSelectedCompletionIdx: Dispatch<SetStateAction<number>>;
  setHistoryCursor: Dispatch<SetStateAction<number>>;
  setSelectedTaskId: Dispatch<SetStateAction<string>>;
  cyclePermissionMode: () => void;
  toggleDetails: () => void;
  spawnBackgroundShell: () => void;
  openHistory: () => void;
  openPalette: () => void;
  submitInput: (rawText: string) => void;
  cancelStream: () => void;
  handleApproval: (action: ApprovalDecision) => void;
}

export function useTuiKeyboard(deps: TuiKeyboardDeps) {
  const {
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
    cyclePermissionMode,
    toggleDetails,
    spawnBackgroundShell,
    openHistory,
    openPalette,
    submitInput,
    cancelStream,
    handleApproval,
  } = deps;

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

  const handlePromptFocus = () => {
    if (blurTimerRef.current !== null) {
      window.clearTimeout(blurTimerRef.current);
      blurTimerRef.current = null;
    }
    if (completions.length > 0) setShowCompletions(true);
  };

  const handlePromptBlur = (relatedTarget: EventTarget | null) => {
    if (autocompletePopupRef.current?.contains(relatedTarget as Node | null)) return;
    if (blurTimerRef.current !== null) window.clearTimeout(blurTimerRef.current);
    blurTimerRef.current = window.setTimeout(() => {
      setShowCompletions(false);
      blurTimerRef.current = null;
    }, 180);
  };

  const handleClickQuickChip = (chip: QuickTryChip) => {
    if (chip.runNow) {
      submitInput(chip.value);
    } else {
      setPromptInput(prev => `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}${chip.value}`);
      promptInputRef.current?.focus();
    }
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
      if (event.altKey && lowerKey === 'k') {
        event.preventDefault();
        openPalette();
        return;
      }
      if (event.ctrlKey && !event.metaKey && lowerKey === 'r') {
        event.preventDefault();
        openHistory();
        return;
      }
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

  return {
    pickCompletion,
    handlePromptFocus,
    handlePromptBlur,
    handleClickQuickChip,
    handlePromptKeyDown,
  };
}
