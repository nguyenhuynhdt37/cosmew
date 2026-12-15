import {
  FutrynError,
  PLUGIN_ID_PATTERN,
  type McpManagedServer,
  type PluginDoctorCheck,
  type PluginDoctorReport,
  type PluginManagementResult,
} from '@cosmew/contracts';
import {failPluginError, isPlainObject, type LoadedPluginEntry, type PluginManagerContext} from '../types';
import {extractCommandBinary, isBinaryAvailable} from './registry-sanitize';

export async function runPluginDoctorAsync(ctx: PluginManagerContext, id?: string): Promise<PluginManagementResult> {
  if (id !== undefined && !PLUGIN_ID_PATTERN.test(id)) {
    throw new FutrynError('INVALID_INPUT');
  }
  const snapshot = ctx.reload();
  const entries = ctx.getEntries();
  let targets: LoadedPluginEntry[];
  if (id !== undefined) {
    const found = entries.get(id);
    if (!found) failPluginError('NOT_FOUND', `Plugin "${id}" is not installed.`);
    targets = [found];
  } else {
    targets = [...entries.values()];
  }

  const mcpList = ctx.options.mcpServers ? await ctx.options.mcpServers() : undefined;
  const mcpByName = new Map<string, McpManagedServer>();
  if (mcpList) {
    for (const srv of mcpList) mcpByName.set(srv.name, srv);
  }

  const reports: PluginDoctorReport[] = targets.map(entry => {
    const checks: PluginDoctorCheck[] = [];
    const view = entry.view;

    // 1. Manifest & content hash
    if (!entry.parsed || !view.contentHash) {
      checks.push({
        id: 'manifest',
        kind: 'manifest',
        status: 'error',
        summary: 'Plugin manifest or directory layout failed validation.',
        detail: view.diagnostics.join('; ') || 'Unable to parse plugin package.',
        quickFix: 'reinstall',
      });
    } else if (view.diagnostics.length > 0) {
      checks.push({
        id: 'manifest',
        kind: 'manifest',
        status: 'warn',
        summary: `Manifest valid with ${view.diagnostics.length} diagnostic${view.diagnostics.length === 1 ? '' : 's'}.`,
        detail: view.diagnostics.join('; '),
      });
    } else {
      checks.push({
        id: 'manifest',
        kind: 'manifest',
        status: 'ok',
        summary: `Manifest valid (${view.format ?? 'cosmew'} v${view.version}, sha256:${view.contentHash.slice(0, 12)}).`,
      });
    }

    // 2. Trust state
    if (view.trustState === 'trust-changed') {
      checks.push({
        id: 'trust',
        kind: 'trust',
        status: 'warn',
        summary: 'Plugin content changed since trust approval; hooks/MCP/LSP are paused until re-trusted.',
        quickFix: 'trust',
      });
    } else if (view.trustState === 'untrusted') {
      checks.push({
        id: 'trust',
        kind: 'trust',
        status: 'warn',
        summary: 'Executable capabilities (hooks/MCP/LSP) require SHA-256 trust approval.',
        quickFix: 'trust',
      });
    } else if (view.trustState === 'trusted') {
      checks.push({
        id: 'trust',
        kind: 'trust',
        status: 'ok',
        summary: 'SHA-256 execution trust approved.',
      });
    } else {
      checks.push({
        id: 'trust',
        kind: 'trust',
        status: 'ok',
        summary: 'Text-only plugin (no executable capabilities).',
      });
    }

    // 3. Hook binaries in PATH
    const hooks = entry.parsed?.hooks ?? [];
    if (hooks.length > 0) {
      let missingCount = 0;
      hooks.forEach((hook, idx) => {
        if (hook.handlerType && hook.handlerType !== 'command') return;
        const binary = extractCommandBinary(hook.command);
        if (!binary) {
          missingCount++;
          checks.push({
            id: `hook:${idx}`,
            kind: 'hook',
            status: 'error',
            summary: `Hook ${hook.event} has an empty or unparseable command.`,
          });
          return;
        }
        if (!isBinaryAvailable(binary)) {
          missingCount++;
          checks.push({
            id: `hook:${idx}`,
            kind: 'hook',
            status: 'error',
            summary: `Hook ${hook.event}: executable "${binary}" not found in PATH.`,
            detail: ctx.redact(hook.command.slice(0, 160)),
          });
        }
      });
      if (missingCount === 0) {
        checks.push({
          id: 'hook',
          kind: 'hook',
          status: 'ok',
          summary: `All ${hooks.length} hook executable${hooks.length === 1 ? '' : 's'} available.`,
        });
      }
    }

    // 4. MCP servers cross-referenced with McpManager
    const mcpNames = view.mcpServerNames ?? [];
    for (const serverName of mcpNames) {
      if (mcpList !== undefined) {
        const srv = mcpByName.get(serverName);
        if (!srv) {
          if (!view.enabled) {
            checks.push({
              id: `mcp:${serverName}`,
              kind: 'mcp',
              status: 'warn',
              summary: `MCP server "${serverName}" is inactive because plugin is disabled.`,
              quickFix: 'enable',
              targetServer: serverName,
            });
          } else if (view.trustState !== 'trusted') {
            checks.push({
              id: `mcp:${serverName}`,
              kind: 'mcp',
              status: 'warn',
              summary: `MCP server "${serverName}" is paused awaiting SHA-256 trust approval.`,
              quickFix: 'trust',
              targetServer: serverName,
            });
          } else {
            checks.push({
              id: `mcp:${serverName}`,
              kind: 'mcp',
              status: 'warn',
              summary: `MCP server "${serverName}" is not currently loaded in MCP manager.`,
              targetServer: serverName,
            });
          }
          continue;
        }
        const missingEnv = (srv.env ?? []).filter(v => v.kind === 'missing');
        const missingHeaders = (srv.headers ?? []).filter(v => v.kind === 'missing');
        if (missingEnv.length > 0 || missingHeaders.length > 0) {
          const missingKeys = [...missingEnv, ...missingHeaders].map(v => v.key).join(', ');
          checks.push({
            id: `mcp:${serverName}`,
            kind: 'mcp',
            status: 'error',
            summary: `MCP server "${serverName}" is missing required env/headers: ${missingKeys}.`,
            ...(srv.diagnostic ? {detail: ctx.redact(srv.diagnostic)} : {}),
            quickFix: 'mcp-env',
            targetServer: serverName,
          });
        } else if (
          srv.connection === 'needs-auth' ||
          srv.auth.state === 'needs-login' ||
          srv.auth.state === 'expired'
        ) {
          checks.push({
            id: `mcp:${serverName}`,
            kind: 'mcp',
            status: 'warn',
            summary: `MCP server "${serverName}" requires authentication.`,
            ...(srv.diagnostic ? {detail: ctx.redact(srv.diagnostic)} : {}),
            quickFix: 'mcp-auth',
            targetServer: serverName,
          });
        } else if (srv.connection === 'failed') {
          checks.push({
            id: `mcp:${serverName}`,
            kind: 'mcp',
            status: 'error',
            summary: `MCP server "${serverName}" failed to connect.`,
            ...(srv.diagnostic ? {detail: ctx.redact(srv.diagnostic)} : {}),
            targetServer: serverName,
          });
        } else if (srv.connection === 'disabled' || !srv.enabled) {
          checks.push({
            id: `mcp:${serverName}`,
            kind: 'mcp',
            status: 'warn',
            summary: `MCP server "${serverName}" is disabled.`,
            targetServer: serverName,
          });
        } else {
          checks.push({
            id: `mcp:${serverName}`,
            kind: 'mcp',
            status: 'ok',
            summary: `MCP server "${serverName}" is ${srv.connection} (${srv.toolCount} tool${srv.toolCount === 1 ? '' : 's'}).`,
            targetServer: serverName,
          });
        }
      } else if (!view.enabled) {
        checks.push({
          id: `mcp:${serverName}`,
          kind: 'mcp',
          status: 'warn',
          summary: `MCP server "${serverName}" is inactive because plugin is disabled.`,
          quickFix: 'enable',
          targetServer: serverName,
        });
      } else if (view.trustState !== 'trusted') {
        checks.push({
          id: `mcp:${serverName}`,
          kind: 'mcp',
          status: 'warn',
          summary: `MCP server "${serverName}" is paused awaiting SHA-256 trust approval.`,
          quickFix: 'trust',
          targetServer: serverName,
        });
      } else {
        checks.push({
          id: `mcp:${serverName}`,
          kind: 'mcp',
          status: 'ok',
          summary: `MCP server "${serverName}" configured.`,
          targetServer: serverName,
        });
      }
    }

    // 5. LSP binaries in PATH
    const lspNames = view.lspServers ?? [];
    for (const lspName of lspNames) {
      const spec = entry.parsed?.rawLspServers[lspName];
      const rawCmd = isPlainObject(spec) && typeof spec.command === 'string' ? spec.command.trim() : '';
      if (!rawCmd) {
        checks.push({
          id: `lsp:${lspName}`,
          kind: 'lsp',
          status: 'warn',
          summary: `LSP server "${lspName}" does not specify a command.`,
        });
        continue;
      }
      const binary = extractCommandBinary(rawCmd) ?? rawCmd;
      if (!isBinaryAvailable(binary)) {
        checks.push({
          id: `lsp:${lspName}`,
          kind: 'lsp',
          status: 'error',
          summary: `LSP server "${lspName}": executable "${binary}" not found in PATH.`,
        });
      } else {
        checks.push({
          id: `lsp:${lspName}`,
          kind: 'lsp',
          status: 'ok',
          summary: `LSP server "${lspName}": executable "${binary}" available.`,
        });
      }
    }

    // 6. Asset presence
    const totalAssets =
      view.counts.skills +
      view.counts.commands +
      view.counts.agents +
      view.counts.hooks +
      view.counts.mcpServers +
      (view.counts.lspServers ?? 0);
    if (totalAssets === 0) {
      checks.push({
        id: 'assets',
        kind: 'assets',
        status: 'warn',
        summary: 'Plugin contains no discoverable skills, commands, agents, hooks, MCP, or LSP assets.',
        quickFix: 'reinstall',
      });
    } else {
      checks.push({
        id: 'assets',
        kind: 'assets',
        status: 'ok',
        summary: `Plugin exposes ${totalAssets} asset${totalAssets === 1 ? '' : 's'}.`,
      });
    }

    const status: PluginDoctorReport['status'] = checks.some(c => c.status === 'error')
      ? 'error'
      : checks.some(c => c.status === 'warn')
        ? 'warning'
        : 'healthy';
    return {pluginId: view.id, status, checks};
  });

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
