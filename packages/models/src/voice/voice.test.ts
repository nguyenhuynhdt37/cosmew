import {describe, expect, test} from 'bun:test';
import {
  CosmewError,
  emptySettings,
  isValidWavBytes,
  providerSchema,
  type Account,
  type Provider,
  type Settings,
  type SettingsStore,
} from '@cosmew/contracts';
import {loadHostModelRouting} from '../config/sections-parser';
import {loadHostVoiceConfig} from '../config/voice-parser';
import {discoverVoiceCandidates, resolveVoiceCandidate} from './catalog';
import {VoiceTranscriptionRouter} from './main';
import {createSilentProbeWavBytes, encodeMultipartFormData, invokeDedicatedVoiceWire} from './wire';

function makeStore(initial: Partial<Settings> = {}): SettingsStore {
  let state: Settings = {...emptySettings(), ...initial};
  return {
    read: () => state,
    update: fn => {
      const next = structuredClone(state);
      fn(next);
      state = next;
    },
  };
}

const OPENAI_PROVIDER: Provider = providerSchema.parse({
  id: 'openai',
  name: 'OpenAI',
  protocol: 'responses',
  baseURL: 'https://api.openai.com/v1',
  auth: 'api-key',
  catalog: 'openai',
  metadataVersion: 1,
  timeoutMs: 30_000,
});

const GEMINI_PROVIDER: Provider = providerSchema.parse({
  id: 'gemini',
  name: 'Google',
  protocol: 'gemini',
  baseURL: 'https://generativelanguage.googleapis.com/v1beta',
  auth: 'api-key',
  catalog: 'gemini',
  metadataVersion: 1,
  timeoutMs: 30_000,
});

const OPENAI_ACC: Account = {
  id: '11111111-1111-4111-8111-111111111111',
  providerId: 'openai',
  alias: 'openai-main',
  credential: {kind: 'keyring', key: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'},
  status: 'valid',
  validatedAt: null,
};

const GEMINI_ACC: Account = {
  id: '22222222-2222-4222-8222-222222222222',
  providerId: 'gemini',
  alias: 'gemini-main',
  credential: {kind: 'keyring', key: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'},
  status: 'valid',
  validatedAt: null,
};

describe('Voice TOML configuration & security invariants', () => {
  test('parses [voice] and [model_routing].voice_model while refusing plaintext secrets and non-loopback HTTP', () => {
    const valid = loadHostVoiceConfig({
      voice: {
        wire_api: 'openai',
        base_url: 'https://api.groq.com/openai/v1',
        env_key: 'GROQ_API_KEY',
        model: 'whisper-large-v3-turbo',
        language: 'vi',
        fallback: false,
      },
    });
    expect(valid.diagnostics).toEqual([]);
    expect(valid.wire).toBe('openai-audio');
    expect(valid.baseURL).toBe('https://api.groq.com/openai/v1');
    expect(valid.envKey).toBe('GROQ_API_KEY');
    expect(valid.modelId).toBe('whisper-large-v3-turbo');
    expect(valid.language).toBe('vi');

    const localHttp = loadHostVoiceConfig({
      voice: {
        base_url: 'http://127.0.0.1:8080/v1',
        model: 'whisper-large-v3-turbo',
      },
    });
    expect(localHttp.diagnostics).toEqual([]);
    expect(localHttp.requiresAuth).toBe(false);

    const insecure = loadHostVoiceConfig({
      voice: {
        api_key: 'gsk_plaintext_leak',
        base_url: 'http://evil.example.com/v1',
        http_headers: {Authorization: 'Bearer secret'},
        query_params: {key: 'secret'},
      },
    });
    expect(insecure.diagnostics.length).toBe(4);
    expect(insecure.diagnostics.map(d => d.message).join('\n')).toContain('plaintext tokens are never stored');
    expect(insecure.baseURL).toBeUndefined();

    const routing = loadHostModelRouting({
      model_routing: {
        voice_model: 'gemini-main:gemini-2.5-flash',
        voice_fallback: true,
      },
    });
    expect(routing.diagnostics).toEqual([]);
    expect(routing.voiceModel).toBe('gemini-main:gemini-2.5-flash');
    expect(routing.voiceFallback).toBe(true);
  });
});

describe('Voice multipart codec, dedicated wire & 5-tier router', () => {
  test('createSilentProbeWavBytes produces valid RIFF/WAVE PCM and encodeMultipartFormData preserves binary bytes', () => {
    const wav = createSilentProbeWavBytes(200);
    expect(isValidWavBytes(wav)).toBe(true);
    expect(wav.byteLength).toBe(44 + 3200 * 2);

    const {body, contentType} = encodeMultipartFormData(
      [
        ['model', 'whisper-large-v3-turbo'],
        ['language', 'vi'],
      ],
      {fieldName: 'file', fileName: 'speech.wav', mimeType: 'audio/wav', bytes: wav},
    );
    expect(contentType).toContain('multipart/form-data; boundary=----CosmewVoiceBoundary');
    const textPreview = new TextDecoder().decode(body.subarray(0, 300));
    expect(textPreview).toContain('name="model"');
    expect(textPreview).toContain('whisper-large-v3-turbo');
    expect(textPreview).toContain('name="language"');
  });

  test('invokeDedicatedVoiceWire sends OpenAI multipart and Gemini inlineData requests properly', async () => {
    const wav = createSilentProbeWavBytes(200);
    const seen: {url: string; auth: string | null; ct: string | null}[] = [];

    const outOpenAI = await invokeDedicatedVoiceWire({
      dedicated: {
        status: {
          enabled: true,
          preset: 'groq',
          label: 'Groq Whisper Turbo',
          wire: 'openai-audio',
          baseURL: 'https://api.groq.com/openai/v1',
          modelId: 'whisper-large-v3-turbo',
          requiresAuth: true,
          keySource: 'vault',
          hasVaultKey: true,
          hasEnvKey: false,
          fromConfigToml: false,
        },
        apiKey: 'gsk_test_key',
      },
      candidate: {
        id: 'dedicated:whisper-large-v3-turbo',
        kind: 'dedicated',
        accountAlias: 'Groq Whisper Turbo',
        providerId: 'groq',
        providerName: 'Groq Whisper Turbo',
        modelId: 'whisper-large-v3-turbo',
        modelName: 'whisper-large-v3-turbo',
        wire: 'openai-audio',
        keySource: 'vault',
        tier: 1,
        score: 210,
        activeAccount: false,
        pinned: true,
        configuredDefault: false,
        catalogVerified: true,
      },
      request: {
        audio: wav,
        language: 'vi-VN',
        vocabularyHint: 'Project: cosmew. Terms: ToolDispatcher',
      },
      fetchImpl: (async (input, init) => {
        const headers = new Headers(init?.headers);
        seen.push({
          url: String(input),
          auth: headers.get('authorization'),
          ct: headers.get('content-type'),
        });
        const bodyText = new TextDecoder().decode(init?.body as Uint8Array);
        expect(bodyText).toContain('\r\nvi\r\n'); // normalized from vi-VN -> vi
        expect(bodyText).toContain('ToolDispatcher');
        return new Response(JSON.stringify({text: 'sửa hàm ToolDispatcher ngay', language: 'vi'}), {status: 200});
      }) as typeof fetch,
    });

    expect(seen[0]?.url).toBe('https://api.groq.com/openai/v1/audio/transcriptions');
    expect(seen[0]?.auth).toBe('Bearer gsk_test_key');
    expect(seen[0]?.ct).toContain('multipart/form-data');
    expect(outOpenAI.text).toBe('sửa hàm ToolDispatcher ngay');

    const outGemini = await invokeDedicatedVoiceWire({
      dedicated: {
        status: {
          enabled: true,
          preset: 'gemini',
          label: 'Google Gemini Audio',
          wire: 'gemini-audio',
          baseURL: 'https://generativelanguage.googleapis.com/v1beta',
          modelId: 'gemini-2.5-flash',
          requiresAuth: true,
          keySource: 'vault',
          hasVaultKey: true,
          hasEnvKey: false,
          fromConfigToml: false,
        },
        apiKey: 'AIza_test',
      },
      candidate: {
        id: 'dedicated:gemini-2.5-flash',
        kind: 'dedicated',
        accountAlias: 'Google Gemini Audio',
        providerId: 'gemini',
        providerName: 'Google Gemini Audio',
        modelId: 'gemini-2.5-flash',
        modelName: 'gemini-2.5-flash',
        wire: 'gemini-audio',
        keySource: 'vault',
        tier: 1,
        score: 210,
        activeAccount: false,
        pinned: true,
        configuredDefault: false,
        catalogVerified: true,
      },
      request: {audio: wav, language: 'vi'},
      fetchImpl: (async (input, init) => {
        const headers = new Headers(init?.headers);
        expect(String(input)).toBe(
          'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
        );
        expect(headers.get('x-goog-api-key')).toBe('AIza_test');
        return new Response(
          JSON.stringify({candidates: [{content: {parts: [{text: 'kiểm tra kết nối thành công'}]}}]}),
          {status: 200},
        );
      }) as typeof fetch,
    });
    expect(outGemini.text).toBe('kiểm tra kết nối thành công');
  });

  test('resolves 5-tier priority and honors fail-explicit vs opt-in voiceFallback', async () => {
    const store = makeStore({
      providers: [OPENAI_PROVIDER, GEMINI_PROVIDER],
      accounts: [OPENAI_ACC, GEMINI_ACC],
      activeAccountId: GEMINI_ACC.id,
    });

    const snap = {
      providers: [OPENAI_PROVIDER, GEMINI_PROVIDER],
      accounts: [OPENAI_ACC, GEMINI_ACC],
      catalogs: [],
      activeAccountId: GEMINI_ACC.id,
      pinned: null,
      localBackend: {available: true, binaryName: 'whisper-cli', modelId: 'whisper-large-v3-turbo'},
    };
    const candidates = discoverVoiceCandidates(snap);
    expect(candidates.length).toBeGreaterThanOrEqual(4);
    const activeResolved = resolveVoiceCandidate(snap, undefined, candidates);
    expect(activeResolved?.source).toBe('active-account');
    expect(activeResolved?.candidate.accountId).toBe(GEMINI_ACC.id);

    let fallback = false;
    const router = new VoiceTranscriptionRouter({
      store,
      transport: () => ({}) as never,
      routing: () => ({voiceFallback: fallback}),
      invokeAccountWire: async ({candidate}) => {
        if (candidate.providerId === 'gemini') throw new CosmewError('RATE_LIMIT', true);
        return {text: `fallback from ${candidate.modelId}`};
      },
    });

    const wav = createSilentProbeWavBytes(200);
    await expect(router.transcribe({audio: wav})).rejects.toThrow(/Voice transcription failed on gemini-main/);

    fallback = true;
    const recovered = await router.transcribe({audio: wav});
    expect(recovered.text).toBe('fallback from gpt-4o-mini-transcribe');
    expect(recovered.candidate.providerId).toBe('openai');
  });

  test('discovers chat-audio multimodal models on OpenAI-compatible gateways and skips unavailable local-cli dedicated preset', async () => {
    const gatewayProvider = {
      ...OPENAI_PROVIDER,
      id: 'agy-ultra',
      name: 'agy ultra',
      protocol: 'chat' as const,
      baseURL: 'http://127.0.0.1:20128/v1',
      models: [
        'gemini/gemini-3-flash-preview',
        'gemini/gemini-3.1-flash-lite-preview',
        'gemini/gemini-3.1-flash-image-preview',
        'ag/gemini-3.6-flash',
      ],
    };
    const gatewayAcc = {
      ...OPENAI_ACC,
      id: '33333333-3333-4333-8333-333333333333',
      alias: 'agy-ultra',
      providerId: 'agy-ultra',
    };
    const candidates = discoverVoiceCandidates({
      providers: [gatewayProvider],
      accounts: [gatewayAcc],
      catalogs: [],
      activeAccountId: gatewayAcc.id,
      pinned: {kind: 'dedicated'},
      dedicated: {
        enabled: true,
        preset: 'local-cli',
        label: 'Local Offline Whisper CLI',
        wire: 'local-cli',
        baseURL: 'local://whisper',
        modelId: 'whisper-large-v3-turbo',
        requiresAuth: false,
        keySource: 'none',
        hasVaultKey: false,
        hasEnvKey: false,
        fromConfigToml: false,
      },
      localBackend: {available: false},
    });

    expect(candidates.map(c => ({id: c.modelId, wire: c.wire}))).toEqual([
      {id: 'gemini/gemini-3.1-flash-lite-preview', wire: 'chat-audio'},
      {id: 'gemini/gemini-3-flash-preview', wire: 'chat-audio'},
    ]);
  });
});
