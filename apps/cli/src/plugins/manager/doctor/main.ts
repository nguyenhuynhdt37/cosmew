import {
  FutrynError,
  PLUGIN_ID_PATTERN,
  type McpManagedServer,
  type PluginDoctorCheck,
  type PluginDoctorReport,
  type PluginManagementResult,
} from '@cosmew/contracts';
import {failPluginError, type LoadedPluginEntry, type PluginManagerContext} from '../../types';
import {checkHookBinaries, checkLspBinaries, checkMcpServers} from './extension-checks';
import {checkPluginAssets, checkPluginManifest, checkPluginTrust} from './manifest-trust-checks';

function resolveDoctorTargets(entries: ReadonlyMap<string, LoadedPluginEntry>, id?: string): LoadedPluginEntry[] {
  if (id === undefined) return [...entries.values()];
  const found = entries.get(id);
  if (!found) failPluginError('NOT_FOUND', `Plugin "${id}" is not installed.`);
  return [found];
}

function diagnosePluginEntry(
  entry: LoadedPluginEntry,
  hasLiveMcpList: boolean,
  mcpByName: ReadonlyMap<string, McpManagedServer>,
  redact: (text: string) => string,
): PluginDoctorReport {
  const {view} = entry;
  const checks: PluginDoctorCheck[] = [
    checkPluginManifest(entry),
    checkPluginTrust(view),
    ...checkHookBinaries(entry, redact),
    ...checkMcpServers(view, hasLiveMcpList, mcpByName, redact),
    ...checkLspBinaries(entry),
    checkPluginAssets(view),
  ];
  const status: PluginDoctorReport['status'] = checks.some(c => c.status === 'error')
    ? 'error'
    : checks.some(c => c.status === 'warn')
      ? 'warning'
      : 'healthy';
  return {pluginId: view.id, status, checks};
}

export async function runPluginDoctorAsync(ctx: PluginManagerContext, id?: string): Promise<PluginManagementResult> {
  if (id !== undefined && !PLUGIN_ID_PATTERN.test(id)) {
    throw new FutrynError('INVALID_INPUT');
  }
  const snapshot = ctx.reload();
  const targets = resolveDoctorTargets(ctx.getEntries(), id);

  const mcpList = ctx.options.mcpServers ? await ctx.options.mcpServers() : undefined;
  const mcpByName = new Map<string, McpManagedServer>();
  if (mcpList) {
    for (const srv of mcpList) mcpByName.set(srv.name, srv);
  }

  const reports = targets.map(entry => diagnosePluginEntry(entry, mcpList !== undefined, mcpByName, ctx.redact));
  const errorCount = reports.filter(r => r.status === 'error').length;
  const warnCount = reports.filter(r => r.status === 'warning').length;
  const message =
    reports.length === 0
      ? 'No plugins installed to diagnose.'
      : `Diagnosed ${reports.length} plugin${reports.length === 1 ? '' : 's'}: ${reports.length - errorCount - warnCount} healthy, ${warnCount} warning, ${errorCount} error.`;

  return {
    ok: true,
    message,
    doctor: reports,
    snapshot,
  };
}
