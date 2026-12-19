import {
  CosmewError,
  modelIdSchema,
  type Account,
  type Provider,
  type VoiceModelCandidate,
  type VoiceTranscriptionRequest,
  type VoiceWireKind,
} from '@cosmew/contracts';
import {fingerprintForProvider} from '../catalog/metadata';
import {
  compareVoiceCandidates,
  inferExplicitVoiceWire,
  inferVoiceWire,
  isEligibleAccount,
  isVoiceSupportedProvider,
  officialVoicePresetsFor,
  scoreAccountVoiceModel,
} from './ranking';
import {
  candidateVoiceId,
  type ResolvedVoiceCandidate,
  type VoiceCatalogAccountEntry,
  type VoiceCatalogSnapshot,
  type VoiceModelSpec,
} from './types';

export {inferVoiceWire, isVoiceSupportedProvider};

function accountCatalogModels(catalogs: readonly VoiceCatalogAccountEntry[], accountId: string, provider: Provider) {
  const entries = catalogs.filter(entry => entry.accountId === accountId);
  if (!entries.length) return [];
  const fp = fingerprintForProvider(provider);
  const exact = entries.filter(entry => entry.providerFingerprint === fp);
  return (exact.length ? exact : entries).flatMap(entry => entry.models);
}

function parseVoiceModelSpec(rawInput: string | null | undefined, snap: VoiceCatalogSnapshot): VoiceModelSpec | null {
  const raw = rawInput?.trim();
  if (!raw) return null;
  const colon = raw.indexOf(':');
  if (colon > 0 && colon < raw.length - 1) {
    const prefix = raw.slice(0, colon);
    const knownScope =
      prefix === 'dedicated' ||
      prefix === 'local' ||
      snap.accounts.some(a => a.id === prefix || a.alias === prefix || a.providerId === prefix) ||
      snap.providers.some(p => p.id === prefix);
    if (knownScope) return {raw, scope: prefix, modelId: raw.slice(colon + 1)};
  }
  return {raw, modelId: raw};
}

function matchesVoiceSpec(c: VoiceModelCandidate, spec: VoiceModelSpec | null): boolean {
  if (!spec) return false;
  if (c.id === spec.raw) return true;
  if (spec.scope === 'dedicated') return c.kind === 'dedicated' && c.modelId === spec.modelId;
  if (spec.scope === 'local') return c.kind === 'local' && c.modelId === spec.modelId;
  return (
    c.modelId === spec.modelId &&
    (!spec.scope || c.accountId === spec.scope || c.accountAlias === spec.scope || c.providerId === spec.scope)
  );
}

/** Khám phá tất cả ứng viên phiên âm giọng nói từ Dedicated Voice API, các tài khoản đã đăng nhập và Local CLI. */
export function discoverVoiceCandidates(snapshot: VoiceCatalogSnapshot): VoiceModelCandidate[] {
  const providersById = new Map(snapshot.providers.map(p => [p.id, p]));
  const eligible = snapshot.accounts.filter(a => isEligibleAccount(a) && providersById.has(a.providerId));
  const configuredSpec = parseVoiceModelSpec(snapshot.configuredModel, snapshot);
  const result = new Map<string, VoiceModelCandidate>();

  const dedicated = snapshot.dedicated;
  const dedicatedBackendReady =
    !dedicated || dedicated.wire !== 'local-cli' || Boolean(snapshot.localBackend?.available);
  if (
    dedicated &&
    dedicated.enabled &&
    dedicatedBackendReady &&
    (!dedicated.requiresAuth || dedicated.keySource !== 'none')
  ) {
    const id = candidateVoiceId('dedicated', dedicated.modelId);
    const candidate: VoiceModelCandidate = {
      id,
      kind: 'dedicated',
      accountAlias: dedicated.label,
      providerId: dedicated.preset,
      providerName: dedicated.label,
      modelId: dedicated.modelId,
      modelName: `${dedicated.modelId} (${dedicated.label})`,
      wire: dedicated.wire,
      keySource: dedicated.keySource,
      tier: 1,
      score: 210,
      activeAccount: false,
      pinned: snapshot.pinned?.kind === 'dedicated',
      configuredDefault: false,
      catalogVerified: true,
    };
    candidate.configuredDefault = matchesVoiceSpec(candidate, configuredSpec);
    result.set(id, candidate);
  }

  const addAccountCandidate = (
    acc: Account,
    prov: Provider,
    modelId: string,
    modelName: string,
    wire: VoiceWireKind,
    verified: boolean,
  ) => {
    const id = candidateVoiceId('account', modelId, acc.id);
    const prev = result.get(id);
    if (prev && (!verified || prev.catalogVerified)) return;
    const {tier, score} = scoreAccountVoiceModel(prov, modelId, wire);
    const candidate: VoiceModelCandidate = {
      id,
      kind: 'account',
      accountId: acc.id,
      accountAlias: acc.alias,
      accountStatus: acc.status,
      providerId: prov.id,
      providerName: prov.name,
      modelId,
      modelName: modelName.slice(0, 300),
      wire,
      keySource: 'account',
      tier,
      score,
      activeAccount: acc.id === snapshot.activeAccountId,
      pinned:
        snapshot.pinned?.kind === 'account' &&
        snapshot.pinned.selection.accountId === acc.id &&
        snapshot.pinned.selection.modelId === modelId,
      configuredDefault: false,
      catalogVerified: verified,
    };
    candidate.configuredDefault = matchesVoiceSpec(candidate, configuredSpec);
    result.set(id, candidate);
  };

  for (const acc of eligible) {
    const prov = providersById.get(acc.providerId)!;
    if (!isVoiceSupportedProvider(prov)) continue;
    for (const model of accountCatalogModels(snapshot.catalogs, acc.id, prov)) {
      const wire = inferVoiceWire(prov, model.id);
      if (wire) addAccountCandidate(acc, prov, model.id, model.name || model.id, wire, true);
    }
    for (const modelId of prov.models ?? []) {
      const wire = inferVoiceWire(prov, modelId);
      if (wire) addAccountCandidate(acc, prov, modelId, modelId, wire, false);
    }
    for (const [id, name] of officialVoicePresetsFor(prov)) {
      const wire = inferVoiceWire(prov, id);
      if (wire) addAccountCandidate(acc, prov, id, name, wire, false);
    }
  }

  const ensureExplicitAccount = (acc: Account | undefined, modelId: string) => {
    if (!acc || !modelIdSchema.safeParse(modelId).success) return;
    const prov = providersById.get(acc.providerId);
    const wire = prov ? inferExplicitVoiceWire(prov, modelId) : null;
    if (prov && wire) addAccountCandidate(acc, prov, modelId, modelId, wire, false);
  };

  if (snapshot.pinned?.kind === 'account') {
    const pinnedAccountId = snapshot.pinned.selection.accountId;
    ensureExplicitAccount(
      eligible.find(a => a.id === pinnedAccountId),
      snapshot.pinned.selection.modelId,
    );
  }
  if (configuredSpec?.scope && configuredSpec.scope !== 'dedicated' && configuredSpec.scope !== 'local') {
    for (const acc of eligible) {
      if (
        acc.id === configuredSpec.scope ||
        acc.alias === configuredSpec.scope ||
        acc.providerId === configuredSpec.scope
      ) {
        ensureExplicitAccount(acc, configuredSpec.modelId);
      }
    }
  }

  if (snapshot.localBackend?.available) {
    const modelId = snapshot.localBackend.modelId ?? 'whisper-large-v3-turbo';
    const binary = snapshot.localBackend.binaryName ?? 'whisper-cli';
    const id = candidateVoiceId('local', modelId);
    const candidate: VoiceModelCandidate = {
      id,
      kind: 'local',
      accountAlias: `Local (${binary})`,
      providerId: 'local',
      providerName: 'Local Offline Whisper',
      modelId,
      modelName: `${modelId} (${binary})`,
      wire: 'local-cli',
      keySource: 'none',
      tier: 4,
      score: 155,
      activeAccount: false,
      pinned: snapshot.pinned?.kind === 'local',
      configuredDefault: false,
      catalogVerified: true,
    };
    candidate.configuredDefault = matchesVoiceSpec(candidate, configuredSpec);
    result.set(id, candidate);
  }

  return [...result.values()].sort(compareVoiceCandidates);
}

/** Phân giải ứng viên STT theo 5 tầng ưu tiên: Explicit -> Dedicated/Pinned -> Config -> Active Account -> Ranked/Local. */
export function resolveVoiceCandidate(
  snapshot: VoiceCatalogSnapshot,
  request?: Pick<VoiceTranscriptionRequest, 'model' | 'account'>,
  precomputed?: readonly VoiceModelCandidate[],
): ResolvedVoiceCandidate | null {
  const candidates = precomputed ? [...precomputed] : discoverVoiceCandidates(snapshot);

  if (request?.model || request?.account) {
    const spec = parseVoiceModelSpec(request.model, snapshot);
    const accountScope = request.account?.trim();
    const matched = candidates.find(c => {
      const accountOk =
        !accountScope ||
        c.accountId === accountScope ||
        c.accountAlias === accountScope ||
        c.providerId === accountScope ||
        c.kind === accountScope;
      const modelOk = !spec || matchesVoiceSpec(c, spec);
      return accountOk && modelOk;
    });
    if (!matched) {
      const err = new CosmewError('NOT_FOUND');
      err.message = `Requested voice transcription model "${request.model ?? request.account}" is not available.`;
      throw err;
    }
    return {candidate: matched, source: 'explicit'};
  }

  const pinned = candidates.find(c => c.pinned);
  if (pinned) return {candidate: pinned, source: 'pinned'};

  const dedicated = candidates.find(c => c.kind === 'dedicated');
  if (dedicated) return {candidate: dedicated, source: 'dedicated'};

  const configured = candidates.find(c => c.configuredDefault);
  if (configured) return {candidate: configured, source: 'config'};

  const active = candidates.find(c => c.activeAccount);
  if (active) return {candidate: active, source: 'active-account'};

  const first = candidates[0];
  if (!first) return null;
  return {candidate: first, source: first.kind === 'local' ? 'local-offline' : 'priority-ranked'};
}
