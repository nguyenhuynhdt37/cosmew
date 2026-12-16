import {CosmewError, type ImageModelCandidate, type ImageModelStatus} from '@cosmew/contracts';
import type {Application} from '../bootstrap/startup';
import {fail, output, str, type CliOptions} from './main-options';

const IMAGE_USE_USAGE = 'Usage: cosmew models image use <model> [--account <id-or-alias>] (or <account>:<model>).';

function invalidUsage(message: string): never {
  const err = new CosmewError('INVALID_INPUT');
  err.message = message;
  throw err;
}

function isResolvedCandidate(status: ImageModelStatus, candidate: ImageModelCandidate): boolean {
  return Boolean(
    status.resolved &&
    status.resolved.candidate.accountId === candidate.accountId &&
    status.resolved.candidate.modelId === candidate.modelId,
  );
}

function formatCandidateLine(status: ImageModelStatus, candidate: ImageModelCandidate, rank: number): string {
  const marker = isResolvedCandidate(status, candidate) ? '*' : ' ';
  const tags: string[] = [];
  if (candidate.pinned) tags.push('pinned');
  if (candidate.configuredDefault) tags.push('config');
  if (candidate.activeAccount) tags.push('active-account');
  tags.push(candidate.catalogVerified ? 'catalog' : 'preset');
  if (candidate.accountStatus === 'unvalidated') tags.push('unvalidated');
  return `  ${marker} ${rank}. [T${candidate.tier} · ${candidate.score}] ${candidate.accountAlias} · ${candidate.providerId}/${candidate.modelId} (${candidate.wire}) [${tags.join(', ')}]`;
}

function pinnedLabel(status: ImageModelStatus): string {
  if (!status.pinned) return 'auto (4-tier priority)';
  const match = status.candidates.find(
    c => c.accountId === status.pinned!.accountId && c.modelId === status.pinned!.modelId,
  );
  return match
    ? `${match.accountAlias} · ${match.providerId}/${match.modelId}`
    : `${status.pinned.accountId} · ${status.pinned.modelId} (stale / unavailable — run clear to reset)`;
}

export function formatPinnedImageBanner(status: ImageModelStatus): string {
  const chosen = status.resolved?.candidate;
  return chosen
    ? `Pinned image model: ${chosen.accountAlias} · ${chosen.providerId}/${chosen.modelId}`
    : 'Pinned image model updated.';
}

export function formatImageModelStatus(status: ImageModelStatus, banner?: string): string {
  const lines: string[] = [];
  if (banner) lines.push(banner);
  if (status.resolved) {
    const {candidate, source} = status.resolved;
    lines.push(
      `Active image model: ${candidate.accountAlias} · ${candidate.providerId}/${candidate.modelId} [source: ${source}, tier ${candidate.tier}, wire: ${candidate.wire}]`,
    );
  } else {
    lines.push(
      'Active image model: none (sign in to Google Gemini, OpenAI, OpenRouter, xAI, or configure a gateway image model)',
    );
  }
  lines.push(`Pinned: ${pinnedLabel(status)}`);
  lines.push(`Configured default ([model_routing].image_model): ${status.configuredModel ?? 'none'}`);
  lines.push(
    `Fallback on failure ([model_routing].image_fallback): ${status.fallbackEnabled ? 'enabled' : 'disabled'}`,
  );

  if (status.candidates.length === 0) {
    lines.push('Candidates: none');
  } else {
    lines.push(`Candidates (priority 1..${status.candidates.length}):`);
    status.candidates.forEach((candidate, index) => {
      lines.push(formatCandidateLine(status, candidate, index + 1));
    });
  }
  return lines.join('\n');
}

/** Bộ xử lý CLI cho `cosmew models image [list | use <model> [--account <alias-or-id>] | clear] [--json]`. */
export function handleImageModelsCommand(
  app: Application,
  subcommand: string | undefined,
  extraArgs: readonly string[],
  options: CliOptions,
): void {
  const json = !!options.json;
  const action = subcommand ?? 'list';

  if (action === 'list') {
    if (extraArgs.length > 0) fail();
    const status = app.imageGeneration.status();
    output(app, json ? status : formatImageModelStatus(status), json);
    return;
  }

  if (action === 'use') {
    if (extraArgs.length > 1) invalidUsage(IMAGE_USE_USAGE);
    const modelRef = extraArgs[0] ?? str(options, 'model') ?? fail();
    const accountRef = str(options, 'account');
    const status = app.imageGeneration.selectByRef(modelRef, accountRef);
    output(app, json ? status : formatImageModelStatus(status, formatPinnedImageBanner(status)), json);
    return;
  }

  if (action === 'clear') {
    if (extraArgs.length > 0) fail();
    const status = app.imageGeneration.select(null);
    output(
      app,
      json ? status : formatImageModelStatus(status, 'Cleared pinned image model; using automatic 4-tier priority.'),
      json,
    );
    return;
  }

  fail();
}
