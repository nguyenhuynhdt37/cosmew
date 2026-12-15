import type {InstalledPluginView, PluginDoctorCheck} from '@cosmew/contracts';
import type {LoadedPluginEntry} from '../../types';

export function checkPluginManifest(entry: LoadedPluginEntry): PluginDoctorCheck {
  const {view} = entry;
  if (!entry.parsed || !view.contentHash) {
    return {
      id: 'manifest',
      kind: 'manifest',
      status: 'error',
      summary: 'Plugin manifest or directory layout failed validation.',
      detail: view.diagnostics.join('; ') || 'Unable to parse plugin package.',
      quickFix: 'reinstall',
    };
  }
  if (view.diagnostics.length > 0) {
    return {
      id: 'manifest',
      kind: 'manifest',
      status: 'warn',
      summary: `Manifest valid with ${view.diagnostics.length} diagnostic${view.diagnostics.length === 1 ? '' : 's'}.`,
      detail: view.diagnostics.join('; '),
    };
  }
  return {
    id: 'manifest',
    kind: 'manifest',
    status: 'ok',
    summary: `Manifest valid (${view.format ?? 'cosmew'} v${view.version}, sha256:${view.contentHash.slice(0, 12)}).`,
  };
}

export function checkPluginTrust(view: InstalledPluginView): PluginDoctorCheck {
  if (view.trustState === 'trust-changed') {
    return {
      id: 'trust',
      kind: 'trust',
      status: 'warn',
      summary: 'Plugin content changed since trust approval; hooks/MCP/LSP are paused until re-trusted.',
      quickFix: 'trust',
    };
  }
  if (view.trustState === 'untrusted') {
    return {
      id: 'trust',
      kind: 'trust',
      status: 'warn',
      summary: 'Executable capabilities (hooks/MCP/LSP) require SHA-256 trust approval.',
      quickFix: 'trust',
    };
  }
  if (view.trustState === 'trusted') {
    return {
      id: 'trust',
      kind: 'trust',
      status: 'ok',
      summary: 'SHA-256 execution trust approved.',
    };
  }
  return {
    id: 'trust',
    kind: 'trust',
    status: 'ok',
    summary: 'Text-only plugin (no executable capabilities).',
  };
}

export function checkPluginAssets(view: InstalledPluginView): PluginDoctorCheck {
  const totalAssets =
    view.counts.skills +
    view.counts.commands +
    view.counts.agents +
    view.counts.hooks +
    view.counts.mcpServers +
    (view.counts.lspServers ?? 0);
  if (totalAssets === 0) {
    return {
      id: 'assets',
      kind: 'assets',
      status: 'warn',
      summary: 'Plugin contains no discoverable skills, commands, agents, hooks, MCP, or LSP assets.',
      quickFix: 'reinstall',
    };
  }
  return {
    id: 'assets',
    kind: 'assets',
    status: 'ok',
    summary: `Plugin exposes ${totalAssets} asset${totalAssets === 1 ? '' : 's'}.`,
  };
}
