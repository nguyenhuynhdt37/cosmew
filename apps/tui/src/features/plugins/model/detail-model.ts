import type {InstalledPluginView, PluginDoctorCheck} from '@cosmew/contracts';
import {englishPluginText, type PluginTranslate} from '../presentation';
import {safeText} from '../../../ui/primitives/text-layout';
import type {OpenDialogSelectOption} from '../../../ui/dialog/open-dialog-select/types';
import type {UiThemeToken} from '../../../ui/tokens/ui-theme';

export function formatPluginSource(
  plugin: InstalledPluginView,
  translate: PluginTranslate = englishPluginText,
): string {
  const src = plugin.source;
  if (!src) return translate('local', 'cục bộ');
  if (src.kind === 'marketplace') return `${safeText(src.pluginName)}@${safeText(src.marketplace)}`;
  if (src.kind === 'npm') return `npm:${safeText(src.packageName)}@${safeText(src.version)}`;
  if (src.kind === 'git') return src.url ? safeText(src.url) : 'git';
  return src.path ? safeText(src.path) : translate('local', 'cục bộ');
}

export function formatPluginAssets(
  plugin: InstalledPluginView,
  translate: PluginTranslate = englishPluginText,
): string {
  const c = plugin.counts;
  return [
    c.mcpServers ? `${c.mcpServers} MCP` : '',
    c.hooks ? translate(`${c.hooks} ${c.hooks === 1 ? 'hook' : 'hooks'}`, `${c.hooks} hook`) : '',
    c.skills ? translate(`${c.skills} ${c.skills === 1 ? 'skill' : 'skills'}`, `${c.skills} kỹ năng`) : '',
    c.commands ? translate(`${c.commands} ${c.commands === 1 ? 'cmd' : 'cmds'}`, `${c.commands} lệnh`) : '',
    c.agents ? translate(`${c.agents} ${c.agents === 1 ? 'agent' : 'agents'}`, `${c.agents} tác nhân`) : '',
    c.lspServers ? `${c.lspServers} LSP` : '',
  ]
    .filter(Boolean)
    .join(', ');
}

export function pluginNeedsTrust(plugin: InstalledPluginView): boolean {
  return plugin.trustState === 'untrusted' || plugin.trustState === 'trust-changed';
}

export function pluginRowStatus(
  plugin: InstalledPluginView,
  translate: PluginTranslate = englishPluginText,
): {
  footer: string;
  footerTone: UiThemeToken;
  current: boolean;
} {
  if (plugin.trustState === 'trust-changed') {
    return {footer: translate('Trust changed ⚠', 'Mã tin cậy đã đổi ⚠'), footerTone: 'warning', current: false};
  }
  if (plugin.trustState === 'untrusted') {
    return {footer: translate('Trust required ⚠', 'Cần phê duyệt ⚠'), footerTone: 'warning', current: false};
  }
  if (plugin.diagnostics.length > 0) {
    return {footer: translate('Error !', 'Lỗi !'), footerTone: 'error', current: false};
  }
  if (!plugin.enabled) {
    return {footer: translate('Disabled ○', 'Đã tắt ○'), footerTone: 'dim', current: false};
  }
  return {footer: translate('Enabled ✓', 'Đã bật ✓'), footerTone: 'success', current: true};
}

export function buildInstalledDetailLines(
  plugin: InstalledPluginView,
  translate: PluginTranslate = englishPluginText,
): readonly string[] {
  const lines: string[] = [];
  if (plugin.description) {
    lines.push(safeText(plugin.description));
  }
  const sha = plugin.contentHash ? plugin.contentHash.slice(0, 16) : translate('invalid', 'không hợp lệ');
  const metaParts = [`v${safeText(plugin.version)}`, `SHA-256 ${sha}`, formatPluginSource(plugin, translate)];
  if (plugin.grants.length > 0) {
    metaParts.push(
      translate(
        `${plugin.grants.length} ${plugin.grants.length === 1 ? 'grant' : 'grants'}`,
        `${plugin.grants.length} quyền`,
      ),
    );
  }
  if ((plugin.rollbackCount ?? 0) > 0) {
    metaParts.push(
      plugin.previousVersion
        ? translate(
            `${plugin.rollbackCount} rollback (prev v${safeText(plugin.previousVersion)})`,
            `${plugin.rollbackCount} bản lưu (trước đó v${safeText(plugin.previousVersion)})`,
          )
        : translate(`${plugin.rollbackCount} rollback`, `${plugin.rollbackCount} bản lưu`),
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
        ? translate(
            `Paused pending SHA-256 approval: ${grantSummary}`,
            `Tạm dừng chờ phê duyệt mã SHA-256: ${grantSummary}`,
          )
        : translate(
            'Paused until you review grants and approve SHA-256 trust (Space or Enter).',
            'Đang tạm dừng. Nhấn Space hoặc Enter để xem quyền và phê duyệt mã SHA-256.',
          ),
    );
  } else if (plugin.mcpServerNames && plugin.mcpServerNames.length > 0) {
    lines.push(
      translate(
        `MCP servers: ${plugin.mcpServerNames.map(safeText).join(', ')} · Press Enter to configure`,
        `Máy chủ MCP: ${plugin.mcpServerNames.map(safeText).join(', ')} · Enter cấu hình`,
      ),
    );
  }
  return lines;
}

export function buildInstalledPluginOptions(
  plugins: readonly InstalledPluginView[],
  translate: PluginTranslate = englishPluginText,
): {
  options: OpenDialogSelectOption<string>[];
  byId: Map<string, InstalledPluginView>;
} {
  const byId = new Map<string, InstalledPluginView>();
  const options: OpenDialogSelectOption<string>[] = [];

  for (const plugin of plugins) {
    byId.set(plugin.id, plugin);
    const status = pluginRowStatus(plugin, translate);
    const assets = formatPluginAssets(plugin, translate);
    const description = assets ? `v${safeText(plugin.version)} · ${assets}` : `v${safeText(plugin.version)}`;
    const searchText = [
      plugin.id,
      plugin.name,
      plugin.description,
      plugin.trustState,
      plugin.enabled ? 'enabled' : 'disabled',
      formatPluginSource(plugin, translate),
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
      detail: buildInstalledDetailLines(plugin, translate),
    });
  }

  return {options, byId};
}

export function formatDoctorQuickFixLabel(
  check: PluginDoctorCheck,
  plugin: InstalledPluginView,
  translate: PluginTranslate = englishPluginText,
): string | undefined {
  const server = check.targetServer ?? plugin.mcpServerNames?.[0];
  switch (check.quickFix) {
    case 'trust':
      return translate('Approve SHA-256 trust', 'Phê duyệt mã SHA-256');
    case 'mcp-env':
      return server
        ? translate(`Configure MCP (${server})`, `Cấu hình MCP (${server})`)
        : translate('Configure MCP env', 'Cấu hình biến môi trường MCP');
    case 'mcp-auth':
      return server
        ? translate(`Sign in MCP (${server})`, `Đăng nhập MCP (${server})`)
        : translate('Sign in MCP', 'Đăng nhập MCP');
    case 'enable':
      return translate('Enable plugin', 'Bật plugin');
    case 'reinstall':
      return translate('Update / Reinstall', 'Cập nhật / Cài lại');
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
