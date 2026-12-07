import {
  CosmewError,
  normalizeVerificationMode,
  recoveredVerification,
  validMcpServerName,
  verificationModeSchema,
  verificationOptionsSchema,
  type RecoveredConversation,
  type StoredVerificationMode,
  type VerificationBrowserConfigResult,
  type VerificationBrowserServer,
  type VerificationFreshness,
  type VerificationMode,
  type VerificationOptions,
  type VerificationQaBrowser,
  type VerificationRoundDelta,
  type VerificationSnapshot,
  type VerificationVerdict,
} from '@cosmew/contracts';
import type {CosmewBackendPorts} from './types';

export interface VerificationHost {
  readonly ports: CosmewBackendPorts;
  currentSessionId(): string | undefined;
  isSending(): boolean;
  notifyStateChange(): void;
}

/**
 * Owns verification mode, option overrides, mechanical rechecks,
 * workspace freshness checks, and recovery across session resume/fork/rewind.
 */
export class VerificationController {
  private verificationDefault: VerificationMode = 'off';
  private readonly verificationOverrides = new Map<string | undefined, VerificationMode>();
  private readonly verificationOptions = new Map<string | undefined, VerificationOptions>();
  private persistPendingVerificationMode = false;
  private verificationRecord?: {
    sessionId: string;
    verdict: VerificationVerdict | null;
    freshness?: VerificationFreshness;
    resumedMode?: StoredVerificationMode;
    rounds?: VerificationRoundDelta[];
  };
  private verificationFreshnessTask?: {controller: AbortController; promise: Promise<void>};
  private verificationRecheck?: AbortController;
  private resumeEpoch = 0;

  constructor(private readonly host: VerificationHost) {}

  isRechecking(): boolean {
    return Boolean(this.verificationRecheck);
  }

  hasRecordForSession(sessionId: string): boolean {
    return this.verificationRecord?.sessionId === sessionId;
  }

  invalidateFreshnessForTurn(sessionId: string): void {
    if (this.verificationRecord?.sessionId === sessionId && this.verificationRecord.verdict) {
      if (this.verificationRecord.freshness) this.verificationRecord.freshness = 'unavailable';
      this.abortVerificationFreshness();
    }
  }

  settleInterruptedTurn(sessionId: string, getRecovery: () => RecoveredConversation | undefined): boolean {
    const unsettled =
      this.verificationRecord?.sessionId === sessionId && this.verificationRecord.verdict?.stopReason === 'in_progress'
        ? this.verificationRecord.verdict
        : undefined;
    if (!unsettled) return false;
    try {
      this.restoreVerification(sessionId, getRecovery());
    } catch {
      // The durable journal may be unavailable during teardown.
    }
    if (!this.verificationRecord?.verdict || this.verificationRecord.verdict.stopReason === 'in_progress')
      this.recordVerification(sessionId, {...unsettled, status: 'unknown', stopReason: 'interrupted'});
    return true;
  }

  carryOnFork(fromId: string, toId: string): void {
    const verificationMode = this.sessionVerificationMode(fromId);
    if (verificationMode !== undefined) this.rememberVerificationMode(toId, verificationMode);
    const verificationOptions = this.verificationOptions.get(fromId);
    if (verificationOptions) this.verificationOptions.set(toId, {...verificationOptions});
  }

  deleteSessionState(sessionId: string): void {
    this.verificationOverrides.delete(sessionId);
    this.verificationOptions.delete(sessionId);
    this.rememberVerificationMode(sessionId);
  }

  private sessionVerificationMode(id: string | undefined): VerificationMode | undefined {
    const override = this.verificationOverrides.get(id);
    if (override !== undefined || id === undefined) return override;
    const modes =
      this.host.ports.userPreferencesStore?.readSessionVerificationModes?.() ??
      this.host.ports.settings.read().sessionVerificationModes;
    const stored = modes?.[id];
    return stored === undefined ? undefined : normalizeVerificationMode(stored);
  }

  verification(): VerificationSnapshot {
    const settings = this.host.ports.userPreferencesStore?.readVerification?.();
    const settingsMode = settings ? normalizeVerificationMode(settings.mode) : this.verificationDefault;
    const id = this.host.currentSessionId();
    const mode = this.sessionVerificationMode(id) ?? settingsMode;
    const record = this.verificationRecord?.sessionId === id ? this.verificationRecord : undefined;
    const merged = {
      ...verificationOptionsSchema.strip().parse(settings ?? {}),
      ...this.verificationOptions.get(id),
    };
    const options = this.host.ports.mechanicalVerificationOnly
      ? merged.maxCorrectionRounds === undefined
        ? {}
        : {maxCorrectionRounds: merged.maxCorrectionRounds}
      : this.verificationSettingsOptions(merged);
    return {
      mode,
      settingsMode,
      verdict: structuredClone(record?.verdict ?? null),
      ...(record?.freshness ? {freshness: record.freshness} : {}),
      ...(record?.resumedMode && record.resumedMode !== mode ? {resumedFromMode: record.resumedMode} : {}),
      ...(Object.keys(options).length ? {options} : {}),
      ...(record?.rounds?.length ? {rounds: structuredClone(record.rounds)} : {}),
    };
  }

  setVerificationMode(mode: VerificationMode, scope: 'session' | 'user' | 'run' = 'session'): VerificationSnapshot {
    if (!verificationModeSchema.safeParse(mode).success || !['session', 'user', 'run'].includes(scope))
      throw new CosmewError('INVALID_INPUT');
    const id = this.host.currentSessionId();
    if (scope === 'user') {
      const preferences = this.host.ports.userPreferencesStore;
      if (preferences?.writeVerification) {
        this.saveVerificationSettings(mode, this.verification().options ?? {});
        this.verificationOptions.delete(id);
      } else preferences?.writeVerificationMode?.(mode);
      if (id && this.sessionVerificationMode(id) !== undefined) this.rememberVerificationMode(id);
      this.verificationDefault = mode;
      this.verificationOverrides.delete(id);
    } else {
      if (scope === 'session' && id) this.rememberVerificationMode(id, mode);
      if (!id) this.persistPendingVerificationMode = scope === 'session';
      this.verificationOverrides.set(id, mode);
    }
    this.host.notifyStateChange();
    return this.verification();
  }

  private verificationSettingsOptions(options: VerificationOptions): Omit<
    VerificationOptions,
    'qaModel' | 'qaBrowser'
  > & {
    qaModel?: NonNullable<VerificationOptions['qaModel']>;
    qaBrowser?: VerificationQaBrowser;
  } {
    const {qaModel, qaBrowser, ...rest} = options;
    return structuredClone({...rest, ...(qaModel ? {qaModel} : {}), ...(qaBrowser ? {qaBrowser} : {})});
  }

  private saveVerificationSettings(mode: VerificationMode, options: VerificationOptions): void {
    const preferences = this.host.ports.userPreferencesStore;
    if (!preferences?.writeVerification) throw new CosmewError('UNSUPPORTED');
    const budget = preferences.readVerification?.().budget;
    preferences.writeVerification({mode, ...(budget ? {budget} : {}), ...this.verificationSettingsOptions(options)});
  }

  async setVerificationOptions(
    patch: VerificationOptions,
    scope: 'session' | 'user' = 'session',
  ): Promise<VerificationSnapshot> {
    const parsed = verificationOptionsSchema.safeParse(patch);
    if (!parsed.success || !['session', 'user'].includes(scope)) throw new CosmewError('INVALID_INPUT');
    if (this.host.ports.mechanicalVerificationOnly && Object.keys(patch).some(key => key !== 'maxCorrectionRounds'))
      throw new CosmewError('UNSUPPORTED');
    const id = this.host.currentSessionId();
    const changes = parsed.data;
    for (const key of ['qaModel', 'qaBrowser'] as const) {
      if (Object.hasOwn(patch, key) && changes[key] === undefined) changes[key] = null;
    }
    if (scope === 'user') {
      const current = this.verification();
      this.saveVerificationSettings(current.settingsMode, {...current.options, ...changes});
      this.verificationOptions.delete(id);
    } else this.verificationOptions.set(id, {...this.verificationOptions.get(id), ...changes});
    this.host.notifyStateChange();
    return this.verification();
  }

  async listVerificationBrowserServers(): Promise<VerificationBrowserServer[]> {
    return structuredClone(this.host.ports.listVerificationBrowserServers?.() ?? []);
  }

  async applyVerificationBrowserConfig(server?: string): Promise<VerificationBrowserConfigResult> {
    if (server !== undefined && !validMcpServerName(server)) throw new CosmewError('INVALID_INPUT');
    if (this.host.isSending() || this.verificationRecheck) throw new CosmewError('POLICY');
    const config = this.verification().options?.qaBrowser;
    if (!config) return {applied: false, message: 'Configure a QA browser first.', snapshot: this.verification()};
    const apply = this.host.ports.applyVerificationBrowserConfig;
    if (!apply) throw new CosmewError('UNSUPPORTED');
    const result = await apply(config, server);
    this.host.notifyStateChange();
    return {...result, snapshot: this.verification()};
  }

  private rememberVerificationMode(sessionId: string, mode?: VerificationMode): void {
    const preferences = this.host.ports.userPreferencesStore;
    if (preferences?.writeSessionVerificationMode) {
      preferences.writeSessionVerificationMode(sessionId, mode);
      return;
    }
    this.host.ports.settings.update(settings => {
      const modes = {...settings.sessionVerificationModes};
      delete modes[sessionId];
      if (mode !== undefined) modes[sessionId] = mode;
      if (Object.keys(modes).length)
        settings.sessionVerificationModes = Object.fromEntries(Object.entries(modes).slice(-200));
      else delete settings.sessionVerificationModes;
    });
  }

  carryVerificationMode(sessionId: string): void {
    if (this.host.currentSessionId()) return;
    const mode = this.verificationOverrides.get(undefined);
    if (mode !== undefined) {
      if (this.persistPendingVerificationMode) this.rememberVerificationMode(sessionId, mode);
      this.verificationOverrides.set(sessionId, mode);
      this.verificationOverrides.delete(undefined);
      this.persistPendingVerificationMode = false;
    }
    const options = this.verificationOptions.get(undefined);
    if (options) {
      this.verificationOptions.set(sessionId, options);
      this.verificationOptions.delete(undefined);
    }
  }

  recordVerification(sessionId: string, verdict: VerificationVerdict): void {
    const prior = this.verificationRecord?.sessionId === sessionId ? this.verificationRecord : undefined;
    const sameTurn = prior?.verdict?.turnId === verdict.turnId;
    const rounds = sameTurn ? [...(prior?.rounds ?? [])] : [];
    if (!verdict.qaActivity && (verdict.stopReason !== 'in_progress' || sameTurn || verdict.correctionRounds)) {
      const round = verdict.correctionRounds ?? 0;
      const previousStatuses = new Map((sameTurn ? prior?.verdict?.criteria : [])?.map(c => [c.id, c.status]));
      const previousRound = rounds.at(-1);
      const changed = new Set(previousRound?.round === round ? previousRound.changedCriteria : []);
      if (previousStatuses.size)
        for (const c of verdict.criteria) if (previousStatuses.get(c.id) !== c.status) changed.add(c.id);
      const delta = {
        round,
        passed: verdict.passed,
        required: verdict.required,
        status: verdict.status,
        ...(changed.size ? {changedCriteria: [...changed]} : {}),
      };
      if (previousRound?.round === round) rounds.pop();
      rounds.push(delta);
    }
    this.verificationRecord = {sessionId, verdict: structuredClone(verdict), rounds: rounds.slice(-8)};
  }

  restoreVerification(sessionId: string, recovery?: RecoveredConversation, resumed = false): void {
    this.abortVerificationFreshness();
    this.verificationRecheck?.abort();
    const verdict = recoveredVerification(recovery);
    this.verificationRecord = {sessionId, verdict: null};
    if (!verdict) return;
    const turn = recovery?.turns.find(item => item.id === verdict.turnId);
    for (const {data} of turn?.events ?? [])
      if (data.type === 'verification.updated' || data.type === 'verification.started')
        this.recordVerification(sessionId, data.verdict);
    this.recordVerification(sessionId, verdict);
    if (resumed) {
      this.verificationRecord.resumedMode = verdict.mode;
      this.startVerificationFreshness();
    }
  }

  abortVerificationFreshness(): void {
    this.resumeEpoch++;
    this.verificationFreshnessTask?.controller.abort();
    this.verificationFreshnessTask = undefined;
  }

  private startVerificationFreshness(): void {
    const record = this.verificationRecord;
    const verdict = record?.verdict;
    if (!record || !verdict || record.sessionId !== this.host.currentSessionId()) return;
    const hasRuntimeEvidence = verdict.evidence.some(
      item => !item.stale && item.probe && item.probe.kind !== 'command',
    );
    if (!verdict.workspaceDigest && !hasRuntimeEvidence) {
      record.freshness = 'unavailable';
      return;
    }
    record.freshness = 'pending';
    const controller = new AbortController();
    const epoch = this.resumeEpoch;
    const promise = Promise.resolve().then(async () => {
      let freshness: VerificationFreshness = hasRuntimeEvidence ? 'changed' : 'unavailable';
      try {
        if (!controller.signal.aborted && this.host.ports.checkVerificationFreshness)
          freshness = await this.host.ports.checkVerificationFreshness(
            {
              workspaceDigest: verdict.workspaceDigest ?? '',
              coverage: verdict.workspaceCoverage,
              pinnedOracles: [
                ...new Set(verdict.criteria.flatMap(c => c.oracles.filter(o => o.digest).map(o => o.path))),
              ],
              hasRuntimeEvidence,
            },
            controller.signal,
          );
      } catch {
        freshness = 'unavailable';
      }
      if (
        epoch !== this.resumeEpoch ||
        this.verificationRecord !== record ||
        this.host.currentSessionId() !== record.sessionId
      )
        return;
      record.freshness = freshness === 'pending' ? 'unavailable' : freshness;
      this.verificationFreshnessTask = undefined;
      this.host.notifyStateChange();
    });
    this.verificationFreshnessTask = {controller, promise};
  }

  async checkVerificationFreshness(): Promise<VerificationSnapshot> {
    if (!this.host.isSending() && !this.verificationRecheck && !this.verificationFreshnessTask)
      this.startVerificationFreshness();
    await this.verificationFreshnessTask?.promise;
    return this.verification();
  }

  async recheckVerification(criterionId?: string, signal?: AbortSignal): Promise<VerificationSnapshot> {
    if (criterionId !== undefined && (typeof criterionId !== 'string' || !criterionId))
      throw new CosmewError('INVALID_INPUT');
    if (this.host.isSending() || this.verificationRecheck) throw new CosmewError('POLICY');
    if (signal?.aborted) throw new CosmewError('CANCELLED');
    const record = this.verificationRecord;
    const port = this.host.ports.recheckVerification;
    if (!record?.verdict || record.sessionId !== this.host.currentSessionId() || !port)
      return {
        ...this.verification(),
        recheck: {ran: 0, skippedReason: 'No mechanical check is available. Use /verify rerun.'},
      };
    await this.verificationFreshnessTask?.promise;
    if (record !== this.verificationRecord || this.host.currentSessionId() !== record.sessionId)
      throw new CosmewError('CANCELLED');
    if (this.host.isSending() || this.verificationRecheck) throw new CosmewError('POLICY');
    const controller = new AbortController();
    const operationSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    this.verificationRecheck = controller;
    try {
      const {verdict, ran, skippedReason, freshness} = await port(
        {
          sessionId: record.sessionId,
          verdict: structuredClone(record.verdict),
          criterionId,
        },
        operationSignal,
      );
      if (
        operationSignal.aborted ||
        record !== this.verificationRecord ||
        this.host.currentSessionId() !== record.sessionId
      )
        throw new CosmewError('CANCELLED');
      if (
        ran > 0 ||
        (freshness !== undefined && freshness !== record.freshness) ||
        verdict.status !== record.verdict.status ||
        verdict.criteria.some((criterion, index) => {
          const prior = record.verdict?.criteria[index];
          return (
            criterion.status !== prior?.status ||
            criterion.reason !== prior.reason ||
            criterion.oracles.some((oracle, index) => oracle.status !== prior.oracles[index]?.status)
          );
        })
      ) {
        this.recordVerification(record.sessionId, verdict);
        this.verificationRecord!.freshness = freshness ?? (ran > 0 ? 'current' : record.freshness);
        this.verificationRecord!.resumedMode = record.resumedMode;
        this.host.notifyStateChange();
      }
      return {...this.verification(), recheck: {ran, ...(skippedReason ? {skippedReason} : {})}};
    } finally {
      if (this.verificationRecheck === controller) this.verificationRecheck = undefined;
    }
  }
}
