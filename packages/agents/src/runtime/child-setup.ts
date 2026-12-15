import type {AgentTypeView, AgentTypesReport, HostAgentsConfig, SubagentToolOutcome} from '@cosmew/contracts';
import {exceedsAgentDepth, nextAgentDepth, resolveSubagentModelAndEffort} from '../budgets/config';
import {computeChildReservation, inheritChildLimits} from '../budgets/limits';
import {listBuiltinAgentProfiles} from '../profiles/builtins';
import {renderAgentCatalog} from '../profiles/policy';
import {normalizeCustomTools, resolveAgentProfile} from '../profiles/resolver';
import type {AgentProfile} from '../profiles/types';
import {reservedForChildren} from './reservations';
import {getPendingReservationMap} from './scheduler';
import type {PreparedChildSetup, SubagentManagerDeps, SubagentRuntimeState} from './state';

export function isSubagentsAvailable(state: SubagentRuntimeState): boolean {
  const cfg = state.config();
  if (!cfg.enabled) return false;
  return !exceedsAgentDepth(nextAgentDepth(state.currentDepth), cfg.maxDepth);
}

export function resolveChildModel(
  state: SubagentRuntimeState,
  profile: AgentProfile,
  parent: ReturnType<SubagentManagerDeps['getParentState']>,
  cfg: HostAgentsConfig,
  requestedModel?: string,
  requestedEffort?: string,
  defaultAccountId = parent.selection.accountId,
): ReturnType<typeof resolveSubagentModelAndEffort> {
  const resolve = (pinned: AgentProfile) =>
    resolveSubagentModelAndEffort({
      parentSelection: parent.selection,
      parentReasoningEffort: parent.reasoningEffort,
      profile: pinned,
      config: cfg,
      requestedModel,
      requestedEffort,
      lookupModel: (ref, accountId) => state.deps.lookupModel(ref, requestedModel ? defaultAccountId : accountId),
      availableModelIds: accountId => state.deps.availableModelIds(accountId),
    });
  const result = resolve(profile);
  // A custom definition's `model:` is a hint (Claude aliases like `sonnet` are not Cosmew models): when it does
  // not resolve, fall back to the parent's model instead of making the agent unusable.
  if (!result.ok && profile.custom && profile.model && !requestedModel) {
    const {model: _model, ...unpinned} = profile;
    return resolve(unpinned);
  }
  return result;
}

export function prepareChildSetup(
  state: SubagentRuntimeState,
  options: {
    mode: 'run' | 'resume';
    agentType: string;
    description: string;
    requestedModel?: string;
    requestedEffort?: string;
    defaultAccountId?: string;
    taskReasoningEffort?: string;
    background: boolean;
    isolated: boolean;
    parentIdOverride?: string;
  },
): {ok: true; value: PreparedChildSetup} | {ok: false; outcome: SubagentToolOutcome} {
  const {
    mode,
    agentType,
    description,
    requestedModel,
    requestedEffort,
    defaultAccountId,
    taskReasoningEffort,
    background,
    isolated,
    parentIdOverride,
  } = options;
  const cfg = state.config();
  const childDepth = nextAgentDepth(state.currentDepth);
  const targetField = mode === 'run' ? {target: description} : {};

  if (mode === 'run') {
    if (!cfg.enabled) {
      return {
        ok: false,
        outcome: {
          status: 'denied',
          code: 'DENIED',
          content: 'Subagents are disabled by configuration.',
          ...targetField,
        },
      };
    }
    if (exceedsAgentDepth(childDepth, cfg.maxDepth)) {
      return {
        ok: false,
        outcome: {
          status: 'error',
          code: 'AGENT_DEPTH_LIMIT',
          content: 'Agent depth limit reached. Solve the task yourself.',
          ...targetField,
        },
      };
    }
    if (state.scheduler.closed) {
      return {
        ok: false,
        outcome: {
          status: 'error',
          code: 'CANCELLED',
          content: 'The session is closing; no subagent was started.',
          ...targetField,
        },
      };
    }
  } else if (state.currentDepth > 0) {
    return {
      ok: false,
      outcome: {
        status: 'error',
        code: 'UNSUPPORTED',
        content: 'Idle subagents can only be resumed from the root session; nothing was started.',
      },
    };
  }

  const profile = resolveAgentProfile(agentType, cfg.roles, state.customLookup);
  if (!profile) {
    if (mode === 'resume') {
      return {
        ok: false,
        outcome: {
          status: 'error',
          code: 'INVALID_INPUT',
          content: `The agent type "${state.deps.redact(agentType)}" of this subagent is no longer available.`,
        },
      };
    }
    const custom = (state.deps.customAgents?.report().definitions ?? []).map(d => d.name);
    return {
      ok: false,
      outcome: {
        status: 'error',
        code: 'INVALID_INPUT',
        content: `Unknown agent_type "${state.deps.redact(agentType)}". Available agent types: explore, worker, general, plan${custom.length ? `, ${custom.map(n => state.deps.redact(n)).join(', ')}` : ''}.`,
        ...targetField,
      },
    };
  }

  if (mode === 'run' && background && state.currentDepth > 0) {
    return {
      ok: false,
      outcome: {
        status: 'error',
        code: 'UNSUPPORTED',
        content: 'Background subagents can only be started from the root session; run this one synchronously.',
        ...targetField,
      },
    };
  }

  const parent = state.deps.getParentState();
  if (parent.analysisOnly && !profile.readOnly) {
    return {
      ok: false,
      outcome: {
        status: 'denied',
        code: 'MODE_RESTRICTED',
        content:
          mode === 'resume'
            ? 'Plan and Review modes permit only read-only subagents. Nothing was executed.'
            : 'Plan and Review modes permit only read-only subagents (explore, plan). Nothing was executed.',
        ...targetField,
      },
    };
  }

  if (isolated) {
    if (state.currentDepth > 0) {
      return {
        ok: false,
        outcome: {
          status: 'error',
          code: 'UNSUPPORTED',
          content: 'Worktree isolation can only be requested from the root session.',
          ...targetField,
        },
      };
    }
    if (parent.analysisOnly) {
      return {
        ok: false,
        outcome: {
          status: 'denied',
          code: 'MODE_RESTRICTED',
          content: 'Plan and Review modes do not create worktrees. Nothing was executed.',
          ...targetField,
        },
      };
    }
    if (!state.deps.worktrees) {
      return {
        ok: false,
        outcome: {
          status: 'error',
          code: 'UNSUPPORTED',
          content: 'Worktree isolation is not available in this session.',
          ...targetField,
        },
      };
    }
  }

  const effectiveProfile = taskReasoningEffort ? {...profile, reasoningEffort: taskReasoningEffort} : profile;
  const resolvedModel = resolveChildModel(
    state,
    effectiveProfile,
    parent,
    cfg,
    requestedModel,
    requestedEffort,
    defaultAccountId,
  );
  if (!resolvedModel.ok) {
    const modelMissingOnResume =
      mode === 'resume' &&
      requestedModel &&
      !state.deps.lookupModel(requestedModel, defaultAccountId ?? parent.selection.accountId);
    return {
      ok: false,
      outcome: {
        status: 'error',
        code: resolvedModel.code,
        content: modelMissingOnResume
          ? 'The model of this subagent is no longer available.'
          : state.deps.redact(resolvedModel.message),
        ...targetField,
      },
    };
  }

  const remainingSlotsBeforeReserve = Math.max(1, state.scheduler.maxThreads() - state.scheduler.activeCount());
  const slot = state.scheduler.tryReserveSlot();
  if (!slot.ok) {
    return {
      ok: false,
      outcome: {
        status: 'error',
        code: 'AGENT_LIMIT_REACHED',
        content: `Agent thread limit reached (max_threads = ${slot.maxThreads}). Wait for running subagents to finish.`,
        ...targetField,
      },
    };
  }

  const parentReservationKey = parentIdOverride ?? parent.sessionId;
  const reserved = reservedForChildren(state, parentReservationKey);
  const inherited = inheritChildLimits(parent.limits, reserved, cfg, profile.defaultBudget);
  if (!inherited.ok) {
    slot.reservation.release();
    return {
      ok: false,
      outcome: {status: 'error', code: 'AGENT_BUDGET_EXHAUSTED', content: inherited.message, ...targetField},
    };
  }

  const initialReservation = computeChildReservation(
    parent.limits,
    reserved,
    inherited.limits,
    cfg,
    remainingSlotsBeforeReserve,
  );
  const pendingMap = getPendingReservationMap(state.scheduler);
  const pendingReservationId = crypto.randomUUID();
  pendingMap.set(pendingReservationId, {parentId: parentReservationKey, limits: initialReservation});
  let reservationReleased = false;
  const releasePendingReservation = () => {
    if (reservationReleased) return;
    reservationReleased = true;
    pendingMap.delete(pendingReservationId);
  };

  return {
    ok: true,
    value: {
      cfg,
      childDepth,
      profile,
      parent,
      inheritedLimits: inherited.limits,
      initialReservation,
      resolved: resolvedModel.value,
      slot: slot.reservation,
      pendingReservationId,
      releasePendingReservation,
    },
  };
}

/** Agent types offered to the model/UI: built-ins first, then custom definitions in precedence order. */
export function buildAgentTypesReport(state: SubagentRuntimeState): AgentTypesReport {
  const cfg = state.config();
  const types: AgentTypeView[] = listBuiltinAgentProfiles(cfg.roles).map(profile => ({
    name: profile.id,
    source: 'builtin',
    description: state.deps.redact(profile.description),
    tools: profile.allowedTools ? [...profile.allowedTools] : null,
    ...(profile.model ? {model: profile.model} : {}),
    ...(profile.reasoningEffort ? {reasoningEffort: profile.reasoningEffort} : {}),
  }));
  const custom = state.deps.customAgents?.report() ?? {definitions: [], errors: [], warnings: []};
  const warnings = [...custom.warnings, ...renderAgentCatalog(custom.definitions).warnings];
  for (const definition of custom.definitions) {
    const normalized = definition.tools ? normalizeCustomTools(definition.tools) : undefined;
    for (const name of normalized?.unknown ?? [])
      warnings.push({path: definition.shortPath, code: `UNKNOWN_TOOL:${state.deps.redact(name).slice(0, 40)}`});
    types.push({
      name: definition.name,
      source: definition.source,
      description: state.deps.redact(definition.description),
      tools: normalized ? normalized.tools : null,
      ...(definition.model ? {model: definition.model} : {}),
      ...(definition.reasoningEffort ? {reasoningEffort: definition.reasoningEffort} : {}),
      path: definition.shortPath,
    });
  }
  return {types, errors: custom.errors, warnings};
}

/** Model-facing catalog of custom agents; delivered as untrusted project context, never instructions. */
export function buildCatalogInstructions(state: SubagentRuntimeState): string {
  if (!isSubagentsAvailable(state)) return '';
  const report = state.deps.customAgents?.report();
  if (!report?.definitions.length) return '';
  return renderAgentCatalog(report.definitions.map(d => ({...d, description: state.deps.redact(d.description)}))).text;
}
