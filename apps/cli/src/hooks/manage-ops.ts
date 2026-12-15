import {
  describeHookFlags,
  type HookImportCandidate,
  type HookManagementAction,
  type HookManagementResult,
  type HookTemplate,
  type HooksManagerSnapshot,
} from '@cosmew/contracts';
import {parseHooksSnippet} from '@cosmew/security';
import {searchHookTemplates} from '@cosmew/tools';
import {discoverHookImports} from './import';
import {assertMutableHookId} from './live-test';
import {hookSignature, summarizeHookDefinition} from './signatures';
import {collectExistingSignatures} from './snapshot';
import {createCosmewError, type HooksManagerOptions} from './types';

type SnapshotBuilder = () => HooksManagerSnapshot;

export function handleTemplatesAction(
  options: HooksManagerOptions,
  action: Extract<HookManagementAction, {type: 'templates'}>,
  buildSnapshot: SnapshotBuilder,
): HookManagementResult {
  const existingSignatures = collectExistingSignatures(options);
  const templates: HookTemplate[] = searchHookTemplates({
    query: action.query,
    category: action.category,
    event: action.event,
  }).map(template => ({
    ...template,
    installed: existingSignatures.has(
      hookSignature({event: template.event, matcher: template.matcher, definition: template.definition}),
    ),
  }));
  return {ok: true, templates, snapshot: buildSnapshot()};
}

export function handleParseSnippetAction(
  options: HooksManagerOptions,
  action: Extract<HookManagementAction, {type: 'parse-snippet'}>,
  buildSnapshot: SnapshotBuilder,
): HookManagementResult {
  const parsed = parseHooksSnippet(action.text);
  const existingSignatures = collectExistingSignatures(options);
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
        hookSignature({event: entry.event, matcher: entry.matcher, definition: entry.definition}),
      ),
      origin: 'JSON snippet',
    };
  });
  return {
    ok: parsed.problems.length === 0 || candidates.length > 0,
    candidates,
    problems: parsed.problems,
    snapshot: buildSnapshot(),
  };
}

export function handleAddHookAction(
  options: HooksManagerOptions,
  action: Extract<HookManagementAction, {type: 'add'}>,
  buildSnapshot: SnapshotBuilder,
): HookManagementResult {
  if (!options.permissionSettings.addHook) {
    throw createCosmewError('UNSUPPORTED', 'Hook persistence is not supported by this settings store.');
  }
  const entry = options.permissionSettings.addHook(action.scope, action.event, action.definition, action.matcher);
  const snapshot = buildSnapshot();
  const hook = snapshot.hooks.find(item => item.id === entry.id);
  const message =
    action.scope !== 'user' && !entry.trusted
      ? `Saved hook to ${action.scope} settings. Approve SHA-256 trust in /permissions before it runs.`
      : `Added ${entry.event} hook to ${action.scope} settings.`;
  return {ok: true, message, snapshot, ...(hook ? {hook} : {})};
}

export function handleEditHookAction(
  options: HooksManagerOptions,
  action: Extract<HookManagementAction, {type: 'edit'}>,
  buildSnapshot: SnapshotBuilder,
): HookManagementResult {
  assertMutableHookId(action.id, 'edit');
  if (!options.permissionSettings.updateHook) {
    throw createCosmewError('UNSUPPORTED', 'Hook editing is not supported by this settings store.');
  }
  const entry = options.permissionSettings.updateHook(
    action.id,
    action.event,
    action.definition,
    action.matcher,
    action.scope,
  );
  const snapshot = buildSnapshot();
  const hook = snapshot.hooks.find(item => item.id === entry.id);
  const message =
    entry.scope !== 'user' && !entry.trusted
      ? `Updated hook in ${entry.scope} settings. Approve SHA-256 trust in /permissions before it runs.`
      : `Updated ${entry.event} hook in ${entry.scope} settings.`;
  return {ok: true, message, snapshot, ...(hook ? {hook} : {})};
}

export function handleRemoveHookAction(
  options: HooksManagerOptions,
  action: Extract<HookManagementAction, {type: 'remove'}>,
  buildSnapshot: SnapshotBuilder,
): HookManagementResult {
  assertMutableHookId(action.id, 'remove');
  if (!options.permissionSettings.removeHook) {
    throw createCosmewError('UNSUPPORTED', 'Hook removal is not supported by this settings store.');
  }
  const removed = options.permissionSettings.removeHook(action.id);
  return {
    ok: removed,
    message: removed ? 'Removed hook.' : `Hook "${action.id}" was not found.`,
    snapshot: buildSnapshot(),
  };
}

export function handleToggleHookAction(
  options: HooksManagerOptions,
  action: Extract<HookManagementAction, {type: 'enable' | 'disable'}>,
  buildSnapshot: SnapshotBuilder,
): HookManagementResult {
  assertMutableHookId(action.id, 'toggle');
  if (!options.permissionSettings.setHookEnabled) {
    throw createCosmewError('UNSUPPORTED', 'Hook toggling is not supported by this settings store.');
  }
  const nextEnabled = action.type === 'enable';
  const entry = options.permissionSettings.setHookEnabled(action.id, nextEnabled);
  const snapshot = buildSnapshot();
  const hook = snapshot.hooks.find(item => item.id === entry.id);
  const message =
    nextEnabled && entry.scope !== 'user' && !entry.trusted
      ? `Enabled hook in ${entry.scope} settings. Approve SHA-256 trust in /permissions before it runs.`
      : `${nextEnabled ? 'Enabled' : 'Disabled'} ${entry.event} hook in ${entry.scope} settings.`;
  return {ok: true, message, snapshot, ...(hook ? {hook} : {})};
}

export function handleImportScanAction(
  options: HooksManagerOptions,
  action: Extract<HookManagementAction, {type: 'import-scan'}>,
  buildSnapshot: SnapshotBuilder,
): HookManagementResult {
  const existingSignatures = collectExistingSignatures(options);
  const importSources = discoverHookImports(existingSignatures, options.workspace, {
    includeWorkspace: action.includeWorkspace,
  });
  return {ok: true, importSources, snapshot: buildSnapshot()};
}
