import {
  FutrynError,
  HOOK_EVENTS,
  PERMISSION_SETTINGS_SCOPES,
  parseHookHandlerDefinition,
  type HookManagementAction,
  type HookManagementResult,
  type HookSettingsScope,
  type HooksManagerSnapshot,
} from '@cosmew/contracts';
import {validateMatcherInput} from './live-test';
import {hookSignature} from './signatures';
import {collectExistingSignatures} from './snapshot';
import {MAX_IMPORT_ITEMS_PER_BATCH, createCosmewError, type HooksManagerOptions} from './types';

type ImportItemOutcome =
  {status: 'added'; untrusted: boolean} | {status: 'duplicate'} | {status: 'problem'; problem: string};

function importSingleHookItem(
  permissionSettings: HooksManagerOptions['permissionSettings'],
  scope: HookSettingsScope,
  item: unknown,
  index: number,
  existingSignatures: Set<string>,
): ImportItemOutcome {
  if (!item || typeof item !== 'object') {
    return {status: 'problem', problem: `item[${index}]: invalid hook import entry.`};
  }
  const record = item as {event?: unknown; matcher?: unknown; definition?: unknown};
  if (typeof record.event !== 'string' || !(HOOK_EVENTS as readonly string[]).includes(record.event)) {
    return {status: 'problem', problem: `item[${index}]: unsupported hook event "${String(record.event)}".`};
  }
  const event = record.event as (typeof HOOK_EVENTS)[number];
  let cleanMatcher: string | undefined;
  try {
    cleanMatcher = validateMatcherInput(record.matcher);
  } catch (error) {
    return {
      status: 'problem',
      problem: `item[${index}] (${event}): ${error instanceof Error ? error.message : 'invalid matcher'}`,
    };
  }
  const diagnostics: string[] = [];
  const parsed = parseHookHandlerDefinition(
    record.definition,
    {
      event,
      scope,
      matcher: cleanMatcher,
      maxCommandChars: 2000,
      timeoutMode: 'reject',
      labelPrefix: `item[${index}].${event}`,
    },
    diagnostics,
  );
  if (!parsed) {
    return {status: 'problem', problem: diagnostics[0] ?? `item[${index}] (${event}): invalid hook definition.`};
  }
  const signature = hookSignature({event, matcher: cleanMatcher, definition: parsed.definition});
  if (existingSignatures.has(signature)) return {status: 'duplicate'};
  try {
    const entry = permissionSettings.addHook!(scope, event, parsed.definition, cleanMatcher);
    existingSignatures.add(signature);
    return {status: 'added', untrusted: scope !== 'user' && !entry.trusted};
  } catch (error) {
    return {
      status: 'problem',
      problem: `item[${index}] (${event}): ${error instanceof Error ? error.message : 'failed to save hook.'}`,
    };
  }
}

export function handleImportAction(
  options: HooksManagerOptions,
  action: Extract<HookManagementAction, {type: 'import'}>,
  buildSnapshot: () => HooksManagerSnapshot,
  signal?: AbortSignal,
): HookManagementResult {
  if (!options.permissionSettings.addHook) {
    throw createCosmewError('UNSUPPORTED', 'Hook persistence is not supported by this settings store.');
  }
  if (!(PERMISSION_SETTINGS_SCOPES as readonly string[]).includes(action.scope)) {
    throw createCosmewError('INVALID_INPUT', `Unsupported hook settings scope "${String(action.scope)}".`);
  }
  if (!Array.isArray(action.items)) {
    throw createCosmewError('INVALID_INPUT', 'Import items must be an array.');
  }
  if (action.items.length > MAX_IMPORT_ITEMS_PER_BATCH) {
    throw createCosmewError('INVALID_INPUT', `Cannot import more than ${MAX_IMPORT_ITEMS_PER_BATCH} hooks at once.`);
  }
  const scope: HookSettingsScope = action.scope;
  const existingSignatures = collectExistingSignatures(options);
  const problems: string[] = [];
  let addedCount = 0;
  let skippedDuplicates = 0;
  let untrustedSaved = false;

  for (let i = 0; i < action.items.length; i++) {
    if (signal?.aborted) throw new FutrynError('CANCELLED');
    const outcome = importSingleHookItem(options.permissionSettings, scope, action.items[i], i, existingSignatures);
    if (outcome.status === 'added') {
      addedCount++;
      if (outcome.untrusted) untrustedSaved = true;
    } else if (outcome.status === 'duplicate') {
      skippedDuplicates++;
    } else {
      problems.push(outcome.problem);
    }
  }

  const snapshot = buildSnapshot();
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
