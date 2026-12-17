import type {PendingQuestion, PlanApprovalResolution, UserAnswers} from '@cosmew/contracts';
import type {CosmewClient} from '@cosmew/sdk';
import {mapSdkConfigError} from './formatters';
import {invalidParams, object, RpcError} from './transport/errors';
import {MODES, type AcpRuntime, type AcpSession} from './types';

export function modeState(client: CosmewClient) {
  return {currentModeId: client.permissionMode(), availableModes: MODES};
}

function modelChoices(client: CosmewClient) {
  const status = client.status();
  const cached = client.cachedModels(status.activeAccount?.id);
  const currentId = status.activeModel?.id ?? status.selection?.modelId;
  const seen = new Set<string>();
  const choices: {value: string; name: string; description?: string}[] = [];
  for (const model of cached) {
    if (seen.has(model.id)) continue;
    seen.add(model.id);
    choices.push({
      value: model.id,
      name: model.name || model.id,
      ...(model.contextLimit ? {description: `${model.contextLimit.toLocaleString('en-US')} ctx`} : {}),
    });
  }
  if (currentId && !seen.has(currentId)) {
    choices.unshift({value: currentId, name: currentId});
  }
  return choices;
}

export function configOptions(client: CosmewClient) {
  const status = client.status();
  const currentModelId = status.activeModel?.id ?? status.selection?.modelId ?? '';
  const options: Record<string, unknown>[] = [
    {
      id: 'mode',
      name: 'Permission Mode',
      category: 'mode',
      type: 'select',
      currentValue: status.permissionMode,
      options: MODES.map(mode => ({value: mode.id, name: mode.name, description: mode.description})),
    },
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: currentModelId,
      options: modelChoices(client),
    },
  ];
  const efforts = status.activeModel?.reasoningEfforts;
  if (efforts?.length && status.activeModel?.capabilities.reasoning !== 'unsupported') {
    options.push({
      id: 'reasoning_effort',
      name: 'Reasoning Effort',
      category: 'thought_level',
      type: 'select',
      currentValue: status.reasoningEffort ?? 'default',
      options: [
        {value: 'default', name: 'Default', description: 'Use model default reasoning effort'},
        ...efforts.map(level => ({value: level, name: level})),
      ],
    });
  }
  return options;
}

export function normalizeUserAnswers(raw: unknown, request: PendingQuestion): UserAnswers | undefined {
  const root = object(raw);
  if (!root || root.outcome === 'dismissed' || root.outcome === 'cancelled') return undefined;
  const map = object(root.answers) ?? root;
  const normalized: UserAnswers = {};
  for (const question of request.questions) {
    const entry = map[question.id];
    const values =
      typeof entry === 'string'
        ? [entry]
        : Array.isArray(entry)
          ? entry.map(item => String(item))
          : Array.isArray(object(entry)?.answers)
            ? (object(entry)!.answers as unknown[]).map(item => String(item))
            : undefined;
    const clean = values?.map(v => v.trim()).filter(Boolean);
    if (!clean?.length || (!question.multiple && clean.length > 1)) return undefined;
    normalized[question.id] = {answers: clean};
  }
  return normalized;
}

export function parsePlanApprovalResponse(raw: unknown): PlanApprovalResolution | 'cancel' {
  const res = object(raw);
  if (!res || res.outcome === 'cancelled' || res.decision === 'cancel' || res.mode === 'cancel') return 'cancel';
  const rawMode =
    typeof res.mode === 'string'
      ? res.mode
      : typeof res.decision === 'string'
        ? res.decision
        : res.outcome === 'approved'
          ? 'manual'
          : undefined;
  const feedback = typeof res.feedback === 'string' && res.feedback.trim() ? res.feedback.trim() : undefined;
  if (rawMode === 'manual' || rawMode === 'acceptEdits') {
    return feedback ? {mode: rawMode, feedback} : rawMode;
  }
  if ((rawMode === undefined || rawMode === 'feedback') && feedback) return {feedback};
  return 'cancel';
}

export function applyModeChange(runtime: AcpRuntime, session: AcpSession, modeId: unknown, emitConfigUpdate: boolean) {
  const mode = MODES.find(entry => entry.id === modeId);
  if (!mode) throw invalidParams('Unsupported Cosmew permission mode');
  runtime.touchSession(session);
  const previousModeId = session.client.permissionMode();
  const currentModeId = session.client.setPermissionMode(mode.id);
  if (currentModeId !== previousModeId) {
    session.permissions.abort();
    session.permissions = new AbortController();
  }
  runtime.send(session.id, {sessionUpdate: 'current_mode_update', currentModeId});
  if (emitConfigUpdate) {
    runtime.send(session.id, {sessionUpdate: 'config_option_update', configOptions: configOptions(session.client)});
  }
  return currentModeId;
}

interface ParsedModelChangeInput {
  modelId: string;
  requestedAccountId?: string;
  requestedEffort?: string;
  requestedFastMode?: boolean;
}

function parseModelChangeInput(input: {
  modelId: unknown;
  accountId?: unknown;
  reasoningEffort?: unknown;
  fastMode?: unknown;
}): ParsedModelChangeInput {
  if (typeof input.modelId !== 'string' || !input.modelId.trim()) throw invalidParams('Expected modelId');
  if (input.accountId !== undefined && (typeof input.accountId !== 'string' || !input.accountId.trim())) {
    throw invalidParams('Invalid accountId');
  }
  if (
    input.reasoningEffort !== undefined &&
    (typeof input.reasoningEffort !== 'string' || !input.reasoningEffort.trim())
  ) {
    throw invalidParams('Invalid reasoningEffort');
  }
  if (input.fastMode !== undefined && typeof input.fastMode !== 'boolean') throw invalidParams('Invalid fastMode');
  return {
    modelId: input.modelId.trim(),
    requestedAccountId: typeof input.accountId === 'string' ? input.accountId.trim() : undefined,
    requestedEffort: typeof input.reasoningEffort === 'string' ? input.reasoningEffort.trim() : undefined,
    requestedFastMode: typeof input.fastMode === 'boolean' ? input.fastMode : undefined,
  };
}

function resolveModelTarget(client: CosmewClient, parsed: ParsedModelChangeInput) {
  const beforeStatus = client.status();
  const targetAccountId = parsed.requestedAccountId ?? beforeStatus.activeAccount?.id;
  if (!targetAccountId) throw new RpcError(-32000, 'Run cosmew and /login first, then select an active model.');
  const targetAccount = client.listAccounts().find(account => account.id === targetAccountId);
  if (!targetAccount || targetAccount.status === 'logged-out') {
    throw invalidParams('Account is unavailable or logged out');
  }
  const targetModel = client.cachedModels(targetAccount.id).find(model => model.id === parsed.modelId);
  if (!targetModel) throw invalidParams('Unknown modelId');
  if (parsed.requestedEffort !== undefined && parsed.requestedEffort !== 'default') {
    if (
      !targetModel.reasoningEfforts?.includes(parsed.requestedEffort) ||
      targetModel.capabilities.reasoning === 'unsupported'
    ) {
      throw invalidParams('Unsupported reasoningEffort for selected model');
    }
  }
  return {beforeStatus, targetAccount, targetModel};
}

export function applyModelChange(
  runtime: AcpRuntime,
  session: AcpSession,
  input: {modelId: unknown; accountId?: unknown; reasoningEffort?: unknown; fastMode?: unknown},
) {
  if (session.turn || session.client.isSending()) throw invalidParams('Session has an active turn');
  const parsed = parseModelChangeInput(input);
  const {client} = session;
  const {beforeStatus, targetAccount, targetModel} = resolveModelTarget(client, parsed);

  const previousSelection = beforeStatus.selection;
  const selectionChanged =
    previousSelection?.accountId !== targetAccount.id || previousSelection?.modelId !== targetModel.id;
  runtime.touchSession(session);
  try {
    client.selectModel(targetModel.id, {accountId: targetAccount.id, scope: 'session'});
    if (parsed.requestedEffort !== undefined) client.setReasoningEffort(parsed.requestedEffort, {scope: 'session'});
    if (parsed.requestedFastMode !== undefined) client.setFastMode(parsed.requestedFastMode);
  } catch (error) {
    if (selectionChanged && previousSelection) {
      try {
        client.selectModel(previousSelection.modelId, {accountId: previousSelection.accountId, scope: 'session'});
      } catch {}
    }
    throw mapSdkConfigError(error, 'Could not update session model configuration');
  }

  if (selectionChanged) {
    session.permissions.abort();
    session.permissions = new AbortController();
  }
  const updatedConfig = configOptions(client);
  runtime.send(session.id, {sessionUpdate: 'config_option_update', configOptions: updatedConfig});
  const afterStatus = client.status();
  return {
    modelId: afterStatus.activeModel?.id ?? afterStatus.selection?.modelId ?? targetModel.id,
    accountId: afterStatus.activeAccount?.id ?? afterStatus.selection?.accountId ?? targetAccount.id,
    providerId: afterStatus.activeProvider?.id ?? targetAccount.providerId,
    reasoningEffort: afterStatus.reasoningEffort,
    fastMode: afterStatus.fastMode,
    configOptions: updatedConfig,
  };
}

export function setConfigOption(runtime: AcpRuntime, session: AcpSession, args: Record<string, unknown>) {
  if (typeof args.configId !== 'string' || !args.configId.trim()) throw invalidParams('Expected configId');
  if (typeof args.value !== 'string' || !args.value.trim()) throw invalidParams('Expected value');
  const configId = args.configId.trim();
  const value = args.value.trim();
  switch (configId) {
    case 'mode':
      applyModeChange(runtime, session, value, true);
      return {configOptions: configOptions(session.client)};
    case 'model':
      applyModelChange(runtime, session, {modelId: value});
      return {configOptions: configOptions(session.client)};
    case 'reasoning_effort': {
      if (session.turn || session.client.isSending()) throw invalidParams('Session has an active turn');
      runtime.touchSession(session);
      try {
        session.client.setReasoningEffort(value, {scope: 'session'});
      } catch (error) {
        throw mapSdkConfigError(error, 'Unsupported reasoning_effort value');
      }
      const updatedConfig = configOptions(session.client);
      runtime.send(session.id, {sessionUpdate: 'config_option_update', configOptions: updatedConfig});
      return {configOptions: updatedConfig};
    }
    default:
      throw invalidParams('Unsupported config option');
  }
}
