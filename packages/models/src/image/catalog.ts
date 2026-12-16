import {
  FutrynError,
  modelIdSchema,
  type Account,
  type ImageGenerationRequest,
  type ImageModelCandidate,
  type ImageWireKind,
  type Provider,
} from '@cosmew/contracts';
import type {ImageCatalogAccountEntry, ImageCatalogSnapshot, ResolvedImageCandidate} from './types';

const GEMINI_RE = /gemini.*image/i;
const IMAGEN_RE = /(?:^|\/)imagen[-_]/i;
const OPENAI_RE = /(?:^|\/)(?:gpt-image|dall-e)/i;
const XAI_RE = /(?:^|\/)grok-(?:2-image|imagine)/i;
const GATEWAY_RE = /(?:^|\/)(?:flux|ideogram|seedream|recraft|stable-diffusion|sdxl|sd3)/i;

const isEligible = (a: Account) => a.status !== 'logged-out' && a.status !== 'invalid';
const isGoogle = (p: Provider) => p.protocol === 'gemini' || p.protocol === 'vertex';
const isUnsupported = (p: Provider) =>
  p.protocol === 'anthropic' || p.protocol === 'bedrock' || p.protocol === 'vertex-anthropic';

function isOpenRouter(provider: Provider): boolean {
  if (provider.id === 'openrouter') return true;
  try {
    const host = new URL(provider.baseURL).hostname.toLowerCase();
    return host === 'openrouter.ai' || host.endsWith('.openrouter.ai');
  } catch {
    return false;
  }
}
const statusRank = (s: Account['status']) => (s === 'valid' ? 2 : s === 'unvalidated' ? 1 : 0);
const cmpText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const matchesScope = (a: {id: string; alias: string; providerId: string}, scope: string) =>
  a.id === scope || a.alias === scope || a.providerId === scope;

/** Classify a known image model ID to the wire adapter supported by `provider`. */
export function inferImageWire(provider: Provider, modelId: string): ImageWireKind | null {
  if (isUnsupported(provider)) return null;
  const google = isGoogle(provider);
  if (GEMINI_RE.test(modelId)) {
    if (google) return 'gemini-native';
    if (isOpenRouter(provider)) return 'chat-modalities';
    return provider.id !== 'openai' && provider.id !== 'chatgpt-api' && provider.protocol !== 'azure'
      ? 'openai-images'
      : null;
  }
  if (IMAGEN_RE.test(modelId)) return google ? 'gemini-imagen' : 'openai-images';
  if (google) return null;
  if (OPENAI_RE.test(modelId) || XAI_RE.test(modelId)) return 'openai-images';
  if (GATEWAY_RE.test(modelId)) {
    return isOpenRouter(provider) && /gemini/i.test(modelId) ? 'chat-modalities' : 'openai-images';
  }
  return null;
}

function inferExplicitImageWire(provider: Provider, modelId: string): ImageWireKind | null {
  const detected = inferImageWire(provider, modelId);
  if (detected || isUnsupported(provider)) return detected;
  if (isGoogle(provider)) return /imagen/i.test(modelId) ? 'gemini-imagen' : 'gemini-native';
  if (isOpenRouter(provider)) return 'chat-modalities';
  return 'openai-images';
}

function scoreAndTier(provider: Provider, id: string): {tier: number; score: number} {
  if (isGoogle(provider)) {
    if (/gemini-[3-9][^/]*pro[^/]*image/i.test(id)) return {tier: 1, score: 100};
    if (/gemini-[3-9][^/]*image/i.test(id)) return {tier: 1, score: 98};
    if (/gemini-2\.5[^/]*image/i.test(id)) return {tier: 1, score: 96};
    if (GEMINI_RE.test(id)) return {tier: 1, score: 94};
    return {tier: 1, score: /(?:^|\/)imagen-[4-9]/i.test(id) ? 93 : 90};
  }
  if (provider.id === 'openai' || provider.id === 'chatgpt-api' || provider.protocol === 'azure') {
    if (/(?:^|\/)gpt-image-(?:1\.5|[2-9])/i.test(id)) return {tier: 2, score: 88};
    if (/(?:^|\/)gpt-image-1-mini/i.test(id)) return {tier: 2, score: 82};
    if (/(?:^|\/)gpt-image/i.test(id)) return {tier: 2, score: 84};
    return {tier: 2, score: /(?:^|\/)dall-e-3/i.test(id) ? 80 : 78};
  }
  if (provider.id === 'xai' || provider.family === 'xai') {
    if (/(?:^|\/)grok-imagine/i.test(id)) return {tier: 4, score: 62};
    return {tier: 4, score: /(?:^|\/)grok-2-image/i.test(id) ? 58 : 55};
  }
  if (GEMINI_RE.test(id)) return {tier: 3, score: 75};
  if (/(?:^|\/)gpt-image/i.test(id)) return {tier: 3, score: 72};
  if (IMAGEN_RE.test(id)) return {tier: 3, score: 70};
  return {tier: 3, score: GATEWAY_RE.test(id) ? 68 : 65};
}

function officialPresetsFor(provider: Provider): readonly (readonly [string, string])[] {
  if (isGoogle(provider)) {
    return [
      ['gemini-2.5-flash-image', 'Gemini 2.5 Flash Image (Nano Banana)'],
      ['imagen-3.0-generate-002', 'Imagen 3.0'],
    ];
  }
  if (provider.id === 'openai') {
    return [
      ['gpt-image-1', 'GPT Image 1'],
      ['dall-e-3', 'DALL-E 3'],
    ];
  }
  if (provider.id === 'xai') return [['grok-2-image', 'Grok 2 Image']];
  if (provider.id === 'openrouter') return [['google/gemini-2.5-flash-image', 'Gemini 2.5 Flash Image (OpenRouter)']];
  return [];
}

function accountCatalogModels(catalogs: readonly ImageCatalogAccountEntry[], accountId: string, provider: Provider) {
  const entries = catalogs.filter(entry => entry.accountId === accountId);
  if (!entries.length) return [];
  const fp = JSON.stringify(provider);
  const exact = entries.filter(entry => entry.providerFingerprint === fp);
  return (exact.length ? exact : entries).flatMap(entry => entry.models);
}

type ModelSpec = {raw: string; scope?: string; modelId: string};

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

function compareCandidates(a: ImageModelCandidate, b: ImageModelCandidate): number {
  return (
    b.score - a.score ||
    a.tier - b.tier ||
    Number(b.catalogVerified) - Number(a.catalogVerified) ||
    statusRank(b.accountStatus) - statusRank(a.accountStatus) ||
    Number(b.activeAccount) - Number(a.activeAccount) ||
    cmpText(a.accountAlias, b.accountAlias) ||
    cmpText(a.modelId, b.modelId) ||
    cmpText(a.accountId, b.accountId)
  );
}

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

/** Discover and deterministically rank image-capable candidates across all eligible signed-in accounts. */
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

  // Ensure explicitly pinned or scoped-configured models on eligible accounts remain discoverable.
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
  const err = new FutrynError('NOT_FOUND');
  err.message = message;
  throw err;
}

/** Resolve the winning image candidate according to the 4-tier ADR 0200 priority order. */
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
