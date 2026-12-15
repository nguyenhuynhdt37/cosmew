import {
  FutrynError,
  HOOK_EVENTS,
  PERMISSION_SETTINGS_SCOPES,
  describeHookFlags,
  parseHookHandlerDefinition,
  type HookImportCandidate,
  type HookManagementAction,
  type HookManagementResult,
  type HookSettingsScope,
  type HookTemplate,
  type HooksManagerSnapshot,
} from '@cosmew/contracts';
import {parseHooksSnippet} from '@cosmew/security';
import {searchHookTemplates} from '@cosmew/tools';
import {discoverHookImports, hookSignature, summarizeHookDefinition} from './import';
import {assertMutableHookId, runHookTest, runHookValidation, validateMatcherInput} from './live-test';
import {buildHooksSnapshot, collectExistingSignatures} from './snapshot';
import {MAX_IMPORT_ITEMS_PER_BATCH, createCosmewError, type HooksManagerOptions, type PluginHooksEntry} from './types';

export type {HooksManagerOptions, PluginHooksEntry};

/** Host-owned lifecycle hook manager backing Hooks Studio and CLI commands (ADR 0184). */
export class HooksManager {
  private readonly redact: (text: string) => string;

  constructor(private readonly options: HooksManagerOptions) {
    this.redact = options.redact ?? (text => text);
  }

  snapshot(): HooksManagerSnapshot {
    return buildHooksSnapshot(this.options, this.redact);
  }

  async manage(action: HookManagementAction, signal?: AbortSignal): Promise<HookManagementResult> {
    if (signal?.aborted) throw new FutrynError('CANCELLED');

    switch (action.type) {
      case 'snapshot': {
        return {ok: true, snapshot: this.snapshot()};
      }

      case 'templates': {
        const existingSignatures = collectExistingSignatures(this.options);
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
        const existingSignatures = collectExistingSignatures(this.options);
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
        const testResult = await runHookTest(this.options, action, signal);
        return {
          ok: testResult.valid && !testResult.blocked,
          testResult,
          snapshot: this.snapshot(),
        };
      }

      case 'validate': {
        const issues = await runHookValidation(this.options, action, signal);
        return {
          ok: issues.every(issue => issue.severity !== 'error'),
          issues,
          snapshot: this.snapshot(),
        };
      }

      case 'import-scan': {
        const existingSignatures = collectExistingSignatures(this.options);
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
        const existingSignatures = collectExistingSignatures(this.options);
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
