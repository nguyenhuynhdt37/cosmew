import {CosmewError} from '@cosmew/contracts';
import {createSignal, onCleanup} from 'solid-js';
import type {CosmewClient} from '../../contexts/client';
import {useUiLanguage} from '../../contexts/ui-language';
import {formatSideQuestionError, INITIAL_SIDE_QUESTION_STATE} from './logic';
import type {SideQuestionController, SideQuestionState} from './types';

export interface UseSideQuestionOptions {
  client: CosmewClient;
  copyText: (text: string) => Promise<boolean>;
  isMounted?: () => boolean;
  onErrorNotice?: (message: string) => void;
  copiedTtlMs?: number;
}

/** Quản lý vòng đời hộp `/btw` độc lập hoàn toàn với turn chính (`submission`) và hàng đợi lệnh. */
export function useSideQuestion(options: UseSideQuestionOptions): SideQuestionController {
  const {language} = useUiLanguage();
  const [state, setState] = createSignal<SideQuestionState>(INITIAL_SIDE_QUESTION_STATE);
  let activeAbort: AbortController | undefined;
  let activeRequestId = 0;
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  const isAlive = () => !disposed && (options.isMounted ? options.isMounted() : true);

  const clearCopiedTimer = () => {
    if (copiedTimer !== undefined) {
      clearTimeout(copiedTimer);
      copiedTimer = undefined;
    }
  };

  const abortActive = () => {
    if (activeAbort) {
      activeAbort.abort();
      activeAbort = undefined;
    }
  };

  const dismiss = () => {
    activeRequestId++;
    abortActive();
    clearCopiedTimer();
    if (!disposed) setState(INITIAL_SIDE_QUESTION_STATE);
  };

  const ask = (question: string) => {
    if (!isAlive()) return;
    const trimmed = question.trim();
    if (!trimmed) return;

    abortActive();
    clearCopiedTimer();
    const requestId = ++activeRequestId;
    const controller = new AbortController();
    activeAbort = controller;
    let buffer = '';

    setState({
      phase: 'streaming',
      question: trimmed,
      answer: '',
      error: '',
      copied: false,
      startedAt: Date.now(),
    });

    const onDelta = (chunk: string) => {
      if (requestId !== activeRequestId || controller.signal.aborted || !isAlive()) return;
      if (!chunk) return;
      buffer += chunk;
      setState(prev => (prev.phase === 'streaming' ? {...prev, answer: buffer} : prev));
    };

    const onReset = () => {
      if (requestId !== activeRequestId || controller.signal.aborted || !isAlive()) return;
      buffer = '';
      setState(prev => (prev.phase === 'streaming' ? {...prev, answer: ''} : prev));
    };

    void Promise.resolve()
      .then(() =>
        options.client.askSideQuestion(trimmed, {
          signal: controller.signal,
          onDelta,
          onReset,
        }),
      )
      .then(result => {
        if (requestId !== activeRequestId || controller.signal.aborted || !isAlive()) return;
        if (activeAbort === controller) activeAbort = undefined;
        const finalText = typeof result?.text === 'string' ? result.text : buffer;
        setState(prev => ({
          ...prev,
          phase: 'answered',
          answer: finalText,
          error: '',
          copied: false,
        }));
      })
      .catch(error => {
        if (requestId !== activeRequestId || !isAlive()) return;
        if (activeAbort === controller) activeAbort = undefined;
        if (controller.signal.aborted || (error instanceof CosmewError && error.code === 'CANCELLED')) {
          setState(INITIAL_SIDE_QUESTION_STATE);
          return;
        }
        setState(prev => ({
          ...prev,
          phase: 'error',
          error: formatSideQuestionError(error, language()),
          copied: false,
        }));
      });
  };

  const copy = async (): Promise<boolean> => {
    const current = state();
    if (current.phase !== 'answered' || !current.answer.trim()) return false;
    let ok = false;
    try {
      ok = await options.copyText(current.answer);
    } catch {
      ok = false;
    }
    if (!isAlive()) return false;
    const latest = state();
    if (latest.phase !== 'answered' || latest.answer !== current.answer) return false;
    if (!ok) {
      options.onErrorNotice?.(language() === 'vi' ? 'Không thể truy cập clipboard.' : 'Clipboard is unavailable.');
      return false;
    }
    clearCopiedTimer();
    setState(prev => (prev.phase === 'answered' ? {...prev, copied: true} : prev));
    copiedTimer = setTimeout(() => {
      copiedTimer = undefined;
      if (!isAlive()) return;
      setState(prev => (prev.copied ? {...prev, copied: false} : prev));
    }, options.copiedTtlMs ?? 2000);
    copiedTimer.unref?.();
    return true;
  };

  onCleanup(() => {
    disposed = true;
    activeRequestId++;
    abortActive();
    clearCopiedTimer();
  });

  return {
    state,
    open: () => state().phase !== 'idle',
    busy: () => state().phase === 'streaming',
    ask,
    dismiss,
    cancel: dismiss,
    copy,
  };
}
