import {
  FutrynError,
  HOOK_EVENTS,
  PERMISSION_SETTINGS_SCOPES,
  describeHookFlags,
  parseHookHandlerDefinition,
  type ConfiguredHook,
  type ErrorCode,
  type HookEventName,
  type HookHandlerDefinition,
  type HookImportCandidate,
  type HookManagementAction,
  type HookManagementResult,
  type HookSettingsScope,
  type HookTemplate,
  type HookValidationIssue,
  type HooksManagerSnapshot,
  type ManagedHookStatus,
  type ManagedHookView,
  type PermissionMode,
  type PermissionSettingsPort,
  type PluginTrustState,
  type StoredSettingsHookEntry,
} from '@cosmew/contracts';
import {parseHooksSnippet} from '@cosmew/security';
import {buildSampleHookInput, searchHookTemplates, type HookExecutor} from '@cosmew/tools';
import {discoverHookImports, hookSignature, summarizeHookDefinition} from './hooks-import';

const MAX_IMPORT_ITEMS_PER_BATCH = 64;
const MAX_HOOK_MATCHER_CHARS = 128;
const MAX_DIAGNOSTICS = 32;

export interface PluginHooksEntry {
  pluginId: string;
  enabled: boolean;
  trustState: PluginTrustState;
  hooks: ConfiguredHook[];
}

export interface HooksManagerOptions {
  permissionSettings: PermissionSettingsPort;
  hookExecutor: HookExecutor;
  workspace: string;
  getPermissionMode?: () => PermissionMode;
  pluginHooks?: () => PluginHooksEntry[];
  redact?: (text: string) => string;
}

interface IndexedPluginHook {
  id: string;
  pluginId: string;
  enabled: boolean;
  trustState: PluginTrustState;
  configured: ConfiguredHook;
}

interface ResolvedHookRecord {
  configured: ConfiguredHook;
  scope: HookSettingsScope | 'plugin';
  trusted: boolean;
  trustReason?: string;
}

function createCosmewError(code: ErrorCode, message: string): FutrynError {
  const error = new FutrynError(code);
  error.message = message;
  return error;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function redactUnknownValue(value: unknown, redact: (text: string) => string, depth = 0): unknown {
  if (depth > 6) return value;
  if (typeof value === 'string') return redact(value);
  if (Array.isArray(value)) return value.map(item => redactUnknownValue(item, redact, depth + 1));
  if (isPlainRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      out[key] = redactUnknownValue(entry, redact, depth + 1);
    }
    return out;
  }
  return value;
}

function redactHookDefinition(
  definition: HookHandlerDefinition,
  redact: (text: string) => string,
): HookHandlerDefinition {
  const statusMessage = definition.statusMessage ? redact(definition.statusMessage) : undefined;
  if (definition.type === 'command') {
    return {
      ...definition,
      command: redact(definition.command),
      ...(definition.commandWindows ? {commandWindows: redact(definition.commandWindows)} : {}),
      ...(statusMessage ? {statusMessage} : {}),
    };
  }
  if (definition.type === 'http') {
    const headers = definition.headers
      ? Object.fromEntries(Object.entries(definition.headers).map(([key, value]) => [key, redact(value)]))
      : undefined;
    return {
      ...definition,
      url: redact(definition.url),
      ...(headers ? {headers} : {}),
      ...(statusMessage ? {statusMessage} : {}),
    };
  }
  if (definition.type === 'mcp_tool') {
    const input = definition.input
      ? (redactUnknownValue(definition.input, redact) as Record<string, unknown>)
      : undefined;
    return {
      ...definition,
      ...(input ? {input} : {}),
      ...(statusMessage ? {statusMessage} : {}),
    };
  }
  return {
    ...definition,
    prompt: redact(definition.prompt),
    ...(statusMessage ? {statusMessage} : {}),
  };
}

function configuredHookSignature(hook: ConfiguredHook): string {
  const kind = hook.handlerType ?? 'command';
  if (kind === 'http') {
    return hookSignature({
      event: hook.event,
      matcher: hook.matcher,
      definition: {type: 'http', url: hook.httpUrl ?? hook.command},
    });
  }
  if (kind === 'mcp_tool') {
    return hookSignature({
      event: hook.event,
      matcher: hook.matcher,
      definition: {type: 'mcp_tool', server: hook.mcpServer ?? '', tool: hook.mcpTool ?? ''},
    });
  }
  if (kind === 'prompt' || kind === 'agent') {
    return hookSignature({
      event: hook.event,
      matcher: hook.matcher,
      definition: {
        type: kind,
        prompt: hook.promptTemplate ?? hook.command,
        ...(hook.hookModel ? {model: hook.hookModel} : {}),
      },
    });
  }
  return hookSignature({
    event: hook.event,
    matcher: hook.matcher,
    definition: {
      type: 'command',
      command: hook.command,
      ...(hook.commandWindows ? {commandWindows: hook.commandWindows} : {}),
    },
  });
}

function validateMatcherInput(matcher: unknown): string | undefined {
  if (matcher === undefined) return undefined;
  if (typeof matcher !== 'string') {
    throw createCosmewError('INVALID_INPUT', 'Hook matcher must be a string.');
  }
  if (/[\u0000-\u001f\u007f]/.test(matcher)) {
    throw createCosmewError('INVALID_INPUT', 'Hook matcher must not contain control characters.');
  }
  const trimmed = matcher.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > MAX_HOOK_MATCHER_CHARS) {
    throw createCosmewError('INVALID_INPUT', `Hook matcher must be at most ${MAX_HOOK_MATCHER_CHARS} characters.`);
  }
  return trimmed;
}

function assertMutableHookId(id: string, operation: 'edit' | 'remove' | 'toggle'): void {
  if (typeof id !== 'string' || !id.trim()) {
    throw createCosmewError('INVALID_INPUT', 'Hook identifier is required.');
  }
  if (id.startsWith('plugin:')) {
    const verb = operation === 'edit' ? 'edited' : operation === 'remove' ? 'removed' : 'enabled or disabled';
    throw createCosmewError(
      'POLICY',
      `Plugin hooks are owned by their plugin package and cannot be ${verb} in Hooks Manager. Manage the plugin via /plugins instead.`,
    );
  }
}

/** Host-owned lifecycle hook manager backing Hooks Studio and CLI commands (ADR 0184). */
export class HooksManager {
  private readonly redact: (text: string) => string;

  constructor(private readonly options: HooksManagerOptions) {
    this.redact = options.redact ?? (text => text);
  }

  private listStoredHooks(): StoredSettingsHookEntry[] {
    return this.options.permissionSettings.listHooks?.() ?? [];
  }

  private listPluginHooks(): IndexedPluginHook[] {
    const groups = this.options.pluginHooks?.() ?? [];
    const out: IndexedPluginHook[] = [];
    for (const group of groups) {
      const perEventIndex = new Map<HookEventName, number>();
      for (const configured of group.hooks) {
        const index = perEventIndex.get(configured.event) ?? 0;
        perEventIndex.set(configured.event, index + 1);
        out.push({
          id: `plugin:${group.pluginId}:${configured.event}:${index}`,
          pluginId: group.pluginId,
          enabled: group.enabled,
          trustState: group.trustState,
          configured,
        });
      }
    }
    return out;
  }

  private collectExistingSignatures(): Set<string> {
    const signatures = new Set<string>();
    for (const entry of this.listStoredHooks()) {
      signatures.add(
        hookSignature({
          event: entry.event,
          matcher: entry.matcher,
          definition: entry.definition,
        }),
      );
    }
    for (const entry of this.listPluginHooks()) {
      signatures.add(configuredHookSignature(entry.configured));
    }
    return signatures;
  }

  private findHookRecordById(id: string): ResolvedHookRecord | undefined {
    const stored = this.listStoredHooks().find(entry => entry.id === id);
    if (stored) {
      const trusted = stored.scope === 'user' || stored.trusted;
      return {
        configured: stored.configured,
        scope: stored.scope,
        trusted,
        ...(!trusted
          ? {
              trustReason: `Cannot run live test on untrusted ${stored.scope} hook "${id}". Approve SHA-256 trust in /permissions before running a live test (dry-run is still allowed).`,
            }
          : {}),
      };
    }
    const plugin = this.listPluginHooks().find(entry => entry.id === id);
    if (plugin) {
      const trusted = plugin.trustState === 'trusted';
      return {
        configured: plugin.configured,
        scope: 'plugin',
        trusted,
        ...(!trusted
          ? {
              trustReason: `Cannot run live test on untrusted plugin hook "${id}" (plugin "${plugin.pluginId}" is ${plugin.trustState}). Approve SHA-256 trust in /plugins before running a live test (dry-run is still allowed).`,
            }
          : {}),
      };
    }
    return undefined;
  }

  snapshot(): HooksManagerSnapshot {
    const permissionMode = this.options.getPermissionMode?.() ?? 'default';
    const enabled = permissionMode !== 'plan';
    const disabledReason = enabled ? undefined : 'Hooks are disabled in plan mode.';
    const paths = this.options.permissionSettings.settingsPaths?.();
    const storedHooks = this.listStoredHooks();
    const pluginEntries = this.listPluginHooks();

    const hooks: ManagedHookView[] = [];
    const installedCounts: Partial<Record<HookEventName, number>> = {};
    let activeCount = 0;
    let disabledCount = 0;
    let untrustedRepoCount = 0;
    let untrustedPluginCount = 0;

    for (const entry of storedHooks) {
      const status: ManagedHookStatus = !entry.trusted
        ? 'untrusted'
        : entry.configured.enabled === false
          ? 'disabled'
          : 'active';
      const flags = describeHookFlags(entry.configured);
      if (entry.configured.enabled === false) flags.push('disabled');
      if (!entry.trusted) flags.push('untrusted');

      installedCounts[entry.event] = (installedCounts[entry.event] ?? 0) + 1;
      if (status === 'active') activeCount++;
      else if (status === 'disabled') disabledCount++;
      else untrustedRepoCount++;

      hooks.push({
        id: entry.id,
        scope: entry.scope,
        status,
        enabled: entry.configured.enabled !== false,
        editable: true,
        filePath: entry.filePath,
        locator: {
          scope: entry.scope,
          filePath: entry.filePath,
          event: entry.event,
          matcherIndex: entry.matcherIndex,
          handlerIndex: entry.handlerIndex,
        },
        event: entry.event,
        ...(entry.matcher ? {matcher: entry.matcher} : {}),
        handlerType: entry.configured.handlerType ?? entry.definition.type,
        command: this.redact(entry.configured.command),
        definition: redactHookDefinition(entry.definition, this.redact),
        ...(entry.configured.async ? {async: true} : {}),
        ...(entry.configured.statusMessage ? {statusMessage: this.redact(entry.configured.statusMessage)} : {}),
        ...(entry.configured.onFailure ? {onFailure: entry.configured.onFailure} : {}),
        timeoutMs: entry.configured.timeoutMs,
        flags,
        ...(!entry.trusted
          ? {diagnostic: 'Untrusted repository settings file; approve SHA-256 trust in /permissions before it runs.'}
          : {}),
      });
    }

    for (const entry of pluginEntries) {
      const hookDisabled = !entry.enabled || entry.configured.enabled === false;
      const status: ManagedHookStatus = hookDisabled
        ? 'plugin-disabled'
        : entry.trustState === 'trusted'
          ? 'plugin-active'
          : 'plugin-untrusted';
      const flags = describeHookFlags(entry.configured);
      if (hookDisabled) flags.push('disabled');
      if (!hookDisabled && entry.trustState !== 'trusted') flags.push('untrusted');

      installedCounts[entry.configured.event] = (installedCounts[entry.configured.event] ?? 0) + 1;
      if (status === 'plugin-active') activeCount++;
      else if (status === 'plugin-disabled') disabledCount++;
      else untrustedPluginCount++;

      hooks.push({
        id: entry.id,
        scope: 'plugin',
        status,
        enabled: !hookDisabled,
        editable: false,
        pluginId: entry.pluginId,
        event: entry.configured.event,
        ...(entry.configured.matcher ? {matcher: entry.configured.matcher} : {}),
        handlerType: entry.configured.handlerType ?? 'command',
        command: this.redact(entry.configured.command),
        ...(entry.configured.async ? {async: true} : {}),
        ...(entry.configured.statusMessage ? {statusMessage: this.redact(entry.configured.statusMessage)} : {}),
        ...(entry.configured.onFailure ? {onFailure: entry.configured.onFailure} : {}),
        timeoutMs: entry.configured.timeoutMs,
        flags,
        ...(status === 'plugin-untrusted'
          ? {diagnostic: `Plugin "${entry.pluginId}" requires SHA-256 trust approval in /plugins before its hooks run.`}
          : {}),
      });
    }

    const settingsDiagnostics = (this.options.permissionSettings.snapshot().diagnostics ?? [])
      .filter(line => /hook/i.test(line))
      .map(line => this.redact(line));
    const executorDiagnostics = (this.options.hookExecutor.snapshot().diagnostics ?? []).map(line => this.redact(line));
    const diagnostics = [...new Set([...settingsDiagnostics, ...executorDiagnostics])].slice(0, MAX_DIAGNOSTICS);

    return {
      supported: true,
      enabled,
      ...(disabledReason ? {disabledReason} : {}),
      userConfigPath: paths?.user ?? '',
      ...(paths?.local ? {localConfigPath: paths.local} : {}),
      ...(paths?.project ? {projectConfigPath: paths.project} : {}),
      hooks,
      installedCounts,
      activeCount,
      disabledCount,
      untrustedRepoCount,
      untrustedPluginCount,
      diagnostics,
    };
  }

  async manage(action: HookManagementAction, signal?: AbortSignal): Promise<HookManagementResult> {
    if (signal?.aborted) throw new FutrynError('CANCELLED');

    switch (action.type) {
      case 'snapshot': {
        return {ok: true, snapshot: this.snapshot()};
      }

      case 'templates': {
        const existingSignatures = this.collectExistingSignatures();
        const templates: HookTemplate[] = searchHookTemplates({
          query: action.query,
          category: action.category,
          event: action.event,
        }).map(template => ({
          ...template,
          installed: existingSignatures.has(
            hookSignature({
              event: template.event,
              matcher: template.matcher,
              definition: template.definition,
            }),
          ),
        }));
        return {ok: true, templates, snapshot: this.snapshot()};
      }

      case 'parse-snippet': {
        const parsed = parseHooksSnippet(action.text);
        const existingSignatures = this.collectExistingSignatures();
        const candidates: HookImportCandidate[] = parsed.entries.map((entry, index) => {
          const flags = describeHookFlags(entry.definition);
          if (entry.definition.enabled === false) flags.push('disabled');
          return {
            id: `snippet:${entry.event}:${index}`,
            event: entry.event,
            ...(entry.matcher ? {matcher: entry.matcher} : {}),
            definition: entry.definition,
            summary: summarizeHookDefinition(entry.definition),
            flags,
            alreadyConfigured: existingSignatures.has(
              hookSignature({
                event: entry.event,
                matcher: entry.matcher,
                definition: entry.definition,
              }),
            ),
            origin: 'JSON snippet',
          };
        });
        return {
          ok: parsed.problems.length === 0 || candidates.length > 0,
          candidates,
          problems: parsed.problems,
          snapshot: this.snapshot(),
        };
      }

      case 'add': {
        if (!this.options.permissionSettings.addHook) {
          throw createCosmewError('UNSUPPORTED', 'Hook persistence is not supported by this settings store.');
        }
        const entry = this.options.permissionSettings.addHook(
          action.scope,
          action.event,
          action.definition,
          action.matcher,
        );
        const snapshot = this.snapshot();
        const hook = snapshot.hooks.find(item => item.id === entry.id);
        const message =
          action.scope !== 'user' && !entry.trusted
            ? `Saved hook to ${action.scope} settings. Approve SHA-256 trust in /permissions before it runs.`
            : `Added ${entry.event} hook to ${action.scope} settings.`;
        return {
          ok: true,
          message,
          snapshot,
          ...(hook ? {hook} : {}),
        };
      }

      case 'edit': {
        assertMutableHookId(action.id, 'edit');
        if (!this.options.permissionSettings.updateHook) {
          throw createCosmewError('UNSUPPORTED', 'Hook editing is not supported by this settings store.');
        }
        const entry = this.options.permissionSettings.updateHook(
          action.id,
          action.event,
          action.definition,
          action.matcher,
          action.scope,
        );
        const snapshot = this.snapshot();
        const hook = snapshot.hooks.find(item => item.id === entry.id);
        const message =
          entry.scope !== 'user' && !entry.trusted
            ? `Updated hook in ${entry.scope} settings. Approve SHA-256 trust in /permissions before it runs.`
            : `Updated ${entry.event} hook in ${entry.scope} settings.`;
        return {
          ok: true,
          message,
          snapshot,
          ...(hook ? {hook} : {}),
        };
      }

      case 'remove': {
        assertMutableHookId(action.id, 'remove');
        if (!this.options.permissionSettings.removeHook) {
          throw createCosmewError('UNSUPPORTED', 'Hook removal is not supported by this settings store.');
        }
        const removed = this.options.permissionSettings.removeHook(action.id);
        const snapshot = this.snapshot();
        return {
          ok: removed,
          message: removed ? 'Removed hook.' : `Hook "${action.id}" was not found.`,
          snapshot,
        };
      }

      case 'enable':
      case 'disable': {
        assertMutableHookId(action.id, 'toggle');
        if (!this.options.permissionSettings.setHookEnabled) {
          throw createCosmewError('UNSUPPORTED', 'Hook toggling is not supported by this settings store.');
        }
        const nextEnabled = action.type === 'enable';
        const entry = this.options.permissionSettings.setHookEnabled(action.id, nextEnabled);
        const snapshot = this.snapshot();
        const hook = snapshot.hooks.find(item => item.id === entry.id);
        const message =
          nextEnabled && entry.scope !== 'user' && !entry.trusted
            ? `Enabled hook in ${entry.scope} settings. Approve SHA-256 trust in /permissions before it runs.`
            : `${nextEnabled ? 'Enabled' : 'Disabled'} ${entry.event} hook in ${entry.scope} settings.`;
        return {
          ok: true,
          message,
          snapshot,
          ...(hook ? {hook} : {}),
        };
      }

      case 'test': {
        let configured: ConfiguredHook;
        if (action.id !== undefined) {
          const found = this.findHookRecordById(action.id);
          if (!found) {
            throw createCosmewError('NOT_FOUND', `Hook "${action.id}" was not found.`);
          }
          if (action.live === true && !found.trusted) {
            throw createCosmewError(
              'POLICY',
              found.trustReason ??
                `Cannot run live test on untrusted hook "${action.id}". Approve SHA-256 trust first (dry-run is still allowed).`,
            );
          }
          configured = found.configured;
        } else {
          if (!action.event || !(HOOK_EVENTS as readonly string[]).includes(action.event)) {
            throw createCosmewError('INVALID_INPUT', 'Testing an unsaved hook requires a valid event name.');
          }
          if (!action.definition) {
            throw createCosmewError('INVALID_INPUT', 'Testing an unsaved hook requires a hook definition.');
          }
          const cleanMatcher = validateMatcherInput(action.matcher);
          const diagnostics: string[] = [];
          const parsed = parseHookHandlerDefinition(
            action.definition,
            {
              event: action.event,
              scope: 'user',
              matcher: cleanMatcher,
              maxCommandChars: 2000,
              timeoutMode: 'reject',
              labelPrefix: `hooks.${action.event}`,
            },
            diagnostics,
          );
          if (!parsed) {
            throw createCosmewError('INVALID_INPUT', diagnostics[0] ?? 'Invalid hook handler definition.');
          }
          configured = parsed.configured;
        }
        const sampleInput = buildSampleHookInput(configured.event, {
          cwd: this.options.workspace,
          permissionMode: this.options.getPermissionMode?.() ?? 'default',
          ...action.sampleInput,
        });
        const testResult = await this.options.hookExecutor.testHook(configured, sampleInput, {
          live: action.live,
          signal,
        });
        return {
          ok: testResult.valid && !testResult.blocked,
          testResult,
          snapshot: this.snapshot(),
        };
      }

      case 'validate': {
        const targets: Array<{id: string; configured: ConfiguredHook}> = [];
        if (action.id !== undefined) {
          const found = this.findHookRecordById(action.id);
          if (!found) {
            throw createCosmewError('NOT_FOUND', `Hook "${action.id}" was not found.`);
          }
          targets.push({id: action.id, configured: found.configured});
        } else {
          for (const entry of this.listStoredHooks()) {
            targets.push({id: entry.id, configured: entry.configured});
          }
          for (const entry of this.listPluginHooks()) {
            targets.push({id: entry.id, configured: entry.configured});
          }
        }
        const permissionMode = this.options.getPermissionMode?.() ?? 'default';
        const issues: HookValidationIssue[] = [];
        for (const target of targets) {
          if (signal?.aborted) throw new FutrynError('CANCELLED');
          const sampleInput = buildSampleHookInput(target.configured.event, {
            cwd: this.options.workspace,
            permissionMode,
          });
          const result = await this.options.hookExecutor.testHook(target.configured, sampleInput, {
            live: false,
            signal,
          });
          for (const issue of result.issues) {
            issues.push({...issue, hookId: target.id});
          }
        }
        return {
          ok: issues.every(issue => issue.severity !== 'error'),
          issues,
          snapshot: this.snapshot(),
        };
      }

      case 'import-scan': {
        const existingSignatures = this.collectExistingSignatures();
        const importSources = discoverHookImports(existingSignatures, this.options.workspace, {
          includeWorkspace: action.includeWorkspace,
        });
        return {
          ok: true,
          importSources,
          snapshot: this.snapshot(),
        };
      }

      case 'import': {
        if (!this.options.permissionSettings.addHook) {
          throw createCosmewError('UNSUPPORTED', 'Hook persistence is not supported by this settings store.');
        }
        if (!(PERMISSION_SETTINGS_SCOPES as readonly string[]).includes(action.scope)) {
          throw createCosmewError('INVALID_INPUT', `Unsupported hook settings scope "${String(action.scope)}".`);
        }
        if (!Array.isArray(action.items)) {
          throw createCosmewError('INVALID_INPUT', 'Import items must be an array.');
        }
        if (action.items.length > MAX_IMPORT_ITEMS_PER_BATCH) {
          throw createCosmewError(
            'INVALID_INPUT',
            `Cannot import more than ${MAX_IMPORT_ITEMS_PER_BATCH} hooks at once.`,
          );
        }
        const scope: HookSettingsScope = action.scope;
        const existingSignatures = this.collectExistingSignatures();
        const problems: string[] = [];
        let addedCount = 0;
        let skippedDuplicates = 0;
        let untrustedSaved = false;

        for (let i = 0; i < action.items.length; i++) {
          if (signal?.aborted) throw new FutrynError('CANCELLED');
          const item = action.items[i];
          if (!item || typeof item !== 'object') {
            problems.push(`item[${i}]: invalid hook import entry.`);
            continue;
          }
          if (!(HOOK_EVENTS as readonly string[]).includes(item.event)) {
            problems.push(`item[${i}]: unsupported hook event "${String(item.event)}".`);
            continue;
          }
          let cleanMatcher: string | undefined;
          try {
            cleanMatcher = validateMatcherInput(item.matcher);
          } catch (error) {
            problems.push(`item[${i}] (${item.event}): ${error instanceof Error ? error.message : 'invalid matcher'}`);
            continue;
          }
          const diagnostics: string[] = [];
          const parsed = parseHookHandlerDefinition(
            item.definition,
            {
              event: item.event,
              scope,
              matcher: cleanMatcher,
              maxCommandChars: 2000,
              timeoutMode: 'reject',
              labelPrefix: `item[${i}].${item.event}`,
            },
            diagnostics,
          );
          if (!parsed) {
            problems.push(diagnostics[0] ?? `item[${i}] (${item.event}): invalid hook definition.`);
            continue;
          }
          const signature = hookSignature({
            event: item.event,
            matcher: cleanMatcher,
            definition: parsed.definition,
          });
          if (existingSignatures.has(signature)) {
            skippedDuplicates++;
            continue;
          }
          try {
            const entry = this.options.permissionSettings.addHook(scope, item.event, parsed.definition, cleanMatcher);
            existingSignatures.add(signature);
            addedCount++;
            if (scope !== 'user' && !entry.trusted) untrustedSaved = true;
          } catch (error) {
            problems.push(
              `item[${i}] (${item.event}): ${error instanceof Error ? error.message : 'failed to save hook.'}`,
            );
          }
        }

        const snapshot = this.snapshot();
        const details: string[] = [];
        if (skippedDuplicates > 0) details.push(`${skippedDuplicates} duplicate(s) skipped`);
        if (problems.length > 0) details.push(`${problems.length} failed`);
        const suffix = details.length ? ` (${details.join(', ')})` : '';
        const trustNote =
          addedCount > 0 && scope !== 'user' && untrustedSaved
            ? ' Approve SHA-256 trust in /permissions before they run.'
            : '';
        const message = `Imported ${addedCount} hook(s) into ${scope} settings${suffix}.${trustNote}`;

        return {
          ok: problems.length === 0 || addedCount > 0,
          message,
          ...(problems.length ? {problems} : {}),
          snapshot,
        };
      }

      default: {
        throw createCosmewError('INVALID_INPUT', 'Unsupported hook management action.');
      }
    }
  }
}
