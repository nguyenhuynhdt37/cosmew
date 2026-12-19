import {
  DEDICATED_VOICE_PRESETS,
  DEDICATED_VOICE_PRESET_IDS,
  isDedicatedVoicePresetId,
  isVoiceLanguage,
  isVoiceMode,
  type Account,
  type CredentialVault,
  type DedicatedVoicePresetId,
  type SettingsStore,
  type VoiceConfigPatch,
  type VoicePinnedTarget,
  type VoicePreferences,
  type VoiceStatus,
  type VoiceTestResult,
  type VoiceTranscriptionPort,
  type VoiceTranscriptionRequest,
  type VoiceTranscriptionResult,
} from '@cosmew/contracts';
import {
  VoiceTranscriptionRouter,
  createSilentProbeWavBytes,
  type HostModelRoutingConfig,
  type HostVoiceTomlConfig,
  type ProviderTransport,
} from '@cosmew/models';
import type {Redactor} from '@cosmew/security';
import type {HostConfigStore} from '../config/host-config-store';
import {detectLocalWhisperBackend, runLocalWhisperTranscription} from './voice-local-runner';
import {
  applyAccountVoicePin,
  buildDedicatedFromPatch,
  createScopedVoiceSettings,
  invalidVoiceInput,
  resolveDedicatedVoiceEndpoint,
  validateVoiceSecretKey,
  voiceVaultKey,
  type StoredUserVoiceSettings,
  type VoicePreferenceStore,
} from './voice-transcription-helpers';
import {buildSanitizedVoiceVocabularyHint} from './voice-vocabulary';

export {voiceVaultKey, type StoredUserVoiceSettings, type VoicePreferenceStore};

export interface VoiceTranscriptionServiceDeps {
  settings: SettingsStore;
  preferences: VoicePreferenceStore;
  hostConfig: HostConfigStore;
  getFallbackRouting: () => Omit<HostModelRoutingConfig, 'diagnostics'>;
  getFallbackVoiceToml?: () => Omit<HostVoiceTomlConfig, 'diagnostics'>;
  vault: CredentialVault;
  redactor: Redactor;
  transport: (account: Account) => ProviderTransport;
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  onStatusChange?: () => void;
}

export interface ScopedVoiceTranscriptionPort extends VoiceTranscriptionPort {
  selectByRef(targetRef: string, accountRef?: string): Promise<VoiceStatus>;
}

export interface VoiceTranscriptionService extends ScopedVoiceTranscriptionPort {
  readonly ready: Promise<void>;
  setStatusChangeListener(listener: (() => void) | undefined): void;
  forSession(getActiveAccountId: () => string | null, getWorkspaceRoot?: () => string): ScopedVoiceTranscriptionPort;
}

export function createVoiceTranscriptionService(deps: VoiceTranscriptionServiceDeps): VoiceTranscriptionService {
  const env = deps.env ?? process.env;
  const vaultKeys = new Map<DedicatedVoicePresetId, string>();
  let vaultNotice: string | undefined;
  let onStatusChange = deps.onStatusChange;

  for (const preset of DEDICATED_VOICE_PRESETS) {
    const envVal = preset.defaultEnvVar ? env[preset.defaultEnvVar]?.trim() : undefined;
    if (envVal) deps.redactor.register(envVal);
  }

  const ready = (async () => {
    try {
      for (const presetId of DEDICATED_VOICE_PRESET_IDS) {
        const stored = await deps.vault.get({kind: 'keyring', key: voiceVaultKey(presetId)});
        if (stored?.trim()) {
          const clean = stored.trim();
          vaultKeys.set(presetId, clean);
          deps.redactor.register(clean);
        }
      }
      onStatusChange?.();
    } catch {
      vaultNotice =
        'Could not read stored Voice API keys from OS vault; environment variables and signed-in accounts still apply.';
    }
  })();

  const readHostState = () => {
    const fresh = deps.hostConfig.load();
    const routing = fresh.usable ? fresh.modelRouting : deps.getFallbackRouting();
    const voiceToml = fresh.usable ? fresh.voice : (deps.getFallbackVoiceToml?.() ?? {});
    return {routing, voiceToml};
  };

  const buildRouter = (store: SettingsStore): VoiceTranscriptionRouter =>
    new VoiceTranscriptionRouter({
      store,
      transport: deps.transport,
      fetchImpl: deps.fetch,
      sanitizeErrorText: text => deps.redactor.text(text),
      readPreferences: () => {
        const stored = deps.preferences.readVoiceSettings();
        const {voiceToml} = readHostState();
        return {
          ...stored.preferences,
          language:
            stored.preferences.language === 'auto' && voiceToml.language
              ? voiceToml.language
              : stored.preferences.language,
        };
      },
      readDedicated: () => {
        const stored = deps.preferences.readVoiceSettings();
        const {voiceToml} = readHostState();
        return resolveDedicatedVoiceEndpoint({stored, voiceToml, vaultKeys, env, redactor: deps.redactor});
      },
      readPinned: (): VoicePinnedTarget | null => {
        const stored = deps.preferences.readVoiceSettings();
        if (stored.pinnedKind === 'dedicated') return {kind: 'dedicated'};
        if (stored.pinnedKind === 'local') return {kind: 'local'};
        const sel = store.read().voiceSelection;
        return sel ? {kind: 'account', selection: sel} : null;
      },
      readLocalBackend: () => {
        const stored = deps.preferences.readVoiceSettings();
        const {voiceToml} = readHostState();
        return detectLocalWhisperBackend({
          customCommand: stored.dedicated?.command ?? voiceToml.command,
          modelPath: stored.dedicated?.modelPath ?? voiceToml.modelPath,
          env,
        });
      },
      routing: () => {
        const {routing, voiceToml} = readHostState();
        return {
          voiceModel: routing.voiceModel ?? (!voiceToml.baseURL && voiceToml.modelId ? voiceToml.modelId : undefined),
          voiceFallback: voiceToml.fallback ?? routing.voiceFallback,
        };
      },
      invokeLocalWire: input => {
        const stored = deps.preferences.readVoiceSettings();
        const {voiceToml} = readHostState();
        return runLocalWhisperTranscription({
          ...input,
          command: input.command ?? stored.dedicated?.command ?? voiceToml.command,
          modelPath: input.modelPath ?? stored.dedicated?.modelPath ?? voiceToml.modelPath,
          env,
        });
      },
    });

  const makeScoped = (
    getActiveAccountId?: () => string | null,
    getWorkspaceRoot?: () => string,
  ): ScopedVoiceTranscriptionPort => {
    const store = createScopedVoiceSettings(deps.settings, getActiveAccountId);
    const router = buildRouter(store);
    const currentNotice = () =>
      [...(deps.preferences.notices?.() ?? []), ...(vaultNotice ? [vaultNotice] : [])].join(' ') || undefined;

    return {
      status: () => router.status(currentNotice()),
      async update(patch: VoiceConfigPatch): Promise<VoiceStatus> {
        const stored = deps.preferences.readVoiceSettings();
        const nextPrefs: VoicePreferences = {...stored.preferences};
        if (patch.preferences) {
          if (typeof patch.preferences.enabled === 'boolean') nextPrefs.enabled = patch.preferences.enabled;
          if (patch.preferences.mode !== undefined) {
            if (!isVoiceMode(patch.preferences.mode)) throw invalidVoiceInput('Invalid voice mode.');
            nextPrefs.mode = patch.preferences.mode;
          }
          if (typeof patch.preferences.autoSubmit === 'boolean') nextPrefs.autoSubmit = patch.preferences.autoSubmit;
          if (patch.preferences.language !== undefined) {
            if (!isVoiceLanguage(patch.preferences.language)) throw invalidVoiceInput('Invalid voice language tag.');
            nextPrefs.language = patch.preferences.language.trim();
          }
          if (patch.preferences.deviceName !== undefined) {
            nextPrefs.deviceName = patch.preferences.deviceName?.trim() || null;
          }
        }

        let nextDedicated = stored.dedicated ?? null;
        if (patch.dedicated === null) {
          nextDedicated = null;
        } else if (patch.dedicated !== undefined) {
          if (!isDedicatedVoicePresetId(patch.dedicated.preset)) {
            throw invalidVoiceInput('Invalid dedicated voice preset.');
          }
          if (patch.dedicated.clearApiKey) {
            await deps.vault.delete({kind: 'keyring', key: voiceVaultKey(patch.dedicated.preset)});
            vaultKeys.delete(patch.dedicated.preset);
          }
          if (patch.dedicated.apiKey !== undefined) {
            const cleanKey = validateVoiceSecretKey(patch.dedicated.apiKey);
            deps.redactor.register(cleanKey);
            await deps.vault.set(voiceVaultKey(patch.dedicated.preset), cleanKey);
            vaultKeys.set(patch.dedicated.preset, cleanKey);
          }
          nextDedicated = buildDedicatedFromPatch(nextDedicated, patch.dedicated);
        }

        let nextPinnedKind = stored.pinnedKind ?? null;
        if (patch.pinned === null) {
          nextPinnedKind = null;
          applyAccountVoicePin(store, null);
        } else if (patch.pinned !== undefined) {
          if (patch.pinned.kind === 'account') {
            nextPinnedKind = null;
            applyAccountVoicePin(store, patch.pinned.selection);
          } else {
            nextPinnedKind = patch.pinned.kind;
            applyAccountVoicePin(store, null);
          }
        }

        deps.preferences.writeVoiceSettings({
          preferences: nextPrefs,
          pinnedKind: nextPinnedKind,
          dedicated: nextDedicated,
        });
        onStatusChange?.();
        return router.status(currentNotice());
      },
      async test(target?: string, signal?: AbortSignal): Promise<VoiceTestResult> {
        await ready;
        const startedAt = performance.now();
        const st = router.status(currentNotice());
        const probeAudio = createSilentProbeWavBytes(200);
        try {
          const res = await router.transcribe(
            {audio: probeAudio, ...(target?.trim() ? {model: target.trim()} : {})},
            signal,
          );
          const endpoint =
            res.candidate.kind === 'dedicated'
              ? (st.dedicated?.baseURL ?? 'dedicated')
              : res.candidate.kind === 'local'
                ? 'local://whisper'
                : (store.read().providers.find(p => p.id === res.candidate.providerId)?.baseURL ??
                  res.candidate.providerId);
          return {
            ok: true,
            candidateLabel: `${res.candidate.accountAlias} · ${res.candidate.modelId}`,
            wire: res.candidate.wire,
            endpoint,
            keySource: res.candidate.keySource,
            latencyMs: res.latencyMs,
            message: `Connected and verified STT endpoint (${res.latencyMs}ms).`,
          };
        } catch (error) {
          const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
          const fallbackCandidate = st.resolved?.candidate;
          const msg = error instanceof Error ? deps.redactor.text(error.message) : 'Voice connection test failed.';
          return {
            ok: false,
            candidateLabel: fallbackCandidate
              ? `${fallbackCandidate.accountAlias} · ${fallbackCandidate.modelId}`
              : (target ?? 'unconfigured'),
            wire: fallbackCandidate?.wire ?? st.dedicated?.wire ?? 'openai-audio',
            endpoint: st.dedicated?.baseURL ?? 'none',
            keySource: fallbackCandidate?.keySource ?? st.dedicated?.keySource ?? 'none',
            latencyMs,
            message: msg,
          };
        }
      },
      async transcribe(request: VoiceTranscriptionRequest, signal?: AbortSignal): Promise<VoiceTranscriptionResult> {
        await ready;
        const workspaceHint = buildSanitizedVoiceVocabularyHint({
          workspaceRoot: getWorkspaceRoot?.(),
          redactor: deps.redactor,
        });
        const callerHint = request.vocabularyHint
          ? deps.redactor
              .text(request.vocabularyHint)
              .replace(/[\r\n\0]+/g, ' ')
              .trim()
              .slice(0, 180)
          : '';
        const vocabularyHint = [workspaceHint, callerHint].filter(Boolean).join('. ').slice(0, 500) || undefined;
        return router.transcribe({...request, vocabularyHint}, signal);
      },
      async selectByRef(targetRef: string, accountRef?: string): Promise<VoiceStatus> {
        await ready;
        const trimmed = targetRef.trim();
        if (!trimmed || trimmed === 'auto' || trimmed === 'clear') return this.update({pinned: null});
        if (trimmed === 'dedicated') return this.update({pinned: {kind: 'dedicated'}});
        if (trimmed === 'local') return this.update({pinned: {kind: 'local'}});
        const st = router.status();
        const byId = st.candidates.find(c => c.id === trimmed);
        if (byId) {
          if (byId.kind === 'dedicated') return this.update({pinned: {kind: 'dedicated'}});
          if (byId.kind === 'local') return this.update({pinned: {kind: 'local'}});
          if (byId.accountId) {
            return this.update({
              pinned: {kind: 'account', selection: {accountId: byId.accountId, modelId: byId.modelId}},
            });
          }
        }
        const colon = !accountRef ? trimmed.indexOf(':') : -1;
        const scope = accountRef?.trim() || (colon > 0 ? trimmed.slice(0, colon) : undefined);
        const modelId = colon > 0 ? trimmed.slice(colon + 1) : trimmed;
        if (scope === 'dedicated') return this.update({pinned: {kind: 'dedicated'}});
        if (scope === 'local') return this.update({pinned: {kind: 'local'}});
        const state = store.read();
        const fallbackAccountId = st.candidates.find(c => c.kind === 'account' && c.modelId === modelId)?.accountId;
        const matchedAccount = scope
          ? state.accounts.find(a => a.id === scope || a.alias === scope || a.providerId === scope)
          : (state.accounts.find(a => a.id === state.activeAccountId) ??
            (fallbackAccountId ? state.accounts.find(a => a.id === fallbackAccountId) : undefined));
        if (!matchedAccount) {
          throw invalidVoiceInput(
            `Could not resolve voice account for "${targetRef}". Run "cosmew models voice list".`,
          );
        }
        return this.update({pinned: {kind: 'account', selection: {accountId: matchedAccount.id, modelId}}});
      },
    };
  };

  const root = makeScoped();
  return {
    ...root,
    ready,
    setStatusChangeListener(listener) {
      onStatusChange = listener;
    },
    forSession(getActiveAccountId, getWorkspaceRoot) {
      return makeScoped(getActiveAccountId, getWorkspaceRoot);
    },
  };
}
