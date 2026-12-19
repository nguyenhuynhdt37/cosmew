import {emptyVoiceStatus} from '@cosmew/contracts';
import type {KeyEvent} from '@opentui/core';
import {useRenderer} from '@opentui/solid';
import {createEffect, createMemo, createSignal, onCleanup} from 'solid-js';
import type {CosmewClient} from '../../contexts/client';
import {useTranslateText} from '../../contexts/ui-language';
import type {Key} from '../../platform/input/opentui-key';
import type {PasteState} from '../paste/main';
import {createComposerLiveVoiceQueue} from './live-stream-queue';
import {shouldAutoSubmitDictation} from './logic';
import {startVoiceRecording} from './recorder';
import type {ActiveVoiceRecorder, ComposerVoiceIndicatorState, VoiceRecordingPhase} from './types';
import {renderWaveformBars} from './wav-encoder';

const HOLD_WARMUP_MS = 220;
const HOLD_REPEAT_WATCHDOG_MS = 520;
const MIN_AUDIO_DURATION_MS = 180;

export interface UseVoiceDictationOptions {
  client: CosmewClient;
  reactiveRevision: () => unknown;
  isActive: () => boolean;
  isBlocked: () => boolean;
  getDraft: () => PasteState;
  changeDraft: (next: PasteState, showMenu?: boolean) => void;
  submitDraft: () => void;
  report: (message: string) => void;
  flash: (message: string, ms?: number) => void;
}

export function useVoiceDictation(options: UseVoiceDictationOptions) {
  const tr = useTranslateText();
  const [phase, setPhase] = createSignal<VoiceRecordingPhase>('idle');
  const [elapsedMs, setElapsedMs] = createSignal(0);
  const [levelHistory, setLevelHistory] = createSignal<number[]>([]);
  const [liveStreaming, setLiveStreaming] = createSignal(false);
  const [speaking, setSpeaking] = createSignal(false);
  const [inFlightSegments, setInFlightSegments] = createSignal(0);
  const [committedSegments, setCommittedSegments] = createSignal(0);

  let recorder: ActiveVoiceRecorder | null = null;
  let liveQueue: ReturnType<typeof createComposerLiveVoiceQueue> | null = null;
  let warmupTimer: ReturnType<typeof setTimeout> | null = null;
  let holdWatchdogTimer: ReturnType<typeof setTimeout> | null = null;
  let clockTimer: ReturnType<typeof setInterval> | null = null;
  let recordStartedAt = 0;
  let draftBeforeRecording = '';
  let lastLiveError: string | null = null;
  let lastToggleAt = 0;
  let activeTrigger: 'toggle' | 'space-tap' | 'space-hold' | null = null;
  let seenKittyRelease = false;

  const voiceStatus = createMemo(() => {
    options.reactiveRevision();
    return typeof options.client.voiceStatus === 'function' ? options.client.voiceStatus() : emptyVoiceStatus();
  });

  const clearTimers = () => {
    if (warmupTimer) clearTimeout(warmupTimer);
    if (holdWatchdogTimer) clearTimeout(holdWatchdogTimer);
    if (clockTimer) clearInterval(clockTimer);
    warmupTimer = null;
    holdWatchdogTimer = null;
    clockTimer = null;
  };

  const resetIdle = () => {
    clearTimers();
    activeTrigger = null;
    lastLiveError = null;
    setPhase('idle');
    setElapsedMs(0);
    setLevelHistory([]);
    setLiveStreaming(false);
    setSpeaking(false);
    setInFlightSegments(0);
    setCommittedSegments(0);
  };

  const cancel = (silent = false): boolean => {
    if (phase() === 'idle') return false;
    clearTimers();
    try {
      recorder?.cancel();
    } catch {
      /* đã hủy */
    }
    recorder = null;
    liveQueue?.cancelAll();
    liveQueue = null;
    resetIdle();
    if (!silent) options.flash(tr('Voice dictation cancelled', 'Đã hủy nhập giọng nói'), 1400);
    return true;
  };

  const finishAndTranscribe = async () => {
    if (phase() !== 'listening' || !recorder) {
      resetIdle();
      return;
    }
    clearTimers();
    const activeRecorder = recorder;
    const queue = liveQueue;
    recorder = null;
    const duration = Date.now() - recordStartedAt;
    const statusSnap = voiceStatus();

    let tailWav: Uint8Array | null;
    try {
      tailWav = await activeRecorder.stop();
    } catch (error) {
      queue?.cancelAll();
      if (liveQueue === queue) liveQueue = null;
      resetIdle();
      options.report(error instanceof Error ? error.message : 'Microphone capture failed.');
      return;
    }

    if (
      queue &&
      tailWav &&
      tailWav.byteLength > 128 &&
      (duration >= MIN_AUDIO_DURATION_MS || queue.committedSegments() > 0)
    ) {
      queue.enqueue(tailWav);
    }
    if (!queue) {
      resetIdle();
      return;
    }
    if (queue.inFlightCount() > 0) setPhase('transcribing');

    const result = await queue.drain();
    if (liveQueue !== queue) return;
    liveQueue = null;
    const hadError = lastLiveError !== null;
    resetIdle();

    const spoken = result.committedText.trim();
    if (!spoken) {
      if (!hadError && duration >= MIN_AUDIO_DURATION_MS)
        options.flash(tr('No speech detected', 'Không nhận diện được lời nói'), 1500);
      return;
    }
    if (
      shouldAutoSubmitDictation({
        spokenText: spoken,
        draftBefore: draftBeforeRecording,
        finalText: options.getDraft().value,
        mode: statusSnap.preferences.mode,
        autoSubmit: statusSnap.preferences.autoSubmit,
      })
    ) {
      options.submitDraft();
    }
  };

  const armHoldWatchdog = () => {
    if (seenKittyRelease) return;
    if (holdWatchdogTimer) clearTimeout(holdWatchdogTimer);
    holdWatchdogTimer = setTimeout(() => {
      holdWatchdogTimer = null;
      if (activeTrigger !== 'space-hold') return;
      if (phase() === 'warmup') cancel(true);
      else if (phase() === 'listening') void finishAndTranscribe();
    }, HOLD_REPEAT_WATCHDOG_MS);
  };

  const beginRecording = async (trigger: 'toggle' | 'space-tap' | 'space-hold') => {
    const statusSnap = voiceStatus();
    if (!statusSnap.resolved) {
      resetIdle();
      options.report(
        tr(
          'No voice STT model configured. Run /voice to configure a provider.',
          'Chưa có mô hình giọng nói. Chạy /voice để cấu hình.',
        ),
      );
      return;
    }

    activeTrigger = trigger;
    recordStartedAt = Date.now();
    draftBeforeRecording = options.getDraft().value;
    lastLiveError = null;
    setElapsedMs(0);
    setLevelHistory([]);
    setInFlightSegments(0);
    setCommittedSegments(0);
    setPhase('listening');

    const queue = createComposerLiveVoiceQueue({
      client: options.client,
      language: statusSnap.preferences.language,
      getDraft: options.getDraft,
      changeDraft: options.changeDraft,
      onStateChange: ({inFlight, committedSegments: count}) => {
        setInFlightSegments(inFlight);
        setCommittedSegments(count);
      },
      onError: err => {
        const msg = err.message || tr('Voice transcription failed.', 'Phiên âm giọng nói thất bại.');
        if (lastLiveError !== msg) {
          lastLiveError = msg;
          options.report(msg);
        }
      },
    });
    liveQueue = queue;

    clockTimer = setInterval(() => setElapsedMs(Date.now() - recordStartedAt), 120);
    if (trigger === 'space-hold') armHoldWatchdog();

    try {
      const started = await startVoiceRecording({
        deviceName: statusSnap.preferences.deviceName,
        onLevel: rms => {
          setSpeaking(rms >= 0.32);
          setLevelHistory(prev => [...prev.slice(-13), rms]);
        },
        onSegment: wavBytes => {
          if (liveQueue === queue) queue.enqueue(wavBytes);
        },
        onSilenceLimit: () => void finishAndTranscribe(),
        onMaxDuration: () => void finishAndTranscribe(),
        onError: err => {
          cancel(true);
          options.report(err.message);
        },
      });
      if (phase() !== 'listening' || liveQueue !== queue) {
        started.cancel();
        return;
      }
      setLiveStreaming(started.backend === 'opentui-native');
      recorder = started;
    } catch (error) {
      queue.cancelAll();
      if (liveQueue === queue) liveQueue = null;
      resetIdle();
      options.report(
        error instanceof Error
          ? error.message
          : tr('Could not start microphone recording.', 'Không thể mở microphone để thu âm.'),
      );
    }
  };

  const toggle = () => {
    if (options.isBlocked()) return;
    const now = Date.now();
    if (now - lastToggleAt < 250) return;
    lastToggleAt = now;
    const current = phase();
    if (current === 'idle') void beginRecording('toggle');
    else if (current === 'listening') void finishAndTranscribe();
    else cancel();
  };

  const handleSpaceKey = (key: Key): boolean => {
    if (key.ctrl || key.meta || key.super || options.isBlocked()) return false;
    const current = phase();
    if (current === 'warmup' || current === 'listening') {
      if (activeTrigger === 'space-hold') {
        armHoldWatchdog();
        return true;
      }
      if (activeTrigger === 'space-tap' && key.eventType !== 'repeat') {
        void finishAndTranscribe();
        return true;
      }
      return true;
    }
    if (current === 'transcribing') return false;
    const prefs = voiceStatus().preferences;
    if (!prefs.enabled || options.getDraft().value.length > 0) return false;
    if (prefs.mode === 'tap') {
      void beginRecording('space-tap');
      return true;
    }
    activeTrigger = 'space-hold';
    setPhase('warmup');
    armHoldWatchdog();
    warmupTimer = setTimeout(() => {
      warmupTimer = null;
      if (phase() === 'warmup' && activeTrigger === 'space-hold') void beginRecording('space-hold');
    }, HOLD_WARMUP_MS);
    return true;
  };

  const finishOnEnter = (): boolean => {
    if (phase() === 'listening') {
      void finishAndTranscribe();
      return true;
    }
    if (phase() === 'warmup') return cancel(true);
    return false;
  };

  createEffect(() => {
    if (!options.isActive() && phase() !== 'idle') cancel(true);
  });

  let renderer: ReturnType<typeof useRenderer> | undefined;
  try {
    renderer = useRenderer();
  } catch {
    renderer = undefined;
  }
  if (renderer?.keyInput?.on) {
    const onRelease = (event: KeyEvent) => {
      if (event.eventType !== 'release' || (event.name?.toLowerCase() !== 'space' && event.sequence !== ' ')) return;
      seenKittyRelease = true;
      if (activeTrigger === 'space-hold') {
        if (phase() === 'warmup') cancel(true);
        else if (phase() === 'listening') void finishAndTranscribe();
      }
    };
    renderer.keyInput.on('keypress', onRelease);
    renderer.keyInput.on('keyrelease', onRelease);
    onCleanup(() => {
      renderer?.keyInput?.off?.('keypress', onRelease);
      renderer?.keyInput?.off?.('keyrelease', onRelease);
    });
  }

  onCleanup(() => cancel(true));

  const indicator = createMemo<ComposerVoiceIndicatorState | null>(() => {
    const current = phase();
    if (current === 'idle') return null;
    const st = voiceStatus();
    const resolved = st.resolved?.candidate;
    return {
      phase: current,
      elapsedMs: elapsedMs(),
      waveform: renderWaveformBars(levelHistory(), 10),
      language: st.preferences.language,
      liveStreaming: liveStreaming(),
      speaking: speaking(),
      inFlightSegments: inFlightSegments(),
      committedSegments: committedSegments(),
      ...(resolved ? {modelLabel: `${resolved.accountAlias}/${resolved.modelId}`} : {}),
    };
  });

  return {phase, indicator, isActive: () => phase() !== 'idle', toggle, handleSpaceKey, finishOnEnter, cancel};
}
