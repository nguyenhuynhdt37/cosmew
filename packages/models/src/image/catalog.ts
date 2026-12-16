import {
  CosmewError,
  modelIdSchema,
  type Account,
  type ImageGenerationRequest,
  type ImageModelCandidate,
  type ImageWireKind,
  type Provider,
} from '@cosmew/contracts';
import {fingerprintForProvider} from '../catalog/metadata';
import {
  cmpText,
  compareCandidates,
  inferExplicitImageWire,
  inferImageWire,
  isImageSupportedProvider,
  matchesScope,
  officialPresetsFor,
  scoreAndTier,
  statusRank,
} from './ranking';
import type {ImageCatalogAccountEntry, ImageCatalogSnapshot, ModelSpec, ResolvedImageCandidate} from './types';

export {inferImageWire, isImageSupportedProvider};

const isEligible = (a: Account): boolean => a.status !== 'logged-out' && a.status !== 'invalid';

function accountCatalogModels(catalogs: readonly ImageCatalogAccountEntry[], accountId: string, provider: Provider) {
  const entries = catalogs.filter(entry => entry.accountId === accountId);
  if (!entries.length) return [];
  const fp = fingerprintForProvider(provider);
  const exact = entries.filter(entry => entry.providerFingerprint === fp);
  return (exact.length ? exact : entries).flatMap(entry => entry.models);
}

function parseModelSpec(rawInput: string | null | undefined, snap: ImageCatalogSnapshot): ModelSpec | null {
  const raw = rawInput?.trim();
  if (!raw) return null;
  const colon = raw.indexOf(':');
  if (colon > 0 && colon < raw.length - 1) {
    const prefix = raw.slice(0, colon);
    if (snap.accounts.some(a => matchesScope(a, prefix)) || snap.providers.some(p => p.id === prefix)) {
      return {raw, scope: prefix, modelId: raw.slice(colon + 1)};
    }
  }
  return {raw, modelId: raw};
}

const matchesSpec = (c: ImageModelCandidate, spec: ModelSpec | null): boolean =>
  Boolean(
    spec &&
    c.modelId === spec.modelId &&
    (!spec.scope || c.accountId === spec.scope || c.accountAlias === spec.scope || c.providerId === spec.scope),
  );

function buildCandidate(
  snap: ImageCatalogSnapshot,
  configuredSpec: ModelSpec | null,
  account: Account,
  provider: Provider,
  info: {id: string; name: string; wire: ImageWireKind; verified: boolean},
): ImageModelCandidate {
  const {tier, score} = scoreAndTier(provider, info.id);
  const candidate: ImageModelCandidate = {
    accountId: account.id,
    accountAlias: account.alias,
    accountStatus: account.status,
    providerId: provider.id,
    providerName: provider.name,
    modelId: info.id,
    modelName: info.name.slice(0, 300),
    wire: info.wire,
    tier,
    score,
    activeAccount: account.id === snap.activeAccountId,
    pinned: snap.pinned?.accountId === account.id && snap.pinned.modelId === info.id,
    configuredDefault: false,
    catalogVerified: info.verified,
  };
  candidate.configuredDefault = matchesSpec(candidate, configuredSpec);
  return candidate;
}

function prepareContext(snap: ImageCatalogSnapshot) {
  const providersById = new Map(snap.providers.map(p => [p.id, p]));
  const eligible = snap.accounts.filter(a => isEligible(a) && providersById.has(a.providerId));
  const configuredSpec = parseModelSpec(snap.configuredModel, snap);
  return {providersById, eligible, configuredSpec};
}

/** Khám phá và xếp hạng tất định các ứng viên có khả năng tạo ảnh trên mọi tài khoản đủ điều kiện đã đăng nhập. */
export function discoverImageCandidates(snapshot: ImageCatalogSnapshot): ImageModelCandidate[] {
  const {providersById, eligible, configuredSpec} = prepareContext(snapshot);
  const result = new Map<string, ImageModelCandidate>();
  const add = (acc: Account, prov: Provider, id: string, name: string, wire: ImageWireKind, verified: boolean) => {
    const key = `${acc.id}\u0000${id}`;
    const prev = result.get(key);
    if (!prev || (verified && !prev.catalogVerified)) {
      result.set(key, buildCandidate(snapshot, configuredSpec, acc, prov, {id, name, wire, verified}));
    }
  };

  for (const acc of eligible) {
    const prov = providersById.get(acc.providerId)!;
    let found = 0;
    for (const model of accountCatalogModels(snapshot.catalogs, acc.id, prov)) {
      const wire = inferImageWire(prov, model.id);
      if (wire) {
        found++;
        add(acc, prov, model.id, model.name || model.id, wire, true);
      }
    }
    for (const modelId of prov.models ?? []) {
      const wire = inferImageWire(prov, modelId);
      if (wire) {
        found++;
        add(acc, prov, modelId, modelId, wire, false);
      }
    }
    if (found === 0) {
      for (const [id, name] of officialPresetsFor(prov)) {
        const wire = inferImageWire(prov, id);
        if (wire) add(acc, prov, id, name, wire, false);
      }
    }
  }

  // Đảm bảo các model được ghim tường minh hoặc cấu hình theo phạm vi trên tài khoản đủ điều kiện vẫn khám phá được.
  const ensureExplicit = (acc: Account | undefined, modelId: string) => {
    if (!acc || !modelIdSchema.safeParse(modelId).success) return;
    const prov = providersById.get(acc.providerId);
    const wire = prov ? inferExplicitImageWire(prov, modelId) : null;
    if (prov && wire) add(acc, prov, modelId, modelId, wire, false);
  };
  if (snapshot.pinned)
    ensureExplicit(
      eligible.find(a => a.id === snapshot.pinned!.accountId),
      snapshot.pinned.modelId,
    );
  if (configuredSpec?.scope) {
    for (const acc of eligible.filter(a => matchesScope(a, configuredSpec.scope!))) {
      ensureExplicit(acc, configuredSpec.modelId);
    }
  }

  return [...result.values()].sort(compareCandidates);
}

function notFound(message: string): never {
  const err = new CosmewError('NOT_FOUND');
  err.message = message;
  throw err;
}

interface ExplicitResolutionContext {
  snapshot: ImageCatalogSnapshot;
  candidates: readonly ImageModelCandidate[];
  providersById: ReadonlyMap<string, Provider>;
  eligible: readonly Account[];
  configuredSpec: ModelSpec | null;
  reqAccount?: string;
  reqModelRaw?: string;
}

function resolveExplicitCandidate(ctx: ExplicitResolutionContext): ResolvedImageCandidate {
  const {snapshot, candidates, providersById, eligible, configuredSpec, reqAccount, reqModelRaw} = ctx;
  const spec = parseModelSpec(reqModelRaw, snapshot);
  const scoped = Boolean(reqAccount || spec?.scope);
  const matching = eligible.filter(
    a => (!reqAccount || matchesScope(a, reqAccount)) && (!spec?.scope || matchesScope(a, spec.scope)),
  );
  if (scoped && !matching.length) {
    notFound(`Image account "${reqAccount ?? spec?.scope}" was not found or is not signed in.`);
  }
  const allowedIds = new Set(matching.map(a => a.id));
  const hit = candidates.find(c => (!scoped || allowedIds.has(c.accountId)) && (!spec || c.modelId === spec.modelId));
  if (hit) return {candidate: hit, source: 'explicit'};
  if (spec && scoped) {
    if (!modelIdSchema.safeParse(spec.modelId).success) {
      notFound(`Image model "${spec.modelId}" is not a valid model ID.`);
    }
    const target = [...matching].sort(
      (a, b) =>
        statusRank(b.status) - statusRank(a.status) ||
        Number(b.id === snapshot.activeAccountId) - Number(a.id === snapshot.activeAccountId) ||
        cmpText(a.alias, b.alias) ||
        cmpText(a.id, b.id),
    )[0];
    const prov = target ? providersById.get(target.providerId) : undefined;
    const wire = prov ? inferExplicitImageWire(prov, spec.modelId) : null;
    if (!target || !prov || !wire) {
      notFound(
        `Account "${reqAccount ?? spec.scope}" (${prov?.protocol ?? 'unknown'}) does not support image generation.`,
      );
    }
    return {
      candidate: buildCandidate(snapshot, configuredSpec, target, prov, {
        id: spec.modelId,
        name: spec.modelId,
        wire,
        verified: false,
      }),
      source: 'explicit',
    };
  }
  notFound(
    reqAccount && !reqModelRaw
      ? `Account "${reqAccount}" has no supported image generation models.`
      : `Image model "${reqModelRaw}" was not found on any signed-in account.`,
  );
}

/** Chọn ứng viên tạo ảnh thắng cuộc theo thứ tự ưu tiên 4 tầng của ADR 0200. */
export function resolveImageCandidate(
  snapshot: ImageCatalogSnapshot,
  request?: Pick<ImageGenerationRequest, 'model' | 'account'>,
  precomputed?: readonly ImageModelCandidate[],
): ResolvedImageCandidate | null {
  const candidates = precomputed ?? discoverImageCandidates(snapshot);
  const {providersById, eligible, configuredSpec} = prepareContext(snapshot);

  const reqAccount = request?.account?.trim() || undefined;
  const reqModelRaw = request?.model?.trim() || undefined;
  if (reqAccount || reqModelRaw) {
    return resolveExplicitCandidate({
      snapshot,
      candidates,
      providersById,
      eligible,
      configuredSpec,
      reqAccount,
      reqModelRaw,
    });
  }

  if (snapshot.pinned) {
    const pinned = candidates.find(
      c => c.accountId === snapshot.pinned!.accountId && c.modelId === snapshot.pinned!.modelId,
    );
    if (pinned) return {candidate: pinned, source: 'pinned'};
  }
  if (configuredSpec) {
    const configured = candidates.find(c => matchesSpec(c, configuredSpec));
    if (configured) return {candidate: configured, source: 'config'};
  }
  if (snapshot.activeAccountId) {
    const active = candidates.find(c => c.accountId === snapshot.activeAccountId);
    if (active) return {candidate: active, source: 'active-account'};
  }
  return candidates.length ? {candidate: candidates[0]!, source: 'priority-ranked'} : null;
}
