import type {PendingQuestion, PlanApprovalResolution, UserAnswers} from '@cosmew/contracts';
import type {FutrynClient} from '@cosmew/sdk';
import {mapSdkConfigError} from './formatters';
import {invalidParams, object, RpcError} from './rpc';
import {MODES, type AcpRuntime, type AcpSession} from './types';

export function modeState(client: FutrynClient) {
  return {currentModeId: client.permissionMode(), availableModes: MODES};
}

function modelChoices(client: FutrynClient) {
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

export function configOptions(client: FutrynClient) {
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
  if (!root) return undefined;
  if (root.outcome === 'dismissed' || root.outcome === 'cancelled') return undefined;
  const map = object(root.answers) ?? root;
  const normalized: UserAnswers = {};
  for (const question of request.questions) {
    const entry = map[question.id];
    let values: string[] | undefined;
    if (typeof entry === 'string') values = [entry];
    else if (Array.isArray(entry)) values = entry.map(item => String(item));
    else {
      const obj = object(entry);
      if (Array.isArray(obj?.answers)) values = obj.answers.map(item => String(item));
    }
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
  if (rawMode === undefined && feedback) return {feedback};
  if (rawMode === 'feedback' && feedback) return {feedback};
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

export function applyModelChange(
  runtime: AcpRuntime,
  session: AcpSession,
  input: {modelId: unknown; accountId?: unknown; reasoningEffort?: unknown; fastMode?: unknown},
) {
  if (session.turn || session.client.isSending()) throw invalidParams('Session has an active turn');
  if (typeof input.modelId !== 'string' || !input.modelId.trim()) throw invalidParams('Expected modelId');
  const modelId = input.modelId.trim();
  if (input.accountId !== undefined && (typeof input.accountId !== 'string' || !input.accountId.trim()))
    throw invalidParams('Invalid accountId');
  const requestedAccountId = typeof input.accountId === 'string' ? input.accountId.trim() : undefined;
  if (
    input.reasoningEffort !== undefined &&
    (typeof input.reasoningEffort !== 'string' || !input.reasoningEffort.trim())
  )
    throw invalidParams('Invalid reasoningEffort');
  const requestedEffort = typeof input.reasoningEffort === 'string' ? input.reasoningEffort.trim() : undefined;
  if (input.fastMode !== undefined && typeof input.fastMode !== 'boolean') throw invalidParams('Invalid fastMode');
  const requestedFastMode = typeof input.fastMode === 'boolean' ? input.fastMode : undefined;

  const {client} = session;
  const beforeStatus = client.status();
  const targetAccountId = requestedAccountId ?? beforeStatus.activeAccount?.id;
  if (!targetAccountId) throw new RpcError(-32000, 'Run cosmew and /login first, then select an active model.');
  const targetAccount = client.listAccounts().find(account => account.id === targetAccountId);
  if (!targetAccount || targetAccount.status === 'logged-out') {
    throw invalidParams('Account is unavailable or logged out');
  }
  const targetModel = client.cachedModels(targetAccount.id).find(model => model.id === modelId);
  if (!targetModel) throw invalidParams('Unknown modelId');
  if (requestedEffort !== undefined && requestedEffort !== 'default') {
    if (
      !targetModel.reasoningEfforts?.includes(requestedEffort) ||
      targetModel.capabilities.reasoning === 'unsupported'
    ) {
      throw invalidParams('Unsupported reasoningEffort for selected model');
    }
  }

  const previousSelection = beforeStatus.selection;
  const selectionChanged =
    previousSelection?.accountId !== targetAccount.id || previousSelection?.modelId !== targetModel.id;
  runtime.touchSession(session);
  try {
    client.selectModel(targetModel.id, {accountId: targetAccount.id, scope: 'session'});
    if (requestedEffort !== undefined) {
      client.setReasoningEffort(requestedEffort, {scope: 'session'});
    }
    if (requestedFastMode !== undefined) {
      client.setFastMode(requestedFastMode);
    }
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
    case 'reasoning_effort':
      if (session.turn || session.client.isSending()) throw invalidParams('Session has an active turn');
      runtime.touchSession(session);
      try {
        session.client.setReasoningEffort(value, {scope: 'session'});
      } catch (error) {
        throw mapSdkConfigError(error, 'Unsupported reasoning_effort value');
      }
      {
        const updatedConfig = configOptions(session.client);
        runtime.send(session.id, {sessionUpdate: 'config_option_update', configOptions: updatedConfig});
        return {configOptions: updatedConfig};
      }
    default:
      throw invalidParams('Unsupported config option');
  }
}
