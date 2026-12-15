import type {PermissionMode} from '@cosmew/contracts';
import {buildServerSpecs} from '@cosmew/code-intel';
import type {McpHub} from '@cosmew/mcp';
import {
  NativeCommandRuntime,
  UnsupportedRuntime,
  type CommandRuntime,
  type HookExecutor,
  type RuntimeAvailability,
  type SandboxConfig,
} from '@cosmew/tools';
import type {FilePermissionSettings} from '../../permissions/main';
import type {PluginManager} from '../../plugins/manager/main';

export function buildTerminalRuntimeReport(deps: {
  sandboxConfig: SandboxConfig;
  runtime: CommandRuntime | undefined;
  runtimeReport: RuntimeAvailability | undefined;
  warmCommandRuntime: () => void;
}) {
  const {sandboxConfig: config, runtime, runtimeReport} = deps;
  const availability =
    runtime instanceof NativeCommandRuntime
      ? (runtime.knownAvailability() ?? runtimeReport)
      : runtime instanceof UnsupportedRuntime
        ? runtime.availability()
        : runtimeReport;
  if (!availability) deps.warmCommandRuntime();
  return {
    label: runtime?.label ?? 'Command runtime',
    available: availability?.ok ?? false,
    ...(!availability?.ok ? {reason: availability?.reason ?? 'Checking command runtime…'} : {}),
    sandbox:
      availability?.ok === false
        ? ('unavailable' as const)
        : config.enabled
          ? ('enabled' as const)
          : ('disabled' as const),
    unsandboxedAllowed: config.allowUnsandboxed,
    limitations: [
      ...(!config.enabled ? ['sandbox.enabled is false: commands run WITHOUT the OS sandbox and with network.'] : []),
      ...(runtime?.id.startsWith('native-macos')
        ? [
            'Detached setsid descendants may survive; termination can be unconfirmed.',
            'Secret files inside the project are readable unless COSMEW_SANDBOX_HIDE_SECRETS=1.',
          ]
        : runtime?.id.startsWith('native-linux')
          ? [
              'Linux bubblewrap has not received live platform acceptance.',
              'On Linux sandboxed commands have no network (no bridge to the proxy yet).',
            ]
          : []),
    ],
  };
}

export function buildRuntimeDiagnostics(deps: {
  permissionSettings: FilePermissionSettings;
  permissionMode: PermissionMode;
  hookExecutor: HookExecutor;
  pluginManager: PluginManager;
  lspServers: Parameters<typeof buildServerSpecs>[0];
  mcpHub: McpHub;
}): string[] {
  const permSnap = deps.permissionSettings.snapshot();
  const hooksSnap = deps.hookExecutor.snapshot();
  const untrustedHooks = hooksSnap.untrustedPendingCount ?? permSnap.untrustedHooksCount ?? 0;
  const permWarnings: string[] = [];
  if (permSnap.pendingTrust.length > 0) permWarnings.push(`${permSnap.pendingTrust.length} pending trust`);
  if (untrustedHooks > 0) permWarnings.push(`${untrustedHooks} untrusted hook(s)`);
  const sandboxLine = `Sandbox & permissions: mode=${deps.permissionMode}, sandbox=${permSnap.sandbox.enabled ? 'enabled' : 'disabled'}, additionalDirectories=${permSnap.additionalDirectories.length}${permWarnings.length ? ` (warning: ${permWarnings.join(', ')})` : ''}`;

  const pluginSnap = deps.pluginManager.snapshot();
  const installedPlugins = pluginSnap.plugins.length;
  const enabledPlugins = pluginSnap.plugins.filter(plugin => plugin.enabled).length;
  const lspCount = buildServerSpecs(deps.lspServers).length;
  const extensionsLine = `Extensions: plugins=${installedPlugins} installed (${enabledPlugins} enabled, ${pluginSnap.untrustedCount} awaiting trust), hooks=${hooksSnap.hooks.length} active${hooksSnap.enabled === false ? ' (disabled in plan mode)' : ''}, LSP=${lspCount} configured`;

  const mcpSnap = deps.mcpHub.snapshot();
  const stateCounts = new Map<string, number>();
  for (const server of mcpSnap.servers) {
    stateCounts.set(server.state, (stateCounts.get(server.state) ?? 0) + 1);
  }
  const summary =
    stateCounts.size > 0 ? [...stateCounts.entries()].map(([state, count]) => `${count} ${state}`).join(', ') : 'none';
  const problemsNote = mcpSnap.problems.length ? `; problems: ${mcpSnap.problems.join('; ')}` : '';
  const mcpLine = `MCP: ${mcpSnap.servers.length} server(s) (${summary})${problemsNote}`;

  return [sandboxLine, extensionsLine, mcpLine];
}
