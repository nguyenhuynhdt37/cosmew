import {CosmewError} from '@cosmew/contracts';
import {estimateInitialContext} from '@cosmew/core';
import type {CosmewBackendPorts} from '@cosmew/sdk';
import {validateImageAttachment} from '@cosmew/tools';
import type {WorkspacePortsDeps} from './types';

const ALLOWED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

export async function prepareWorkspaceImage(
  deps: WorkspacePortsDeps,
  input: Parameters<NonNullable<CosmewBackendPorts['prepareImage']>>[0],
) {
  if (
    !input ||
    !ALLOWED_IMAGE_TYPES.includes(input.mediaType) ||
    (typeof input.data === 'string') === (typeof input.path === 'string')
  ) {
    throw new CosmewError('INVALID_INPUT');
  }
  let data = input.data;
  if (typeof input.path === 'string') {
    const result = await deps.toolPort.invoke({id: crypto.randomUUID(), name: 'read', input: {path: input.path}});
    if (result.status !== 'ok') throw new CosmewError('POLICY');
    const attachment = result.attachments?.[0];
    if (!attachment || attachment.mime !== input.mediaType) throw new CosmewError('INVALID_INPUT');
    data = attachment.data;
  }
  try {
    return validateImageAttachment(input.mediaType, data!, text => deps.redactor.text(text));
  } catch {
    throw new CosmewError('INVALID_INPUT');
  }
}

function yieldTick(ms = 0): Promise<void> {
  return new Promise<void>(resolveTick => {
    const timer = setTimeout(resolveTick, ms);
    timer.unref?.();
  });
}

async function runDeferredDiscoverySteps(
  deps: WorkspacePortsDeps,
  signal?: AbortSignal,
  onUpdate?: () => void,
): Promise<void> {
  const aborted = () => Boolean(signal?.aborted || !deps.toolsEnabled());
  const tryLoad = (fn: () => void) => {
    try {
      fn();
    } catch {
      /* khởi động trước phần khám phá theo cơ chế best-effort */
    }
  };
  await yieldTick(20);
  if (aborted()) return;
  tryLoad(() => deps.catalogs.skills());
  await yieldTick();
  if (aborted()) return;
  tryLoad(() => deps.catalogs.agentDefinitions());
  await yieldTick();
  if (aborted()) return;
  if (deps.catalogs.memoriesEnabled) tryLoad(() => deps.catalogs.memories().list());
  if (aborted()) return;
  onUpdate?.();
  await yieldTick();
  if (aborted()) return;
  deps.catalogs.warmCommandRuntime();
  if (aborted()) return;
  tryLoad(() => deps.tools());
  deps.markDiscoveryReady();
  onUpdate?.();
}

export function createWorkspaceDiscoveryPreparer(deps: WorkspacePortsDeps) {
  let discoveryTask: Promise<void> | undefined;
  return async (signal?: AbortSignal, onUpdate?: () => void): Promise<void> => {
    if (!deps.isDiscoveryReady()) {
      discoveryTask ??= runDeferredDiscoverySteps(deps, signal, onUpdate).finally(() => {
        if (!deps.isDiscoveryReady()) discoveryTask = undefined;
      });
      await discoveryTask;
    }
    if (signal?.aborted || !deps.toolsEnabled()) return;
    if (deps.waitForMcp) await deps.waitForMcp(signal);
  };
}

export function previewWorkspaceContext(
  deps: WorkspacePortsDeps,
  selection: Parameters<NonNullable<CosmewBackendPorts['previewContext']>>[0],
  sessionId: Parameters<NonNullable<CosmewBackendPorts['previewContext']>>[1],
  draft: Parameters<NonNullable<CosmewBackendPorts['previewContext']>>[2],
) {
  const projectBytes = deps.projectInstructions.getProjectReportBytes();
  const active = sessionId ? deps.activeConversations.get(sessionId) : undefined;
  if (active) return active.previewContext(draft, projectBytes);
  if (!selection) return undefined;
  const account = deps.accounts.get(selection.accountId);
  if (account.status === 'logged-out') return undefined;
  if (sessionId) return deps.sessionHelpers.openStoredConversation(sessionId).conv.previewContext(draft, projectBytes);
  return estimateInitialContext(
    draft ? [draft] : [],
    deps.isDiscoveryReady() ? deps.modelTools(account, selection.modelId, deps.wiring.tools) : undefined,
    {
      budget: deps.wiring.budget,
      analysisOnly: deps.wiring.analysisOnly,
      additionalInstructions: deps.wiring.modeInstructions,
      contextLimit: () => deps.cachedModel(account, selection.modelId)?.contextLimit,
    },
    projectBytes,
  );
}
