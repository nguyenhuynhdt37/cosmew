import {
  FutrynError,
  type HookManagementAction,
  type HookManagementResult,
  type HooksManagerSnapshot,
} from '@cosmew/contracts';
import {handleImportAction} from './import-action';
import {runHookTest, runHookValidation} from './live-test';
import {
  handleAddHookAction,
  handleEditHookAction,
  handleImportScanAction,
  handleParseSnippetAction,
  handleRemoveHookAction,
  handleTemplatesAction,
  handleToggleHookAction,
} from './manage-ops';
import {buildHooksSnapshot} from './snapshot';
import {createCosmewError, type HooksManagerOptions, type PluginHooksEntry} from './types';

export type {HooksManagerOptions, PluginHooksEntry};

/** Trình quản lý lifecycle hook phía host phục vụ Hooks Studio và các lệnh CLI (ADR 0184). */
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
    const buildSnapshot = () => this.snapshot();

    switch (action.type) {
      case 'snapshot':
        return {ok: true, snapshot: buildSnapshot()};
      case 'templates':
        return handleTemplatesAction(this.options, action, buildSnapshot);
      case 'parse-snippet':
        return handleParseSnippetAction(this.options, action, buildSnapshot);
      case 'add':
        return handleAddHookAction(this.options, action, buildSnapshot);
      case 'edit':
        return handleEditHookAction(this.options, action, buildSnapshot);
      case 'remove':
        return handleRemoveHookAction(this.options, action, buildSnapshot);
      case 'enable':
      case 'disable':
        return handleToggleHookAction(this.options, action, buildSnapshot);
      case 'test': {
        const testResult = await runHookTest(this.options, action, signal);
        return {ok: testResult.valid && !testResult.blocked, testResult, snapshot: buildSnapshot()};
      }
      case 'validate': {
        const issues = await runHookValidation(this.options, action, signal);
        return {ok: issues.every(issue => issue.severity !== 'error'), issues, snapshot: buildSnapshot()};
      }
      case 'import-scan':
        return handleImportScanAction(this.options, action, buildSnapshot);
      case 'import':
        return handleImportAction(this.options, action, buildSnapshot, signal);
      default:
        throw createCosmewError('INVALID_INPUT', 'Unsupported hook management action.');
    }
  }
}
