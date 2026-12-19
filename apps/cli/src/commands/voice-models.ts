import {CosmewError, isDedicatedVoicePresetId, type VoiceModelCandidate, type VoiceStatus} from '@cosmew/contracts';
import type {Application} from '../bootstrap/startup';
import {fail, output, str, type CliOptions} from './main-options';

const VOICE_USAGE =
  'Usage: cosmew models voice [list | use <model|dedicated|local> [--account <alias>] | connect --preset <groq|openai|gemini|custom-http|local-cli> [--base-url <url>] [--model <id>] [--api-key <key>|--env-key <VAR>] | disconnect | test [target] | clear] [--json]';

function invalidUsage(message: string): never {
  const err = new CosmewError('INVALID_INPUT');
  err.message = message;
  throw err;
}

function isResolvedVoiceCandidate(status: VoiceStatus, candidate: VoiceModelCandidate): boolean {
  return status.resolved?.candidate.id === candidate.id;
}

function formatVoiceCandidateLine(status: VoiceStatus, candidate: VoiceModelCandidate, rank: number): string {
  const marker = isResolvedVoiceCandidate(status, candidate) ? '*' : ' ';
  const tags: string[] = [candidate.kind];
  if (candidate.pinned) tags.push('pinned');
  if (candidate.configuredDefault) tags.push('config');
  if (candidate.activeAccount) tags.push('active-account');
  if (candidate.keySource !== 'none') tags.push(`key:${candidate.keySource}`);
  return `  ${marker} ${rank}. [T${candidate.tier} · ${candidate.score}] ${candidate.accountAlias} · ${candidate.providerId}/${candidate.modelId} (${candidate.wire}) [${tags.join(', ')}]`;
}

export function formatVoiceModelStatus(status: VoiceStatus, banner?: string): string {
  const lines: string[] = [];
  if (banner) lines.push(banner);
  if (status.resolved) {
    const {candidate, source} = status.resolved;
    lines.push(
      `Active voice model: ${candidate.accountAlias} · ${candidate.providerId}/${candidate.modelId} [source: ${source}, wire: ${candidate.wire}]`,
    );
  } else {
    lines.push(
      'Active voice model: none (configure /voice setup, sign in to OpenAI/Gemini, or install whisper-cli locally)',
    );
  }
  lines.push(
    `Preferences: enabled=${status.preferences.enabled ? 'on' : 'off'}, mode=${status.preferences.mode}, language=${status.preferences.language}, autoSubmit=${status.preferences.autoSubmit ? 'on' : 'off'}, device=${status.preferences.deviceName ?? 'system-default'}`,
  );
  if (status.dedicated) {
    const d = status.dedicated;
    lines.push(
      `Dedicated Voice API: ${d.label} (${d.enabled ? 'enabled' : 'disabled'}, model=${d.modelId}, url=${d.baseURL}, key=${d.keySource}${d.fromConfigToml ? ', source=config.toml' : ''})`,
    );
  } else {
    lines.push('Dedicated Voice API: none');
  }
  lines.push(`Configured default ([model_routing].voice_model): ${status.configuredModel ?? 'none'}`);
  lines.push(`Fallback on failure: ${status.fallbackEnabled ? 'enabled' : 'disabled'}`);
  if (status.candidates.length === 0) {
    lines.push('Candidates: none');
  } else {
    lines.push(`Candidates (priority 1..${status.candidates.length}):`);
    status.candidates.forEach((c, idx) => lines.push(formatVoiceCandidateLine(status, c, idx + 1)));
  }
  if (status.notice) lines.push(`Notice: ${status.notice}`);
  return lines.join('\n');
}

/** Bộ xử lý CLI cho `cosmew models voice [list | use | connect | disconnect | test | clear] [--json]`. */
export async function handleVoiceModelsCommand(
  app: Application,
  subcommand: string | undefined,
  extraArgs: readonly string[],
  options: CliOptions,
  signal?: AbortSignal,
): Promise<void> {
  await app.voiceTranscription.ready;
  const json = !!options.json;
  const action = subcommand ?? 'list';

  if (action === 'list' || action === 'status') {
    if (extraArgs.length > 0) invalidUsage(VOICE_USAGE);
    const status = app.voiceTranscription.status();
    output(app, json ? status : formatVoiceModelStatus(status), json);
    return;
  }

  if (action === 'use') {
    if (extraArgs.length > 1) invalidUsage(VOICE_USAGE);
    const targetRef = extraArgs[0] ?? str(options, 'model') ?? invalidUsage(VOICE_USAGE);
    const accountRef = str(options, 'account');
    const status = await app.voiceTranscription.selectByRef(targetRef, accountRef);
    output(app, json ? status : formatVoiceModelStatus(status, 'Updated pinned voice transcription model.'), json);
    return;
  }

  if (action === 'clear') {
    if (extraArgs.length > 0) invalidUsage(VOICE_USAGE);
    const status = await app.voiceTranscription.update({pinned: null});
    output(
      app,
      json ? status : formatVoiceModelStatus(status, 'Cleared pinned voice model; using automatic priority.'),
      json,
    );
    return;
  }

  if (action === 'connect') {
    const presetRaw = extraArgs[0] ?? str(options, 'provider') ?? 'groq';
    if (!isDedicatedVoicePresetId(presetRaw)) invalidUsage(VOICE_USAGE);
    const baseURL = str(options, 'base-url');
    const modelId = str(options, 'model');
    const apiKey = str(options, 'api-key');
    const envKey = str(options, 'env-key');
    const status = await app.voiceTranscription.update({
      dedicated: {
        enabled: true,
        preset: presetRaw,
        ...(baseURL ? {baseURL} : {}),
        ...(modelId ? {modelId} : {}),
        ...(apiKey ? {apiKey} : {}),
        ...(envKey ? {envKey} : {}),
      },
      pinned: {kind: 'dedicated'},
    });
    output(app, json ? status : formatVoiceModelStatus(status, `Configured dedicated Voice API (${presetRaw}).`), json);
    return;
  }

  if (action === 'disconnect') {
    const status = await app.voiceTranscription.update({dedicated: null, pinned: null});
    output(app, json ? status : formatVoiceModelStatus(status, 'Removed dedicated Voice API configuration.'), json);
    return;
  }

  if (action === 'test') {
    const target = extraArgs[0] ?? str(options, 'model');
    const res = await app.voiceTranscription.test(target, signal);
    output(
      app,
      json
        ? res
        : `${res.ok ? 'OK' : 'FAILED'} · ${res.candidateLabel} (${res.wire}, key:${res.keySource}) — ${res.message}`,
      json,
    );
    return;
  }

  fail();
}
