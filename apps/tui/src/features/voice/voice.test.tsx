/** @jsxImportSource @opentui/solid */
import {describe, expect, test} from 'bun:test';
import {Show, onMount} from 'solid-js';
import type {KeyEvent} from '@opentui/core';
import {emptyVoiceStatus, isValidWavBytes, type VoiceConfigPatch, type VoiceStatus} from '@cosmew/contracts';
import {parseSlashCommand, SLASH_COMMANDS} from '@cosmew/sdk';
import {useOverlay} from '../../contexts/overlay';
import {UiLanguageProvider} from '../../contexts/ui-language';
import {displayKeystroke, parseKeystroke} from '../../keymap/keystroke';
import {fromOpenTuiKey, keyInput} from '../../platform/input/opentui-key';
import {routeCommand} from '../../shell/commands/main';
import {createClientFixture} from '../../testing/client-fixture';
import {renderSolid} from '../../testing/render-solid';
import {settle} from '../../testing/wait';
import {LiveDialog} from '../../ui/dialog/dialog-layout';
import {createLiveVoiceQueue} from './live-stream-queue';
import {
  dedupeBoundaryOverlap,
  insertTranscribedText,
  sanitizeLiveTranscriptChunk,
  shouldAutoSubmitDictation,
} from './logic';
import {VoiceDialog, VoiceIndicator} from './main';
import {createVadSegmenter} from './vad-segmenter';
import {computeRmsLevel, downsampleTo16kMono, encodePcm16MonoWav, renderWaveformBars} from './wav-encoder';

describe('Function keys F1..F12 & F5 voice keybinding decoding', () => {
  test('keystroke parser and OpenTUI adapter decode F5 without leaking escape sequences into text input', () => {
    const parsed = parseKeystroke('F5');
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.key).toBe('f5');
      expect(displayKeystroke(parsed.value)).toBe('F5');
    }

    const fakeEvent = {
      name: 'f5',
      sequence: '\x1b[15~',
      ctrl: false,
      meta: false,
      option: false,
      shift: false,
      super: false,
      eventType: 'press',
    } as unknown as KeyEvent;

    const stroke = fromOpenTuiKey(fakeEvent);
    expect(stroke).toEqual({key: 'f5', ctrl: false, alt: false, shift: false, super: false});
    expect(keyInput(fakeEvent).input).toBe('');
  });

  test('/voice and /stt are registered in SLASH_COMMANDS', () => {
    const def = SLASH_COMMANDS.find(c => c.command === '/voice');
    expect(def).toBeDefined();
    expect(def?.overlay).toBe('voice');
    expect(parseSlashCommand('/stt').definition?.command).toBe('/voice');
    expect(parseSlashCommand('/voice lang vi').args).toBe('lang vi');
  });
});

describe('In-memory WAV encoder, RMS waveform & dictation cursor insertion', () => {
  test('downsamples 48kHz stereo audio into valid 16kHz mono PCM WAV in memory', () => {
    const stereo48k = new Float32Array(4800 * 2); // 100ms stereo
    for (let i = 0; i < 4800; i++) {
      const sample = Math.sin((2 * Math.PI * 440 * i) / 48_000) * 0.5;
      stereo48k[i * 2] = sample;
      stereo48k[i * 2 + 1] = sample;
    }
    const rms = computeRmsLevel(stereo48k);
    expect(rms).toBeGreaterThan(0.2);
    expect(renderWaveformBars([0, 0.25, 0.5, 0.85, 1], 5)).toHaveLength(5);

    const pcm16k = downsampleTo16kMono([stereo48k], 48_000, 2, 16_000);
    expect(pcm16k.length).toBe(1600);
    const wav = encodePcm16MonoWav(pcm16k, 16_000);
    expect(isValidWavBytes(wav)).toBe(true);
    expect(wav.byteLength).toBe(44 + 1600 * 2);
  });

  test('inserts multilingual transcribed text at cursor with smart spacing and guards auto-submit', () => {
    const mid = insertTranscribedText('Hãy kiểm tra @src/app.tsgiúp tôi', 24, 'sửa hàm handleLogin');
    expect(mid.value).toBe('Hãy kiểm tra @src/app.ts sửa hàm handleLogin giúp tôi');

    expect(
      shouldAutoSubmitDictation({
        spokenText: 'ok chạy',
        draftBefore: '',
        finalText: 'ok chạy',
        mode: 'tap',
        autoSubmit: true,
      }),
    ).toBe(false); // < 3 words

    expect(
      shouldAutoSubmitDictation({
        spokenText: 'rm -rf dist ngay bây giờ',
        draftBefore: '!',
        finalText: '! rm -rf dist ngay bây giờ',
        mode: 'tap',
        autoSubmit: true,
      }),
    ).toBe(false); // never auto-submit !shell mode

    expect(
      shouldAutoSubmitDictation({
        spokenText: 'kiểm tra lỗi race condition trong router',
        draftBefore: '',
        finalText: 'kiểm tra lỗi race condition trong router',
        mode: 'tap',
        autoSubmit: true,
      }),
    ).toBe(true);
  });
});

describe('/voice command routing & Tabbed Voice Studio rendering', () => {
  test('routes /voice shortcuts and renders 4-tab Voice Studio with shared OpenDialogTabs, detail strip, and provider action subview', async () => {
    const patches: VoiceConfigPatch[] = [];
    const candidate = {
      id: 'dedicated:whisper-large-v3-turbo',
      kind: 'dedicated' as const,
      accountAlias: 'Groq Whisper Turbo',
      providerId: 'groq',
      providerName: 'Groq Whisper Turbo',
      modelId: 'whisper-large-v3-turbo',
      modelName: 'whisper-large-v3-turbo',
      wire: 'openai-audio' as const,
      keySource: 'vault' as const,
      tier: 1,
      score: 210,
      activeAccount: false,
      pinned: true,
      configuredDefault: false,
      catalogVerified: true,
    };
    let state: VoiceStatus = {
      ...emptyVoiceStatus(),
      dedicated: {
        enabled: true,
        preset: 'groq',
        label: 'Groq Whisper Turbo',
        wire: 'openai-audio',
        baseURL: 'https://api.groq.com/openai/v1',
        modelId: 'whisper-large-v3-turbo',
        requiresAuth: true,
        envKey: 'GROQ_API_KEY',
        keySource: 'vault',
        hasVaultKey: true,
        hasEnvKey: false,
        fromConfigToml: false,
      },
      pinned: {kind: 'dedicated'},
      resolved: {source: 'dedicated', candidate},
      candidates: [candidate],
    };

    const {client} = createClientFixture({
      voiceStatus: () => state,
      updateVoice: async (patch: VoiceConfigPatch) => {
        patches.push(patch);
        state = {
          ...state,
          preferences: {...state.preferences, ...(patch.preferences ?? {})},
          ...(patch.pinned !== undefined ? {pinned: patch.pinned} : {}),
        };
        return state;
      },
    });

    const notices: string[] = [];
    const opened: string[] = [];
    const host = {
      client,
      busy: () => false,
      open: (route: string, arg?: string) => opened.push(arg ? `${route}:${arg}` : route),
      notice: (text: string) => notices.push(text),
      exit: () => {},
      reset: () => {},
      submit: () => true,
      uiLanguage: 'vi' as const,
    };

    await routeCommand(host, '/voice');
    await routeCommand(host, '/voice setup');
    await routeCommand(host, '/voice lang');
    expect(opened).toEqual(['voice', 'voice:setup', 'voice:language']);

    await routeCommand(host, '/voice hold');
    expect(state.preferences.enabled).toBe(true);
    expect(state.preferences.mode).toBe('hold');

    await routeCommand(host, '/voice lang vi');
    expect(state.preferences.language).toBe('vi');
    expect(notices.at(-1)).toContain('ngôn ngữ=vi');

    function Host() {
      const overlay = useOverlay();
      onMount(() => {
        overlay.open(
          'voice',
          () => (
            <LiveDialog rows={28} fullScreen>
              <VoiceDialog width={110} />
            </LiveDialog>
          ),
          {fullScreen: true},
        );
      });
      return (
        <UiLanguageProvider initialLanguage="vi">
          <Show when={overlay.active} keyed>
            {entry => (typeof entry.content === 'function' ? entry.content() : entry.content)}
          </Show>
        </UiLanguageProvider>
      );
    }

    const view = await renderSolid(() => <Host />, {client, width: 110, rows: 28});
    try {
      await settle();
      const modelsFrame = view.frame();
      expect(modelsFrame).toContain('Tìm mô hình STT…');
      expect(modelsFrame).toContain('[Mô hình (1)]');
      expect(modelsFrame).toContain('API riêng (1)');
      expect(modelsFrame).toContain('Mic & Phím');
      expect(modelsFrame).toContain('Ngôn ngữ');
      expect(modelsFrame).toContain('Groq Whisper Turbo');
      expect(modelsFrame).toContain('Đang phân giải: Groq Whisper Turbo');

      // Nhấn Tab để chuyển sang thẻ API riêng (Providers), rồi nhấn Enter mở menu hành động giống MCP/Plugin.
      await view.press('\t');
      await settle();
      expect(view.frame()).toContain('Custom OpenAI-Compatible STT');
      expect(view.frame()).toContain('thao tác');

      await view.press('\r');
      await settle();
      const actionsFrame = view.frame();
      expect(actionsFrame).toContain('Thay khóa API trong SecureVault');
      expect(actionsFrame).toContain('Xóa khóa API đã lưu khỏi SecureVault');
      expect(actionsFrame).toContain('esc quay lại');
    } finally {
      await view.unmount();
    }
  });
});

describe('Real-time VAD Segmenter, Boundary Dedupe & Ordered Live Stream Queue', () => {
  function makeToneFrame(sampleRate: number, ms: number, amplitude: number): Float32Array {
    const len = Math.round((sampleRate * ms) / 1000);
    const buf = new Float32Array(len);
    for (let i = 0; i < len; i++) buf[i] = Math.sin((2 * Math.PI * 300 * i) / sampleRate) * amplitude;
    return buf;
  }

  test('Adaptive VAD emits clean segments on natural pauses and ignores pure silence', () => {
    const vad = createVadSegmenter({sampleRate: 16_000, channels: 1});
    const emitted: Uint8Array[] = [];

    // 2000ms nền ồn phòng thực tế (RMS ~0.014) -> tuyệt đối không kích hoạt VAD hay xả segment rác
    for (let i = 0; i < 20; i++) {
      const res = vad.pushFrame(makeToneFrame(16_000, 100, 0.02)); // linear RMS = 0.0141
      if (res.segment) emitted.push(res.segment);
    }
    expect(emitted.length).toBe(0);

    // 700ms lời nói + 600ms nghỉ nhịp -> cắt ngay 1 đoạn WAV hợp lệ
    for (let i = 0; i < 7; i++) {
      const res = vad.pushFrame(makeToneFrame(16_000, 100, 0.25));
      if (res.segment) emitted.push(res.segment);
    }
    for (let i = 0; i < 6; i++) {
      const res = vad.pushFrame(makeToneFrame(16_000, 100, 0.02));
      if (res.segment) emitted.push(res.segment);
    }
    expect(emitted.length).toBe(1);
    expect(isValidWavBytes(emitted[0]!)).toBe(true);

    // 600ms lời nói thứ 2 rồi bấm dừng flushFinal() -> xả đoạn đuôi thứ 2
    for (let i = 0; i < 6; i++) {
      const res = vad.pushFrame(makeToneFrame(16_000, 100, 0.22));
      if (res.segment) emitted.push(res.segment);
    }
    const tail = vad.flushFinal();
    expect(tail).not.toBeNull();
    expect(isValidWavBytes(tail!)).toBe(true);
    expect(vad.emittedCount()).toBe(2);
  });

  test('filters silence hallucinations and dedupes overlapping boundary tokens without eating short words', () => {
    expect(sanitizeLiveTranscriptChunk('  [silence]  ')).toBe('');
    expect(sanitizeLiveTranscriptChunk('[NO_SPEECH]')).toBe('');
    expect(sanitizeLiveTranscriptChunk("I'm not sure.")).toBe('');
    expect(sanitizeLiveTranscriptChunk('...')).toBe('');
    expect(sanitizeLiveTranscriptChunk('  kiểm tra   router.ts  ')).toBe('kiểm tra router.ts');

    expect(dedupeBoundaryOverlap('Hãy kiểm tra hàm handleLogin.', 'handleLogin trong router.ts')).toBe(
      'trong router.ts',
    );
    expect(dedupeBoundaryOverlap('tôi muốn nói là không', 'không sao cả')).toBe('không sao cả');
    expect(dedupeBoundaryOverlap('Alo bây giờ chúng ta vào phần này.', 'Alo, bây giờ chúng ta vào phần này.')).toBe('');
  });

  test('commits out-of-order concurrent segments strictly in sequence and aborts cleanly on cancelAll', async () => {
    const wav = encodePcm16MonoWav(new Int16Array(1600), 16_000);
    const committed: string[] = [];
    const seenContexts: string[] = [];
    let callIdx = 0;

    const queue = createLiveVoiceQueue({
      maxConcurrent: 2,
      transcribe: async (_audio, contextTail, signal) => {
        const myIdx = callIdx++;
        seenContexts.push(contextTail);
        const delay = myIdx === 0 ? 55 : myIdx === 1 ? 10 : 5;
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(resolve, delay);
          signal.addEventListener('abort', () => {
            clearTimeout(t);
            reject(new Error('aborted'));
          });
        });
        if (myIdx === 0) return 'kiểm tra hàm handleLogin';
        if (myIdx === 1) return 'handleLogin trong router.ts';
        return 'và viết thêm unit test';
      },
      onCommit: chunk => committed.push(chunk),
    });

    queue.enqueue(wav);
    queue.enqueue(wav);
    await new Promise(r => setTimeout(r, 90));
    queue.enqueue(wav);
    const done = await queue.drain();

    expect(committed).toEqual(['kiểm tra hàm handleLogin', 'trong router.ts', 'và viết thêm unit test']);
    expect(done.committedText).toBe('kiểm tra hàm handleLogin trong router.ts và viết thêm unit test');
    expect(seenContexts[2]).toContain('handleLogin');

    // Kiểm tra hủy giữa chừng (Esc): abort sạch, không commit thêm
    let aborted = false;
    const cancelCommitted: string[] = [];
    const cancelQueue = createLiveVoiceQueue({
      transcribe: async (_audio, _ctx, signal) => {
        await new Promise<void>(resolve => {
          signal.addEventListener('abort', () => {
            aborted = true;
            resolve();
          });
        });
        return 'should never commit';
      },
      onCommit: chunk => cancelCommitted.push(chunk),
    });
    cancelQueue.enqueue(wav);
    cancelQueue.cancelAll();
    await cancelQueue.drain();
    expect(aborted).toBe(true);
    expect(cancelCommitted).toEqual([]);
  });

  test('renders high-visibility LIVE MIC VoiceIndicator bar with waveform and stop/cancel key hints', async () => {
    const view = await renderSolid(
      () => (
        <UiLanguageProvider initialLanguage="vi">
          <VoiceIndicator
            width={112}
            state={{
              phase: 'listening',
              elapsedMs: 4200,
              waveform: '▁▂▄▆█▇▅▃▂▁',
              language: 'vi',
              modelLabel: 'Local/whisper-large-v3-turbo',
              liveStreaming: true,
              speaking: true,
              inFlightSegments: 1,
              committedSegments: 2,
            }}
          />
        </UiLanguageProvider>
      ),
      {width: 112, rows: 4},
    );
    try {
      await settle();
      const frame = view.frame();
      expect(frame).toContain('LIVE MIC');
      expect(frame).toContain('0:04');
      expect(frame).toContain('▁▂▄▆█▇▅▃▂▁');
      expect(frame).toContain('đang chuyển chữ');
      expect(frame).toContain('whisper-large-v3-turbo');
      expect(frame).toContain('F5/Enter');
      expect(frame).toContain('Esc');
    } finally {
      await view.unmount();
    }
  });
});
