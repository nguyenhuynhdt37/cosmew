import {createHash} from 'node:crypto';
import {
  COMMAND_RULE_TOOLS,
  CosmewError,
  DEFAULT_PERMISSION_MODE,
  DOMAIN_PATTERN,
  PERMISSION_MODES,
  PERMISSION_MODE_CYCLE,
  PERMISSION_SETTINGS_SCOPES,
  domainAllowed,
  isSafeAlwaysRule,
  permissionModeDecision,
  permissionPromptRequestSchema,
  permissionPromptResolutionSchema,
  permissionRuleDecision,
  permissionRuleSchema,
  type PermissionKind,
  type PermissionMode,
  type PermissionPromptRequest,
  type PermissionPromptResolution,
  type PermissionResolutionScope,
  type PermissionRuleEffect,
  type PermissionRuleSet,
  type PermissionRuleTool,
  type PermissionSettingsPort,
  type PermissionSettingsScope,
  type PermissionSettingsSnapshot,
  type SandboxDependenciesReport,
  type SandboxSettingsPatch,
  type SubagentPromptAttribution,
  type ToolResult,
  type InteractionEvent,
} from '@cosmew/contracts';
import type {CosmewBackendPorts, ReactiveAgentEventKind} from './types';

export interface EnqueuePermissionInput {
  capability: PermissionPromptRequest['capability'];
  action: string;
  target: string;
  riskLevel?: PermissionPromptRequest['riskLevel'];
  reason: string;
  commandSandbox?: PermissionPromptRequest['commandSandbox'];
  review?: PermissionPromptRequest['review'];
  diffPreview?: string;
  ttlMs?: number;
  scopeKey?: string;
  /** Approvals this prompt offers; default once + session. */
  decisions?: PermissionPromptRequest['decisions'];
  /** The project Allow rule `always` saves; without it `always` is not offered. */
  alwaysRule?: string;
  /** Subagent attribution when the request comes from a nested subagent (Wave 2 S5a). */
  subagent?: SubagentPromptAttribution;
}

export interface RequestPermissionInput {
  capability: PermissionPromptRequest['capability'];
  action: string;
  target: string;
  reason: string;
  riskLevel?: PermissionPromptRequest['riskLevel'];
  commandSandbox?: PermissionPromptRequest['commandSandbox'];
  review?: PermissionPromptRequest['review'];
  scopeKey?: string;
  diffPreview?: string;
  kind?: PermissionKind;
  /** Ask even in acceptEdits. For commands, combine with ignoreAllowRules to also ask in bypass. */
  requiresApproval?: boolean;
  /** Approvals offered (ADR 0055); default once + session. */
  decisions?: PermissionPromptRequest['decisions'];
  /** The rule (or `domain:host`) an `always` answer saves. */
  alwaysRule?: string;
  /** Rule namespace judging this request. Defaults to the tool of the capability. */
  ruleTool?: PermissionRuleTool;
  /** Exact structured command/path for rules; null skips rules (display-only request). Defaults to `target`. */
  ruleTarget?: string | null;
  /** Bash: parsed sub-commands for rules, or null for an unparsed script (ADR 0040). */
  ruleSegments?: string[] | null;
  /** Allow rules never answer this request (an escape from the sandbox); deny and ask rules still do. */
  ignoreAllowRules?: boolean;
  /** Subagent attribution when the request comes from a nested subagent (Wave 2 S5a). */
  subagent?: SubagentPromptAttribution;
}

export interface PermissionGateHost {
  readonly ports: CosmewBackendPorts;
  currentSessionId(): string | undefined;
  currentAccountId(): string | null;
  cancelPlanApproval(): void;
  abortSubagentMessages(): void;
  notifyStateChange(): void;
  emitReactiveEvent(kind: ReactiveAgentEventKind, detail?: string): void;
  emitInteraction(event: InteractionEvent, sessionId?: string): void;
}

/**
 * Owns session permission mode, rule persistence, OS sandbox settings,
 * repository settings SHA-256 trust prompts, tool grants, and the network domain gate.
 */
export class PermissionGateController {
  /** Session permission mode (ADR 0027/0061); never persisted, every session starts in the configured mode. */
  private permissionModeValue: PermissionMode;
  private readonly settingsPort: PermissionSettingsPort;
  /** Repository settings contents already offered to the user (hash), so a prompt is not repeated. */
  private readonly trustOffered = new Set<string>();
  /** Domains the user allowed for this session or once, with the time of a once-answer (ADR 0061). */
  private readonly networkOnce = new Map<string, {allowed: boolean; at: number}>();
  private readonly networkAsks = new Map<string, Promise<boolean>>();
  private readonly trustPrompts = new Map<string, {path: string; hash: string; key: string}>();
  private trustPromptsEnabled = true;
  private promptsAvailable = true;
  private sandboxBlockedOperations = 0;
  private readonly sandboxDeniedCalls = new Set<string>();
  private readonly permissions = new Map<string, {request: PermissionPromptRequest; sessionId: string | undefined}>();
  private readonly sessionGrants = new Map<string, string>();
  private readonly permissionWaiters = new Map<string, (resolution: PermissionPromptResolution) => void>();
  /** Workspace tools are offered only after the UI obtained folder consent (ADR 0014/0017). */
  private toolsAllowed = false;
  private workspacePrep: Promise<void> | null = null;
  private workspacePrepAbort: AbortController | null = null;
  /** Account the elevated state (mode, session grants) was granted under (ADR 0029). */
  private elevatedFor: string | null | undefined;
  private guarding = false;

  constructor(private readonly host: PermissionGateHost) {
    this.settingsPort = host.ports.permissionSettings ?? memoryPermissionSettings();
    this.permissionModeValue = this.initialPermissionMode();
  }

  /** The starting mode (ADR 0061): the launch flag, else `permissions.defaultMode`, else `default`. */
  initialPermissionMode(): PermissionMode {
    const mode = this.host.ports.permissionMode ?? this.settingsPort.snapshot().defaultMode;
    return mode && PERMISSION_MODES.includes(mode) ? mode : DEFAULT_PERMISSION_MODE;
  }

  permissionMode(): PermissionMode {
    return this.permissionModeValue;
  }

  /** Restore mode in place when history rollback preserves the prior mode. */
  restorePermissionMode(mode: PermissionMode): void {
    this.permissionModeValue = mode;
  }

  setPermissionMode(mode: PermissionMode): PermissionMode {
    if (!PERMISSION_MODES.includes(mode)) throw new CosmewError('INVALID_INPUT');
    // bypassPermissions can only be entered by starting in it.
    if (mode === 'bypassPermissions' && this.initialPermissionMode() !== 'bypassPermissions')
      throw new CosmewError('POLICY');
    if (mode !== this.permissionModeValue) {
      // Answers given under the old mode (prompts, session grants) never outlive a mode change.
      this.denyPendingPermissions();
      this.revokeToolGrants();
    }
    this.permissionModeValue = mode;
    this.host.notifyStateChange();
    return mode;
  }

  /**
   * Shift+Tab: default -> acceptEdits -> plan -> default (bypassPermissions joins the cycle only
   * when the session started in it).
   */
  cyclePermissionMode(): PermissionMode {
    const order: PermissionMode[] =
      this.initialPermissionMode() === 'bypassPermissions'
        ? [...PERMISSION_MODE_CYCLE, 'bypassPermissions']
        : [...PERMISSION_MODE_CYCLE];
    const index = order.indexOf(this.permissionModeValue);
    return this.setPermissionMode(order[(index + 1) % order.length]!);
  }

  /** The merged, trust-filtered settings every decision reads (ADR 0061). */
  permissionSettings(): PermissionSettingsSnapshot {
    return this.settingsPort.snapshot();
  }

  sandboxSummary() {
    const {sandbox, additionalDirectories} = this.settingsPort.snapshot();
    return {
      enabled: sandbox.enabled,
      autoAllowBashIfSandboxed: sandbox.autoAllowBashIfSandboxed,
      allowUnsandboxedCommands: sandbox.allowUnsandboxedCommands,
      allowedDomains: sandbox.allowedDomains.length,
      excludedCommands: sandbox.excludedCommands.length,
      additionalDirectories: additionalDirectories.length,
    };
  }

  /** Change user sandbox policy for subsequent commands; invalidate pending approvals and grants. */
  updateSandbox(patch: SandboxSettingsPatch): PermissionSettingsSnapshot {
    if (!this.settingsPort.updateSandbox) throw new CosmewError('UNSUPPORTED');
    this.settingsPort.updateSandbox(patch);
    this.denyPendingPermissions();
    this.revokeToolGrants();
    this.host.notifyStateChange();
    return this.permissionSettings();
  }

  /** Add an additional working directory via explicit user `/add-dir` action. */
  addAdditionalDirectory(directory: string, options: {persist?: boolean} = {}): string {
    if (!this.settingsPort.addAdditionalDirectory) throw new CosmewError('UNSUPPORTED');
    const added = this.settingsPort.addAdditionalDirectory(directory, options);
    this.host.notifyStateChange();
    return this.host.ports.sanitizeText(added);
  }

  async sandboxDependencies(): Promise<SandboxDependenciesReport> {
    if (!this.host.ports.sandboxDependencies) throw new CosmewError('UNSUPPORTED');
    return structuredClone(await this.host.ports.sandboxDependencies());
  }

  resetSandboxStats(): void {
    this.sandboxBlockedOperations = 0;
    this.sandboxDeniedCalls.clear();
  }

  getSandboxBlockedOperations(): number {
    return this.sandboxBlockedOperations;
  }

  recordSandboxDenied(result: ToolResult): void {
    if (
      !this.settingsPort.snapshot().sandbox.enabled ||
      result.code !== 'SANDBOX_DENIED' ||
      !['exec_command', 'write_stdin'].includes(result.name) ||
      this.sandboxDeniedCalls.has(result.callId)
    )
      return;
    this.sandboxDeniedCalls.add(result.callId);
    this.sandboxBlockedOperations++;
  }

  /** Effective rules of the working directory: user + project + local settings (deny > ask > allow). */
  permissionRules(): PermissionRuleSet {
    const {rules} = this.settingsPort.snapshot();
    return {allow: [...rules.allow], ask: [...rules.ask], deny: [...rules.deny]};
  }

  /** Save a rule in one settings file (default: the local, uncommitted one). */
  addPermissionRule(
    effect: PermissionRuleEffect,
    rule: string,
    scope: PermissionSettingsScope = 'local',
  ): PermissionRuleSet {
    const parsed = permissionRuleSchema.safeParse(rule.trim());
    if (!parsed.success || !PERMISSION_SETTINGS_SCOPES.includes(scope)) throw new CosmewError('INVALID_INPUT');
    this.settingsPort.addRule(scope, effect, parsed.data);
    // Tightening policy invalidates old prompts and session grants. Adding Allow is a relaxation
    // (including the `always` prompt answer), so active prompts and session grants stay intact.
    if (effect !== 'allow') {
      this.denyPendingPermissions();
      this.revokeToolGrants();
    }
    this.host.notifyStateChange();
    return this.permissionRules();
  }

  removePermissionRule(
    effect: PermissionRuleEffect,
    rule: string,
    scope: PermissionSettingsScope = 'local',
  ): PermissionRuleSet {
    this.settingsPort.removeRule(scope, effect, rule);
    if (effect === 'allow') this.denyPendingPermissions();
    this.revokeToolGrants();
    this.host.notifyStateChange();
    return this.permissionRules();
  }

  /** Rule paths are workspace-relative; runtimes may report absolute ones. */
  private workspaceRelative(target: string): string {
    const root = this.host.ports.workspace.replace(/\/+$/, '');
    return target
      .split(', ')
      .map(path => (path.startsWith(root + '/') ? path.slice(root.length + 1) : path))
      .join(', ');
  }

  clearAuthorization(): void {
    this.permissionModeValue = this.initialPermissionMode();
    this.sessionGrants.clear();
    this.networkOnce.clear();
    this.host.ports.toolGrants?.clear();
    this.denyPendingPermissions();
  }

  private denyRequest(request: PermissionPromptRequest): void {
    if (request.status !== 'pending') return;
    request.status = 'denied';
    // Wake any tool call waiting on this prompt; a cleared or deleted session never grants.
    const waiter = this.permissionWaiters.get(request.approvalId);
    this.permissionWaiters.delete(request.approvalId);
    waiter?.({
      approvalId: request.approvalId,
      scopeHash: request.scopeHash,
      decision: 'deny',
      resolvedAt: new Date().toISOString(),
    });
  }

  /** A policy change makes every unresolved authorization prompt stale, never an approval. */
  denyPendingPermissions(capability?: string): void {
    if (capability === undefined) this.host.cancelPlanApproval();
    for (const {request} of this.permissions.values()) {
      if (capability !== undefined && request.capability !== capability) continue;
      // A trust prompt is about a file's content, not about the policy that just changed.
      if (request.capability === 'settings.trust') continue;
      this.denyRequest(request);
    }
    this.prunePermissions();
  }

  deleteSessionPermissions(sessionId: string): void {
    for (const [approvalId, entry] of [...this.permissions.entries()]) {
      if (entry.sessionId !== sessionId || entry.request.capability === 'settings.trust') continue;
      this.denyRequest(entry.request);
      this.permissions.delete(approvalId);
    }
  }

  private expireRequest(request: PermissionPromptRequest): void {
    if (request.status === 'pending') request.status = 'expired';
    const trust = this.trustPrompts.get(request.approvalId);
    if (trust) {
      this.trustPrompts.delete(request.approvalId);
      if (request.capability === 'settings.trust') this.trustOffered.delete(trust.key);
    }
    const waiter = this.permissionWaiters.get(request.approvalId);
    if (waiter) {
      this.permissionWaiters.delete(request.approvalId);
      waiter({
        approvalId: request.approvalId,
        scopeHash: request.scopeHash,
        decision: 'deny',
        resolvedAt: new Date().toISOString(),
      });
    }
  }

  private expireStaleRequests(excludeApprovalId?: string): boolean {
    const now = Date.now();
    let changed = false;
    for (const {request} of this.permissions.values()) {
      if (request.approvalId === excludeApprovalId) continue;
      if (request.status === 'pending' && Date.parse(request.expiresAt) <= now) {
        this.expireRequest(request);
        changed = true;
      }
    }
    return changed;
  }

  private evictTerminalPermissions(): void {
    for (const [approvalId, entry] of this.permissions) {
      if (this.permissions.size <= MAX_PERMISSION_ENTRIES) break;
      if (entry.request.status === 'pending') continue;
      this.permissions.delete(approvalId);
      this.trustPrompts.delete(approvalId);
    }
  }

  private prunePermissions(excludeApprovalId?: string): void {
    if (this.permissions.size <= MAX_PERMISSION_ENTRIES) return;
    this.evictTerminalPermissions();
    if (this.permissions.size > MAX_PERMISSION_ENTRIES && this.expireStaleRequests(excludeApprovalId)) {
      this.evictTerminalPermissions();
    }
  }

  /** Allow or withhold workspace tools for this client (the TUI enables them after folder consent). */
  setToolsEnabled(enabled: boolean): void {
    if (!enabled) {
      this.host.cancelPlanApproval();
      this.workspacePrepAbort?.abort();
      this.workspacePrepAbort = null;
      this.workspacePrep = null;
    }
    this.toolsAllowed = enabled;
    if (enabled && this.host.ports.prepareWorkspace && !this.workspacePrep) {
      const controller = new AbortController();
      this.workspacePrepAbort = controller;
      const prep = Promise.resolve()
        .then(() =>
          this.host.ports.prepareWorkspace!(controller.signal, () => {
            if (!controller.signal.aborted && this.toolsAllowed) this.host.notifyStateChange();
          }),
        )
        .catch(() => undefined);
      this.workspacePrep = prep;
    }
    this.host.notifyStateChange();
    if (enabled) this.reviewSettingsTrust();
  }

  toolsEnabled(): boolean {
    return this.toolsAllowed;
  }

  async awaitWorkspacePrep(signal: AbortSignal): Promise<void> {
    if (!this.toolsAllowed || !this.workspacePrep) return;
    const prep = this.workspacePrep;
    if (signal.aborted) throw new CosmewError('CANCELLED');
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => reject(new CosmewError('CANCELLED'));
      signal.addEventListener('abort', onAbort, {once: true});
      prep.then(
        () => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        },
        error => {
          signal.removeEventListener('abort', onAbort);
          reject(error);
        },
      );
    });
  }

  /** Whether this canonical workspace has already received persistent interactive folder consent. */
  workspaceTrusted(): boolean {
    return this.host.ports.settings.read().trustedWorkspaces?.includes(this.host.ports.workspace) ?? false;
  }

  /** Persist explicit folder consent and enable workspace tools for this launch. */
  trustWorkspace(): void {
    const workspace = this.host.ports.workspace;
    this.host.ports.settings.update(settings => {
      const trusted = new Set(settings.trustedWorkspaces ?? []);
      trusted.add(workspace);
      settings.trustedWorkspaces = [...trusted].sort();
    });
    this.setToolsEnabled(true);
  }

  /** Files the user allowed tools to read for the rest of this session. */
  listToolGrants(): string[] {
    return this.host.ports.toolGrants?.list() ?? [];
  }

  /** Revoke every session tool grant; the next read asks again. */
  revokeToolGrants(): void {
    this.host.abortSubagentMessages();
    // Both stores: the dispatcher's grants and the prompt cache that answers 'session' without
    // asking. Clearing only the first let a revoked file or command be re-granted silently.
    this.host.ports.toolGrants?.clear();
    this.sessionGrants.clear();
    this.networkOnce.clear();
    this.host.notifyStateChange();
  }

  invalidateMcpPermissions(): void {
    // Advance the dispatcher's MCP epoch before waking stale prompt waiters.
    this.host.ports.toolGrants?.clear('mcp.call');
    for (const [scopeHash, capability] of this.sessionGrants)
      if (capability === 'mcp.call') this.sessionGrants.delete(scopeHash);
    this.denyPendingPermissions('mcp.call');
    this.host.notifyStateChange();
  }

  /** Switching account or provider drops elevated state: it never carries over to another backend. */
  guardElevation(): void {
    if (this.guarding) return;
    const account = this.host.currentAccountId();
    const elevated =
      this.permissionModeValue !== this.initialPermissionMode() ||
      this.listToolGrants().length > 0 ||
      this.sessionGrants.size > 0;
    if (!elevated) {
      this.elevatedFor = undefined;
      return;
    }
    if (this.elevatedFor === undefined) {
      this.elevatedFor = account;
      return;
    }
    if (this.elevatedFor === account) return;
    this.guarding = true;
    try {
      this.permissionModeValue = this.initialPermissionMode();
      this.host.ports.toolGrants?.clear();
      this.sessionGrants.clear();
      this.elevatedFor = undefined;
      this.host.emitReactiveEvent(
        'done',
        'Provider changed: permission mode reset to default, session grants revoked.',
      );
    } finally {
      this.guarding = false;
    }
  }

  listPermissions(): PermissionPromptRequest[] {
    if (this.expireStaleRequests()) this.prunePermissions();
    const currentSessionId = this.host.currentSessionId();
    return [...this.permissions.values()]
      .filter(
        entry =>
          entry.request.capability === 'settings.trust' ||
          entry.sessionId === undefined ||
          entry.sessionId === currentSessionId,
      )
      .map(entry => entry.request)
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  }

  listPendingPermissions(): PermissionPromptRequest[] {
    return this.listPermissions().filter(p => p.status === 'pending');
  }

  enqueuePermissionRequest(input: EnqueuePermissionInput): PermissionPromptRequest {
    const now = new Date();
    const domainRule =
      input.capability === 'network.connect' &&
      input.alwaysRule?.startsWith('domain:') &&
      DOMAIN_PATTERN.test(input.alwaysRule.slice(7));
    const rule = input.alwaysRule && (domainRule || isSafeAlwaysRule(input.alwaysRule)) ? input.alwaysRule : undefined;
    // A settings trust prompt saves a content hash, not a rule, so it offers `always` without one.
    const bypassesSandbox = input.commandSandbox === 'escape' || input.commandSandbox === 'excluded';
    const offered = (input.decisions ?? ['once', 'session']).filter(
      decision => decision !== 'always' || (!bypassesSandbox && (rule || input.capability === 'settings.trust')),
    );
    const expires = new Date(now.getTime() + (input.ttlMs ?? 300_000));
    const scopeHash = createHash('sha256')
      .update(
        JSON.stringify([
          input.capability,
          input.action,
          input.target,
          ...(input.scopeKey ? [input.scopeKey] : []),
          // Subagents inherit only `fs.read` session grants from the parent (Wave 2 S5a).
          ...(input.subagent && input.capability !== 'fs.read' ? [`subagent:${input.subagent.agentId}`] : []),
        ]),
      )
      .digest('hex');
    const sanitizedTarget = this.host.ports.sanitizeText(input.target);
    const target = sanitizedTarget.length > 1024 ? `${sanitizedTarget.slice(0, 1023)}…` : sanitizedTarget;
    const sanitizedReviewTarget =
      input.review?.target === undefined ? undefined : this.host.ports.sanitizeText(input.review.target);
    const req = permissionPromptRequestSchema.parse({
      approvalId: crypto.randomUUID(),
      capability: input.capability,
      action: this.host.ports.sanitizeText(input.action),
      target: target || (input.target.length > 1024 ? '…' : ''),
      riskLevel: input.riskLevel ?? 'medium',
      reason: this.host.ports.sanitizeText(input.reason),
      ...(input.commandSandbox ? {commandSandbox: input.commandSandbox} : {}),
      ...(input.review
        ? {
            review: {
              ...(sanitizedReviewTarget === undefined
                ? {}
                : {
                    target:
                      sanitizedReviewTarget.length > 8192
                        ? `${sanitizedReviewTarget.slice(0, 8191)}…`
                        : sanitizedReviewTarget,
                  }),
              ...(input.review.cwd === undefined
                ? {}
                : {cwd: this.host.ports.sanitizeText(input.review.cwd).slice(0, 4096)}),
              ...(input.review.justification === undefined
                ? {}
                : {
                    justification: this.host.ports.sanitizeText(input.review.justification).slice(0, 2048),
                  }),
              ...(input.review.arguments === undefined
                ? {}
                : {
                    arguments: this.host.ports.sanitizeText(input.review.arguments).slice(0, 4096),
                  }),
              outsideWorkspace: input.review.outsideWorkspace,
            },
          }
        : {}),
      scopeHash: scopeHash.length >= 8 ? scopeHash : scopeHash.padEnd(8, '_'),
      createdAt: now.toISOString(),
      expiresAt: expires.toISOString(),
      diffPreview: input.diffPreview ? this.host.ports.sanitizeText(input.diffPreview) : undefined,
      decisions: offered.length ? offered : ['once'],
      ...(rule && offered.includes('always') ? {alwaysRule: this.host.ports.sanitizeText(rule)} : {}),
      ...(input.subagent
        ? {
            subagent: {
              agentId: input.subagent.agentId,
              agentType: this.host.ports.sanitizeText(input.subagent.agentType),
              description: this.host.ports.sanitizeText(input.subagent.description),
            },
          }
        : {}),
      status: this.sessionGrants.has(scopeHash) && offered.includes('session') ? 'approved_session' : 'pending',
    });
    const currentSessionId = this.host.currentSessionId();
    const entrySessionId = input.capability === 'settings.trust' ? undefined : currentSessionId;
    this.permissions.set(req.approvalId, {request: req, sessionId: entrySessionId});
    this.prunePermissions(req.approvalId);
    const sessionId = currentSessionId ?? '';
    if (req.status === 'pending') {
      // Defer notification until requestPermission has installed its waiter. A subscriber may
      // synchronously resolve the request (headless consumers have no polling timer).
      queueMicrotask(() => {
        if (req.status !== 'pending') return;
        this.host.emitReactiveEvent('permission', `${req.action} → ${req.target}`);
        if (req.status === 'pending')
          this.host.emitInteraction({type: 'permission.requested', request: req}, sessionId);
      });
    }
    return req;
  }

  resolvePermission(
    approvalId: string,
    scopeHash: string,
    decision: PermissionResolutionScope,
  ): PermissionPromptResolution {
    const req = this.permissions.get(approvalId)?.request;
    if (!req) throw new CosmewError('NOT_FOUND');
    if (req.scopeHash !== scopeHash) throw new CosmewError('POLICY');
    if (req.status !== 'pending') throw new CosmewError('POLICY');
    if (Date.parse(req.expiresAt) <= Date.now()) {
      this.expireRequest(req);
      this.prunePermissions();
      this.host.notifyStateChange();
      throw new CosmewError('POLICY');
    }
    // Only what the prompt offered can be answered.
    if (decision !== 'deny' && !req.decisions.includes(decision)) throw new CosmewError('POLICY');
    const trust = this.trustPrompts.get(approvalId);
    if (decision === 'always' && !trust) {
      // Persist the Allow rule (or allowed domain) first: if it cannot be saved nothing is approved.
      if (!req.alwaysRule) throw new CosmewError('POLICY');
      if (req.capability === 'network.connect' && req.alwaysRule.startsWith('domain:')) {
        const domain = req.alwaysRule.slice(7);
        if (!DOMAIN_PATTERN.test(domain)) throw new CosmewError('POLICY');
        this.settingsPort.addAllowedDomain('local', domain);
      } else {
        if (!isSafeAlwaysRule(req.alwaysRule)) throw new CosmewError('POLICY');
        this.addPermissionRule('allow', req.alwaysRule);
      }
    }
    req.status =
      decision === 'once'
        ? 'approved_once'
        : decision === 'session'
          ? 'approved_session'
          : decision === 'always'
            ? 'approved_always'
            : 'denied';
    if (decision === 'session' && !trust) {
      this.sessionGrants.set(req.scopeHash, req.capability);
    }
    if (trust) {
      this.trustPrompts.delete(approvalId);
      if (decision === 'always' || decision === 'session')
        this.settingsPort.trust(trust.path, trust.hash, decision === 'always');
      this.host.notifyStateChange();
    }
    const resolution = permissionPromptResolutionSchema.parse({
      approvalId,
      scopeHash,
      decision,
      resolvedAt: new Date().toISOString(),
    });
    const waiter = this.permissionWaiters.get(approvalId);
    if (waiter) {
      this.permissionWaiters.delete(approvalId);
      waiter(resolution);
    }
    this.prunePermissions();
    this.host.emitReactiveEvent(decision === 'deny' ? 'error' : 'done', `Permission ${req.status}`);
    return resolution;
  }

  /**
   * Decide one request (ADR 0061): deny rules, then `plan` (refuses writes and execution), then
   * ask/allow rules, then the permission mode; whatever remains `ask` goes to the user.
   */
  requestPermission(
    input: RequestPermissionInput,
    signal?: AbortSignal,
    onPromptUnavailable?: () => void,
  ): Promise<PermissionResolutionScope> {
    if (signal?.aborted) return Promise.resolve('deny');
    this.reviewSettingsTrust();
    // The mode answers only what policy left as `ask`; a fs.read that reaches here is a secret file.
    const {
      kind: explicitKind,
      ruleTarget,
      ruleSegments,
      ruleTool,
      ignoreAllowRules,
      requiresApproval,
      ...prompt
    } = input;
    const kind: PermissionKind =
      explicitKind ??
      (
        {'fs.read': 'secret', 'fs.write': 'edit', 'process.execute': 'command', 'network.connect': 'network'} as Record<
          string,
          PermissionKind
        >
      )[input.capability] ??
      'other';
    const tool: PermissionRuleTool =
      ruleTool ??
      (
        {
          'process.execute': 'Bash',
          'fs.write': 'Edit',
          'fs.read': 'Read',
          'network.connect': 'WebFetch',
          'network.search': 'WebSearch',
          'mcp.call': 'Mcp',
        } as Record<string, PermissionRuleTool>
      )[input.capability] ??
      'Tool';
    const commandRule = COMMAND_RULE_TOOLS.includes(tool);
    // Allow rules judge only structured targets (a real command or real paths), never display labels.
    const rules = this.permissionRules();
    const judged: PermissionRuleSet = ignoreAllowRules ? {allow: [], ask: rules.ask, deny: rules.deny} : rules;
    const target =
      ruleTarget === null || (tool === 'Tool' && ruleTarget === undefined) ? null : (ruleTarget ?? input.target);
    const relative = (value: string) => (tool === 'Read' || tool === 'Edit' ? this.workspaceRelative(value) : value);
    let ruled: PermissionRuleEffect | undefined;
    if (target !== null) {
      ruled = permissionRuleDecision(judged, {
        tool,
        target: relative(target),
        ...(commandRule && ruleSegments !== undefined ? {segments: ruleSegments} : {}),
      });
    } else {
      // Fail closed: deny/ask rules still apply to the best text we have, and an unverifiable request
      // never slips past a deny/ask rule of its tool through a permissive mode such as bypass.
      ruled =
        permissionRuleDecision({allow: [], ask: rules.ask, deny: rules.deny}, {tool, target: relative(input.target)}) ??
        ([...rules.deny, ...rules.ask].some(rule => rule === tool || rule.startsWith(tool + '(')) ? 'ask' : undefined);
    }
    // Rules saved before `WebSearch` existed name the tool as `Tool(web_search)`; they keep working.
    if (input.capability === 'network.search' && target !== null)
      ruled = strongest(ruled, permissionRuleDecision(judged, {tool: 'Tool', target: 'web_search'}));
    const mode = this.permissionModeValue;
    const explicitCommandApproval = input.capability === 'process.execute' && requiresApproval && ignoreAllowRules;
    let decision: 'allow' | 'ask' | 'deny';
    if (ruled === 'deny') decision = 'deny';
    // Plan mode refuses writes and execution whatever an allow rule says.
    else if (mode === 'plan' && PLAN_REFUSED_KINDS.has(kind)) decision = 'deny';
    else if (explicitCommandApproval) decision = 'ask';
    else {
      decision = ruled ?? (requiresApproval ? 'ask' : permissionModeDecision(mode, kind));
      if (decision === 'ask' && mode === 'bypassPermissions' && ruled !== 'ask') decision = 'allow';
    }
    if (decision !== 'ask') {
      this.host.emitReactiveEvent(
        decision === 'allow' ? 'done' : 'error',
        `Permission ${decision === 'allow' ? 'approved' : 'denied'} by ${ruled ? 'rule' : `${mode} mode`}: ${input.action}`,
      );
      return Promise.resolve(decision === 'allow' ? 'once' : 'deny');
    }
    if (!this.promptsAvailable) {
      onPromptUnavailable?.();
      return Promise.resolve('deny');
    }
    // For a command preview, sanitize the full text so a truncation cannot split a secret.
    if (commandRule && ruleTarget && ruleTarget.length > 1024 && prompt.target === `${ruleTarget.slice(0, 1023)}…`)
      prompt.target = ruleTarget;
    return this.askPermission(prompt, signal);
  }

  /** Show the prompt and wait for the answer; never auto-resolved by the mode. */
  private askPermission(input: EnqueuePermissionInput, signal?: AbortSignal): Promise<PermissionResolutionScope> {
    if (signal?.aborted) return Promise.resolve('deny');
    const request = this.enqueuePermissionRequest(input);
    if (request.status === 'approved_session') return Promise.resolve('session');
    return new Promise(resolve => {
      const settle = (decision: PermissionResolutionScope) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve(decision);
      };
      const expire = () => {
        const hadWaiter = this.permissionWaiters.has(request.approvalId);
        this.expireRequest(request);
        this.prunePermissions();
        this.host.notifyStateChange();
        if (!hadWaiter) settle('deny');
      };
      const onAbort = () => {
        if (request.status === 'pending') this.dismissPermissionDialog(request.approvalId);
        else expire();
      };
      const timer = setTimeout(expire, Math.max(0, Date.parse(request.expiresAt) - Date.now()));
      signal?.addEventListener('abort', onAbort, {once: true});
      this.permissionWaiters.set(request.approvalId, resolution => settle(resolution.decision));
    });
  }

  /**
   * The sandbox network gate (ADR 0061): may a command reach this host?
   */
  authorizeNetwork(host: string, port: number, signal?: AbortSignal): Promise<boolean> {
    const name = host.toLowerCase().replace(/\.$/, '');
    const snapshot = this.settingsPort.snapshot();
    const verdict = permissionRuleDecision(snapshot.rules, {tool: 'WebFetch', target: name});
    if (verdict === 'deny' || this.permissionModeValue === 'plan') return Promise.resolve(false);
    if (verdict !== 'ask' && (verdict === 'allow' || domainAllowed(name, snapshot.sandbox.allowedDomains)))
      return Promise.resolve(true);
    const cached = this.networkOnce.get(name);
    if (cached && Date.now() - cached.at < NETWORK_ANSWER_TTL_MS) return Promise.resolve(cached.allowed);
    const pending = this.networkAsks.get(name);
    if (pending) return pending;
    const ask = this.requestPermission(
      {
        capability: 'network.connect',
        kind: 'network',
        action: `Allow network access to ${name}`,
        target: `${name}:${port}`,
        reason:
          'A sandboxed command is connecting to this host through the Cosmew proxy. "Always" saves it to sandbox.network.allowedDomains of the local settings.',
        riskLevel: 'medium',
        scopeKey: `network:${name}`,
        decisions: ['once', 'session', 'always'],
        alwaysRule: `domain:${name}`,
        ruleTool: 'WebFetch',
        ruleTarget: name,
      },
      signal,
    )
      .then(answer => {
        const allowed = answer !== 'deny';
        if (answer === 'once' || answer === 'deny') this.networkOnce.set(name, {allowed, at: Date.now()});
        return allowed;
      })
      .finally(() => this.networkAsks.delete(name));
    this.networkAsks.set(name, ask);
    return ask;
  }

  /** Approve a pending repository settings file after the user reviewed it (`/permissions`). */
  approvePendingSettings(path: string, persist: boolean): void {
    const pending = this.settingsPort.snapshot().pendingTrust.find(entry => entry.path === path);
    if (!pending) throw new CosmewError('NOT_FOUND');
    this.settingsPort.trust(pending.path, pending.hash, persist);
    this.host.notifyStateChange();
  }

  setPromptsAvailable(available: boolean): void {
    this.promptsAvailable = available;
  }

  /** Headless runs never ask about repository settings; they stay untrusted (loosening ignored). */
  setSettingsTrustPrompts(enabled: boolean): void {
    this.trustPromptsEnabled = enabled;
  }

  /**
   * Offer every repository settings file that would loosen something, once per exact content (ADR 0061).
   */
  reviewSettingsTrust(): void {
    if (!this.toolsAllowed || !this.trustPromptsEnabled) return;
    if (this.expireStaleRequests()) this.prunePermissions();
    for (const pending of this.settingsPort.snapshot().pendingTrust) {
      const key = `${pending.path}\0${pending.hash}`;
      if (this.trustOffered.has(key)) continue;
      this.trustOffered.add(key);
      const grants = pending.grants.join('; ');
      const request = this.enqueuePermissionRequest({
        capability: 'settings.trust',
        action: `Trust repository ${pending.scope} settings`,
        target: pending.path,
        reason: `Repository settings are untrusted until you approve them. This file would: ${grants}`.slice(0, 400),
        review: {arguments: pending.grants.join('\n')},
        riskLevel: 'high',
        scopeKey: `settings:${pending.hash}`,
        decisions: ['session', 'always'],
      });
      this.trustPrompts.set(request.approvalId, {path: pending.path, hash: pending.hash, key});
    }
  }

  /**
   * Dismissing a permission dialog without explicit approval ALWAYS denies or leaves pending safely;
   * closing a dialog never grants permission.
   */
  dismissPermissionDialog(approvalId: string): PermissionPromptResolution {
    const req = this.permissions.get(approvalId)?.request;
    if (!req) throw new CosmewError('NOT_FOUND');
    if (req.status === 'pending') {
      return this.resolvePermission(approvalId, req.scopeHash, 'deny');
    }
    return {
      approvalId: req.approvalId,
      scopeHash: req.scopeHash,
      decision: 'deny',
      resolvedAt: new Date().toISOString(),
    };
  }
}

/** The stricter of two rule verdicts (deny > ask > allow). */
function strongest(
  a: PermissionRuleEffect | undefined,
  b: PermissionRuleEffect | undefined,
): PermissionRuleEffect | undefined {
  const rank = {deny: 3, ask: 2, allow: 1} as const;
  return (a ? rank[a] : 0) >= (b ? rank[b] : 0) ? a : b;
}

/** Kinds `plan` mode refuses outright (ADR 0061). */
const PLAN_REFUSED_KINDS: ReadonlySet<PermissionKind> = new Set([
  'edit',
  'sandboxed-command',
  'command',
  'escalation',
  'network',
]);
/** A once/deny answer about a host is remembered this long so a command's connections do not re-prompt. */
const NETWORK_ANSWER_TTL_MS = 30_000;
const MAX_PERMISSION_ENTRIES = 100;

/** In-memory settings for a client built without files (tests, embedding): no trust, no persistence. */
function memoryPermissionSettings(): PermissionSettingsPort {
  const scopes = PERMISSION_SETTINGS_SCOPES;
  const files = new Map<PermissionSettingsScope, {rules: PermissionRuleSet; domains: string[]}>(
    scopes.map(scope => [scope, {rules: {allow: [], ask: [], deny: []}, domains: []}]),
  );
  const sandbox = {
    enabled: false,
    autoAllowBashIfSandboxed: false,
    excludedCommands: [] as string[],
    allowUnsandboxedCommands: true,
  };
  const additionalDirectories: string[] = [];
  return {
    updateSandbox(patch) {
      for (const key of ['enabled', 'autoAllowBashIfSandboxed', 'allowUnsandboxedCommands'] as const)
        if (patch[key] !== undefined) sandbox[key] = patch[key];
      if (patch.excludeCommand && !sandbox.excludedCommands.includes(patch.excludeCommand))
        sandbox.excludedCommands.push(patch.excludeCommand);
    },
    addAdditionalDirectory(directory) {
      const trimmed = directory.trim();
      if (!trimmed || /[\u0000-\u001f]/.test(trimmed)) throw new CosmewError('INVALID_INPUT');
      if (trimmed.split(/[\\/]+/).includes('.git')) throw new CosmewError('POLICY');
      if (!additionalDirectories.includes(trimmed)) additionalDirectories.push(trimmed);
      return trimmed;
    },
    snapshot() {
      const union = (pick: (rules: PermissionRuleSet) => string[]) => [
        ...new Set(scopes.flatMap(scope => pick(files.get(scope)!.rules))),
      ];
      return {
        rules: {allow: union(r => r.allow), ask: union(r => r.ask), deny: union(r => r.deny)},
        additionalDirectories: [...additionalDirectories],
        sandbox: {
          ...sandbox,
          excludedCommands: [...sandbox.excludedCommands],
          allowedDomains: [...new Set(scopes.flatMap(scope => files.get(scope)!.domains))],
        },
        files: scopes.map(scope => ({
          scope,
          path: `(memory)/${scope}`,
          exists: true,
          trusted: true,
          rules: structuredClone(files.get(scope)!.rules),
          allowedDomains: [...files.get(scope)!.domains],
          diagnostics: [],
        })),
        pendingTrust: [],
        diagnostics: [],
      };
    },
    addRule(scope, effect, rule) {
      const set = files.get(scope)!.rules;
      for (const key of ['allow', 'ask', 'deny'] as const) set[key] = set[key].filter(entry => entry !== rule);
      if (set[effect].length >= 200) throw new CosmewError('POLICY');
      set[effect].push(rule);
    },
    removeRule(scope, effect, rule) {
      const set = files.get(scope)!.rules;
      set[effect] = set[effect].filter(entry => entry !== rule);
    },
    addAllowedDomain(scope, domain) {
      const domains = files.get(scope)!.domains;
      if (!domains.includes(domain)) domains.push(domain);
    },
    trust() {},
  };
}
