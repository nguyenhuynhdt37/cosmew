/** @jsxImportSource @opentui/solid */
import {createMemo, For, Show} from 'solid-js';
import type {InstalledPluginView, PluginDoctorCheck, PluginDoctorReport} from '@cosmew/contracts';
import {
  OpenDialogConfirm,
  OpenDialogErrorDetails,
  OpenDialogPrompt,
  OpenDialogSelect,
  Text,
  safeText,
  useUiTheme,
  wrapText,
  type OpenDialogErrorAction,
  type OpenDialogErrorLine,
  type OpenDialogSelectOption,
  type OpenDialogStatusNotice,
  type UiThemeToken,
} from '../../ui';

export type PluginFeedback = OpenDialogStatusNotice;

export function formatPluginSource(plugin: InstalledPluginView): string {
  const src = plugin.source;
  if (!src) return 'local';
  if (src.kind === 'marketplace') return `${safeText(src.pluginName)}@${safeText(src.marketplace)}`;
  if (src.kind === 'npm') return `npm:${safeText(src.packageName)}@${safeText(src.version)}`;
  if (src.kind === 'git') return src.url ? safeText(src.url) : 'git';
  return src.path ? safeText(src.path) : 'local';
}

export function formatPluginAssets(plugin: InstalledPluginView): string {
  const c = plugin.counts;
  return [
    c.mcpServers ? `${c.mcpServers} MCP` : '',
    c.hooks ? `${c.hooks} ${c.hooks === 1 ? 'hook' : 'hooks'}` : '',
    c.skills ? `${c.skills} ${c.skills === 1 ? 'skill' : 'skills'}` : '',
    c.commands ? `${c.commands} ${c.commands === 1 ? 'cmd' : 'cmds'}` : '',
    c.agents ? `${c.agents} ${c.agents === 1 ? 'agent' : 'agents'}` : '',
    c.lspServers ? `${c.lspServers} LSP` : '',
  ]
    .filter(Boolean)
    .join(', ');
}

export function pluginNeedsTrust(plugin: InstalledPluginView): boolean {
  return plugin.trustState === 'untrusted' || plugin.trustState === 'trust-changed';
}

export function pluginRowStatus(plugin: InstalledPluginView): {
  footer: string;
  footerTone: UiThemeToken;
  current: boolean;
} {
  if (plugin.trustState === 'trust-changed') {
    return {footer: 'Trust changed ⚠', footerTone: 'warning', current: false};
  }
  if (plugin.trustState === 'untrusted') {
    return {footer: 'Trust required ⚠', footerTone: 'warning', current: false};
  }
  if (plugin.diagnostics.length > 0) {
    return {footer: 'Error !', footerTone: 'error', current: false};
  }
  if (!plugin.enabled) {
    return {footer: 'Disabled ○', footerTone: 'dim', current: false};
  }
  return {footer: 'Enabled ✓', footerTone: 'success', current: true};
}

export function buildInstalledDetailLines(plugin: InstalledPluginView): readonly string[] {
  const lines: string[] = [];
  if (plugin.description) {
    lines.push(safeText(plugin.description));
  }
  const sha = plugin.contentHash ? plugin.contentHash.slice(0, 16) : 'invalid';
  const metaParts = [`v${safeText(plugin.version)}`, `SHA-256 ${sha}`, formatPluginSource(plugin)];
  if (plugin.grants.length > 0) {
    metaParts.push(`${plugin.grants.length} ${plugin.grants.length === 1 ? 'grant' : 'grants'}`);
  }
  if ((plugin.rollbackCount ?? 0) > 0) {
    metaParts.push(
      plugin.previousVersion
        ? `${plugin.rollbackCount} rollback (prev v${safeText(plugin.previousVersion)})`
        : `${plugin.rollbackCount} rollback`,
    );
  }
  lines.push(metaParts.join(' · '));

  if (plugin.diagnostics.length > 0) {
    lines.push(`⚠ ${safeText(plugin.diagnostics[0]!)}`);
  } else if (pluginNeedsTrust(plugin)) {
    const grantSummary = plugin.grants
      .slice(0, 2)
      .map(g => `[${g.kind}] ${safeText(g.summary)}`)
      .join(' · ');
    lines.push(
      grantSummary
        ? `Paused pending SHA-256 approval: ${grantSummary}`
        : 'Paused until you review grants and approve SHA-256 trust (Space or Enter).',
    );
  } else if (plugin.mcpServerNames && plugin.mcpServerNames.length > 0) {
    lines.push(`MCP servers: ${plugin.mcpServerNames.map(safeText).join(', ')} · Press Enter to configure`);
  }
  return lines;
}

export function buildInstalledPluginOptions(plugins: readonly InstalledPluginView[]): {
  options: OpenDialogSelectOption<string>[];
  byId: Map<string, InstalledPluginView>;
} {
  const byId = new Map<string, InstalledPluginView>();
  const options: OpenDialogSelectOption<string>[] = [];

  for (const plugin of plugins) {
    byId.set(plugin.id, plugin);
    const status = pluginRowStatus(plugin);
    const assets = formatPluginAssets(plugin);
    const description = assets ? `v${safeText(plugin.version)} · ${assets}` : `v${safeText(plugin.version)}`;
    const searchText = [
      plugin.id,
      plugin.name,
      plugin.description,
      plugin.trustState,
      plugin.enabled ? 'enabled' : 'disabled',
      formatPluginSource(plugin),
      ...(plugin.mcpServerNames ?? []),
      ...(plugin.lspServers ?? []),
      ...(plugin.tags ?? []),
    ]
      .filter(Boolean)
      .join(' ');

    options.push({
      id: `installed:${plugin.id}`,
      value: plugin.id,
      title: plugin.id,
      description,
      footer: status.footer,
      footerTone: status.footerTone,
      current: status.current,
      searchText,
      detail: buildInstalledDetailLines(plugin),
    });
  }

  return {options, byId};
}

export function formatDoctorQuickFixLabel(check: PluginDoctorCheck, plugin: InstalledPluginView): string | undefined {
  const server = check.targetServer ?? plugin.mcpServerNames?.[0];
  switch (check.quickFix) {
    case 'trust':
      return 'Approve SHA-256 trust';
    case 'mcp-env':
      return server ? `Configure MCP (${server})` : 'Configure MCP env';
    case 'mcp-auth':
      return server ? `Sign in MCP (${server})` : 'Sign in MCP';
    case 'enable':
      return 'Enable plugin';
    case 'reinstall':
      return 'Update / Reinstall';
    default:
      return undefined;
  }
}

export function doctorStatusGlyph(status: PluginDoctorCheck['status']): string {
  if (status === 'ok') return '✓';
  if (status === 'warn') return '⚠';
  return '✖';
}

export function doctorStatusTone(status: PluginDoctorCheck['status']): UiThemeToken {
  if (status === 'ok') return 'success';
  if (status === 'warn') return 'warning';
  return 'error';
}

export type PluginActionKind =
  'approve-trust' | 'configure-mcp' | 'doctor' | 'update' | 'rollback' | 'toggle-enable' | 'revoke-trust' | 'uninstall';

export function PluginActionsDialog(props: {
  plugin: InstalledPluginView;
  canOpenMcp: boolean;
  notice?: OpenDialogStatusNotice;
  busy?: boolean;
  width: number;
  embedded?: boolean;
  isActive?: boolean;
  onAction: (action: PluginActionKind) => void;
  onClose: () => void;
}) {
  const options = createMemo<OpenDialogSelectOption<PluginActionKind>[]>(() => {
    const p = props.plugin;
    const list: OpenDialogSelectOption<PluginActionKind>[] = [];

    if (p.contentHash && pluginNeedsTrust(p)) {
      list.push({
        id: 'action:approve-trust',
        value: 'approve-trust',
        title: 'Approve / Review SHA-256 Trust',
        description: `Review ${p.grants.length} grant(s) & SHA-256 ${p.contentHash.slice(0, 12)}`,
        footer: 'Required ⚠',
        footerTone: 'warning',
      });
    }

    if (props.canOpenMcp && p.mcpServerNames && p.mcpServerNames.length > 0) {
      const servers = p.mcpServerNames.map(safeText).join(', ');
      list.push({
        id: 'action:configure-mcp',
        value: 'configure-mcp',
        title: 'Configure Plugin MCP',
        description: `Open MCP vault & auth for ${servers}`,
        footer: 'MCP →',
        footerTone: 'path',
      });
    }

    list.push({
      id: 'action:doctor',
      value: 'doctor',
      title: 'Run Doctor',
      description: 'Check manifest, SHA-256 trust, hooks, MCP & LSP health',
      footer: 'Check',
    });

    list.push({
      id: 'action:update',
      value: 'update',
      title: 'Update plugin',
      description: `Fetch latest version from ${formatPluginSource(p)}`,
      footer: 'Update',
    });

    if ((p.rollbackCount ?? 0) > 0) {
      const count = p.rollbackCount ?? 0;
      list.push({
        id: 'action:rollback',
        value: 'rollback',
        title: 'Rollback version',
        description: p.previousVersion
          ? `Restore v${safeText(p.previousVersion)} (${count} snapshot${count === 1 ? '' : 's'} saved)`
          : `Choose from ${count} saved rollback snapshot${count === 1 ? '' : 's'}`,
        footer: 'History',
        footerTone: 'warning',
      });
    }

    list.push({
      id: 'action:toggle-enable',
      value: 'toggle-enable',
      title: p.enabled ? 'Disable plugin' : 'Enable plugin',
      description: p.enabled ? 'Pause skills, commands, hooks & MCP without uninstalling' : 'Re-enable this plugin',
      footer: p.enabled ? 'Disable' : 'Enable',
    });

    if (p.trustState === 'trusted') {
      list.push({
        id: 'action:revoke-trust',
        value: 'revoke-trust',
        title: 'Revoke SHA-256 Trust',
        description: 'Pause executable hooks & MCP servers until re-approved',
        footer: 'Revoke',
        footerTone: 'warning',
      });
    }

    list.push({
      id: 'action:uninstall',
      value: 'uninstall',
      title: 'Uninstall plugin',
      description: 'Permanently remove plugin files, hooks, commands & MCP entries',
      footer: 'Remove',
      footerTone: 'error',
    });

    return list;
  });

  const subtitle = () => {
    const status = pluginRowStatus(props.plugin);
    return `v${safeText(props.plugin.version)} · ${status.footer}`;
  };

  return (
    <OpenDialogSelect<PluginActionKind>
      title={props.plugin.id}
      subtitle={subtitle()}
      filterable={false}
      options={options()}
      detailLines={() => buildInstalledDetailLines(props.plugin)}
      notice={props.notice}
      selectLabel="run"
      closeLabel="esc back"
      width={props.width}
      embedded={props.embedded}
      isActive={props.isActive !== false && !props.busy}
      onSelect={opt => props.onAction(opt.value)}
      onClose={props.onClose}
    />
  );
}

export function PluginTrustConfirmDialog(props: {
  plugin: InstalledPluginView;
  error?: string;
  busy?: boolean;
  busyText?: string;
  width: number;
  embedded?: boolean;
  isActive?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const ui = useUiTheme();
  const isChanged = () => props.plugin.trustState === 'trust-changed';
  const details = createMemo<readonly string[]>(() => {
    const p = props.plugin;
    const lines: string[] = [`SHA-256: ${p.contentHash || 'missing'}`];
    if (p.trustedHash && p.trustedHash !== p.contentHash) {
      lines.push(`Previous trusted SHA-256: ${p.trustedHash}`);
    }
    lines.push(`Source: ${formatPluginSource(p)}`);
    if (p.grants.length > 0) {
      lines.push(`Executable grants (${p.grants.length}):`);
      for (const grant of p.grants.slice(0, 8)) {
        lines.push(`  • [${grant.kind}] ${safeText(grant.summary)}`);
      }
      if (p.grants.length > 8) {
        lines.push(`  … +${p.grants.length - 8} more grant(s)`);
      }
    } else {
      lines.push('Executable grants: plugin manifest requires explicit SHA-256 approval');
    }
    for (const diag of p.diagnostics.slice(0, 2)) {
      lines.push(`⚠ ${safeText(diag)}`);
    }
    return lines;
  });

  return (
    <OpenDialogConfirm
      title="Approve SHA-256 Trust"
      subtitle={`${safeText(props.plugin.id)} v${safeText(props.plugin.version)}`}
      message={
        isChanged()
          ? 'Plugin files changed on disk since previous approval. Review the updated SHA-256 hash and execution grants before re-enabling executables.'
          : 'This plugin declares executable hooks, MCP servers, or LSP servers. They remain paused until you review the grants below and explicitly approve this SHA-256 hash.'
      }
      details={details()}
      confirmLabel="Approve Trust"
      cancelLabel="Keep Paused"
      confirmTone="warning"
      defaultFocus="confirm"
      busy={props.busy}
      busyText={props.busyText ?? 'Approving SHA-256 trust…'}
      width={props.width}
      embedded={props.embedded}
      isActive={props.isActive}
      onConfirm={props.onConfirm}
      onCancel={props.onCancel}
    >
      <Show when={props.error}>
        {err => (
          <For each={wrapText(safeText(err()), Math.max(16, props.width - 8))}>
            {line => <Text color={ui.color('error')}>{line}</Text>}
          </For>
        )}
      </Show>
    </OpenDialogConfirm>
  );
}

export function PluginDoctorDialog(props: {
  plugin: InstalledPluginView;
  report: PluginDoctorReport;
  notice?: OpenDialogStatusNotice;
  busy?: boolean;
  width: number;
  embedded?: boolean;
  isActive?: boolean;
  onQuickFix: (check: PluginDoctorCheck) => void;
  onRerun: () => void;
  onClose: () => void;
}) {
  const issueCount = createMemo(() => props.report.checks.filter(c => c.status !== 'ok').length);

  const summary = createMemo(() => {
    const issues = issueCount();
    if (issues === 0) {
      return `All ${props.report.checks.length} health checks passed for ${safeText(props.plugin.id)} v${safeText(props.plugin.version)}.`;
    }
    return `${issues} ${issues === 1 ? 'issue' : 'issues'} detected for ${safeText(props.plugin.id)} v${safeText(props.plugin.version)} (${props.report.status}).`;
  });

  const summaryTone = (): UiThemeToken =>
    props.report.status === 'healthy' ? 'success' : props.report.status === 'warning' ? 'warning' : 'error';

  const quickFixEntries = createMemo(() => {
    const out: Array<{check: PluginDoctorCheck; label: string; chord: string}> = [];
    const seen = new Set<string>();
    for (const check of props.report.checks) {
      if (!check.quickFix) continue;
      const label = formatDoctorQuickFixLabel(check, props.plugin);
      if (!label) continue;
      const key = `${check.quickFix}:${check.targetServer ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const chord = out.length === 0 ? 'ctrl+f' : `alt+${out.length + 1}`;
      out.push({check, label, chord});
    }
    return out;
  });

  const lines = createMemo<readonly OpenDialogErrorLine[]>(() => {
    const out: OpenDialogErrorLine[] = [];
    const fixByKey = new Map(
      quickFixEntries().map(entry => [`${entry.check.quickFix}:${entry.check.targetServer ?? ''}`, entry]),
    );
    if (props.notice?.text) {
      const tone: UiThemeToken =
        props.notice.tone === 'error'
          ? 'error'
          : props.notice.tone === 'warning'
            ? 'warning'
            : props.notice.tone === 'success'
              ? 'success'
              : 'accent';
      out.push({text: `${props.notice.busy ? '… ' : ''}${safeText(props.notice.text)}`, tone, bold: true});
      out.push({text: ''});
    }
    for (const check of props.report.checks) {
      out.push({
        text: `${doctorStatusGlyph(check.status)} [${check.kind}] ${safeText(check.summary)}`,
        tone: doctorStatusTone(check.status),
        bold: check.status !== 'ok',
      });
      if (check.detail) {
        out.push({text: `   ${safeText(check.detail)}`});
      }
      if (check.quickFix) {
        const entry = fixByKey.get(`${check.quickFix}:${check.targetServer ?? ''}`);
        if (entry) {
          out.push({text: `   → Quick-fix ready in footer (${entry.chord})`, tone: 'accent'});
        }
      }
    }
    if (props.report.checks.length === 0) {
      out.push({text: 'No diagnostic checks reported.'});
    }
    return out;
  });

  const actions = createMemo<readonly OpenDialogErrorAction[]>(() => {
    const list: OpenDialogErrorAction[] = quickFixEntries().map(entry => ({
      id: `fix:${entry.check.id}`,
      title: entry.label,
      keybind: entry.chord,
      chord: entry.chord,
      tone: entry.check.status === 'error' ? 'error' : 'accent',
      disabled: Boolean(props.busy),
      onTrigger: () => props.onQuickFix(entry.check),
    }));
    list.push({
      id: 'rerun',
      title: 're-run',
      keybind: 'ctrl+r',
      chord: 'ctrl+r',
      disabled: Boolean(props.busy),
      onTrigger: props.onRerun,
    });
    return list;
  });

  return (
    <OpenDialogErrorDetails
      title={`Doctor · ${safeText(props.plugin.id)}`}
      subtitle={`Status: ${props.report.status} (${props.report.checks.length} checks)`}
      summary={summary()}
      summaryTone={summaryTone()}
      lines={lines()}
      actions={actions()}
      width={props.width}
      embedded={props.embedded}
      isActive={props.isActive !== false && !props.busy}
      onClose={props.onClose}
    />
  );
}

export function PluginRollbackDialog(props: {
  plugin: InstalledPluginView;
  notice?: OpenDialogStatusNotice;
  busy?: boolean;
  width: number;
  embedded?: boolean;
  isActive?: boolean;
  onRollback: () => void;
  onClose: () => void;
}) {
  const count = () => Math.max(0, Math.min(5, props.plugin.rollbackCount ?? 0));

  const options = createMemo<OpenDialogSelectOption<string>[]>(() => {
    const total = count();
    if (total === 0) return [];
    const list: OpenDialogSelectOption<string>[] = [
      {
        id: 'rollback:latest',
        value: 'latest',
        title: props.plugin.previousVersion
          ? `v${safeText(props.plugin.previousVersion)} (latest snapshot)`
          : 'Latest saved snapshot',
        description: `Restore previous version from v${safeText(props.plugin.version)} (1 of ${total} saved)`,
        footer: 'Restore',
        footerTone: 'warning',
      },
    ];
    for (let i = 2; i <= total; i++) {
      list.push({
        id: `rollback:slot-${i}`,
        value: `slot-${i}`,
        title: `History snapshot #${i}`,
        description: 'Restore latest snapshot first to step further back in history',
        footer: 'Earlier',
        disabled: true,
      });
    }
    return list;
  });

  return (
    <OpenDialogSelect
      title={`Rollback · ${safeText(props.plugin.id)}`}
      subtitle={`Current v${safeText(props.plugin.version)} · ${count()} snapshot${count() === 1 ? '' : 's'} saved`}
      filterable={false}
      options={options()}
      emptyText="No rollback history snapshots available for this plugin."
      detailLines={() => [
        'Cosmew retains up to 5 rollback snapshots per installed plugin.',
        'If rolled-back executables differ from your approved SHA-256 hash, Cosmew prompts for re-approval.',
      ]}
      notice={props.notice}
      selectLabel="restore"
      closeLabel="esc back"
      width={props.width}
      embedded={props.embedded}
      isActive={props.isActive !== false && !props.busy}
      onSelect={opt => {
        if (opt.value === 'latest') props.onRollback();
      }}
      onClose={props.onClose}
    />
  );
}

export function PluginInstallPromptDialog(props: {
  initialValue?: string;
  error?: string;
  busy?: boolean;
  busyText?: string;
  width: number;
  embedded?: boolean;
  isActive?: boolean;
  onChange?: (value: string) => void;
  onConfirm: (spec: string) => void;
  onCancel: () => void;
}) {
  return (
    <OpenDialogPrompt
      title="Install Plugin"
      subtitle="Catalog · GitHub · npm · Git URL · Local path"
      description={[
        'Install from plugin@marketplace, owner/repo, npm:<pkg>[@version], HTTPS Git URL, or local directory path.',
        'Security: hooks & MCP servers stay paused after install until you review grants and approve SHA-256 trust.',
      ]}
      placeholder="owner/repo, npm:pkg, plugin@claude-plugins-official, Git URL, or /path"
      initialValue={props.initialValue}
      submitLabel="Install"
      error={props.error}
      busy={props.busy}
      busyText={props.busyText ?? 'Installing plugin…'}
      width={props.width}
      embedded={props.embedded}
      isActive={props.isActive}
      onChange={props.onChange}
      onConfirm={props.onConfirm}
      onCancel={props.onCancel}
    />
  );
}

export function PluginUninstallConfirmDialog(props: {
  plugin: InstalledPluginView;
  error?: string;
  busy?: boolean;
  busyText?: string;
  width: number;
  embedded?: boolean;
  isActive?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const ui = useUiTheme();
  const details = createMemo<readonly string[]>(() => {
    const p = props.plugin;
    const lines: string[] = [
      `Source: ${formatPluginSource(p)}`,
      `SHA-256: ${p.contentHash ? p.contentHash.slice(0, 16) : 'invalid'}`,
    ];
    const assets = formatPluginAssets(p);
    if (assets) lines.push(`Provides: ${assets}`);
    for (const grant of p.grants.slice(0, 4)) {
      lines.push(`  • [${grant.kind}] ${safeText(grant.summary)}`);
    }
    for (const diag of p.diagnostics.slice(0, 2)) {
      lines.push(`⚠ ${safeText(diag)}`);
    }
    return lines;
  });

  return (
    <OpenDialogConfirm
      title={`Uninstall ${safeText(props.plugin.id)}?`}
      subtitle={`v${safeText(props.plugin.version)}`}
      message={`Remove plugin files, registered hooks, commands, agents, and MCP server entries for ${safeText(props.plugin.id)}.`}
      details={details()}
      confirmLabel="Uninstall"
      cancelLabel="Cancel"
      confirmTone="error"
      defaultFocus="cancel"
      busy={props.busy}
      busyText={props.busyText ?? 'Uninstalling plugin…'}
      width={props.width}
      embedded={props.embedded}
      isActive={props.isActive}
      onConfirm={props.onConfirm}
      onCancel={props.onCancel}
    >
      <Show when={props.error}>
        {err => (
          <For each={wrapText(safeText(err()), Math.max(16, props.width - 8))}>
            {line => <Text color={ui.color('error')}>{line}</Text>}
          </For>
        )}
      </Show>
    </OpenDialogConfirm>
  );
}

/** Backwards-compatible wrapper using OpenDialogConfirm so external test imports keep compiling cleanly. */
export function PluginUninstallConfirmView(props: {
  plugin: InstalledPluginView;
  width: number;
  availableRows?: number;
  showFooter?: boolean;
  cursor?: number;
  feedback?: PluginFeedback | null;
  busy?: boolean;
  cancelling?: boolean;
  onBack?: () => void;
  onCancel?: () => void;
  onConfirm?: () => void;
  onCursorChange?: (index: number) => void;
}) {
  const handleCancel = () => {
    if (props.onBack) props.onBack();
    else props.onCancel?.();
  };
  return (
    <PluginUninstallConfirmDialog
      plugin={props.plugin}
      error={props.feedback?.tone === 'error' ? props.feedback.text : undefined}
      busy={props.busy}
      busyText={props.cancelling ? 'Cancelling…' : 'Uninstalling plugin…'}
      width={props.width}
      onConfirm={() => props.onConfirm?.()}
      onCancel={handleCancel}
    />
  );
}
