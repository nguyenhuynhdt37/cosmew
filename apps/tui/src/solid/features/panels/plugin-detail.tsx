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
import {formatPluginDoctorCheck} from '../../../core/features/plugins/doctor-copy';
import {useTranslateText, useUiLanguage} from '../../contexts/ui-language';
import {englishPluginText, pluginDoctorStatus, type PluginTranslate} from '../../../core/features/plugins/presentation';

export type PluginFeedback = OpenDialogStatusNotice;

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
  const translate = useTranslateText();
  const options = createMemo<OpenDialogSelectOption<PluginActionKind>[]>(() => {
    const p = props.plugin;
    const list: OpenDialogSelectOption<PluginActionKind>[] = [];

    if (p.contentHash && pluginNeedsTrust(p)) {
      list.push({
        id: 'action:approve-trust',
        value: 'approve-trust',
        title: translate('Approve / Review SHA-256 Trust', 'Xem và phê duyệt mã SHA-256'),
        description: translate(
          `Review ${p.grants.length} grant(s) & SHA-256 ${p.contentHash.slice(0, 12)}`,
          `Xem ${p.grants.length} quyền và mã SHA-256 ${p.contentHash.slice(0, 12)}`,
        ),
        footer: translate('Required ⚠', 'Bắt buộc ⚠'),
        footerTone: 'warning',
      });
    }

    if (props.canOpenMcp && p.mcpServerNames && p.mcpServerNames.length > 0) {
      const servers = p.mcpServerNames.map(safeText).join(', ');
      list.push({
        id: 'action:configure-mcp',
        value: 'configure-mcp',
        title: translate('Configure Plugin MCP', 'Cấu hình MCP cho plugin'),
        description: translate(`Open MCP vault & auth for ${servers}`, `Mở kho khóa và xác thực MCP cho ${servers}`),
        footer: 'MCP →',
        footerTone: 'path',
      });
    }

    list.push({
      id: 'action:doctor',
      value: 'doctor',
      title: translate('Run Doctor', 'Chẩn đoán'),
      description: translate(
        'Check manifest, SHA-256 trust, hooks, MCP & LSP health',
        'Kiểm tra manifest, mã tin cậy SHA-256, hook, MCP và LSP',
      ),
      footer: translate('Check', 'Kiểm tra'),
    });

    list.push({
      id: 'action:update',
      value: 'update',
      title: translate('Update plugin', 'Cập nhật plugin'),
      description: translate(
        `Fetch latest version from ${formatPluginSource(p, translate)}`,
        `Tải phiên bản mới nhất từ ${formatPluginSource(p, translate)}`,
      ),
      footer: translate('Update', 'Cập nhật'),
    });

    if ((p.rollbackCount ?? 0) > 0) {
      const count = p.rollbackCount ?? 0;
      list.push({
        id: 'action:rollback',
        value: 'rollback',
        title: translate('Rollback version', 'Khôi phục phiên bản'),
        description: p.previousVersion
          ? translate(
              `Restore v${safeText(p.previousVersion)} (${count} snapshot${count === 1 ? '' : 's'} saved)`,
              `Khôi phục v${safeText(p.previousVersion)} (${count} bản lưu)`,
            )
          : translate(
              `Choose from ${count} saved rollback snapshot${count === 1 ? '' : 's'}`,
              `Chọn từ ${count} bản lưu để khôi phục`,
            ),
        footer: translate('History', 'Lịch sử'),
        footerTone: 'warning',
      });
    }

    list.push({
      id: 'action:toggle-enable',
      value: 'toggle-enable',
      title: p.enabled ? translate('Disable plugin', 'Tắt plugin') : translate('Enable plugin', 'Bật plugin'),
      description: p.enabled
        ? translate(
            'Pause skills, commands, hooks & MCP without uninstalling',
            'Tạm dừng kỹ năng, lệnh, hook và MCP nhưng vẫn giữ plugin đã cài',
          )
        : translate('Re-enable this plugin', 'Bật lại plugin này'),
      footer: p.enabled ? translate('Disable', 'Tắt') : translate('Enable', 'Bật'),
    });

    if (p.trustState === 'trusted') {
      list.push({
        id: 'action:revoke-trust',
        value: 'revoke-trust',
        title: translate('Revoke SHA-256 Trust', 'Thu hồi phê duyệt mã SHA-256'),
        description: translate(
          'Pause executable hooks & MCP servers until re-approved',
          'Tạm dừng hook và máy chủ MCP có thể thực thi cho đến khi được phê duyệt lại',
        ),
        footer: translate('Revoke', 'Thu hồi'),
        footerTone: 'warning',
      });
    }

    list.push({
      id: 'action:uninstall',
      value: 'uninstall',
      title: translate('Uninstall plugin', 'Gỡ plugin'),
      description: translate(
        'Permanently remove plugin files, hooks, commands & MCP entries',
        'Xóa tệp plugin, hook, lệnh và mục MCP',
      ),
      footer: translate('Remove', 'Gỡ'),
      footerTone: 'error',
    });

    return list;
  });

  const subtitle = () => {
    const status = pluginRowStatus(props.plugin, translate);
    return `v${safeText(props.plugin.version)} · ${status.footer}`;
  };

  return (
    <OpenDialogSelect<PluginActionKind>
      title={props.plugin.id}
      subtitle={subtitle()}
      filterable={false}
      options={options()}
      detailLines={() => buildInstalledDetailLines(props.plugin, translate)}
      notice={props.notice}
      selectLabel={translate('run', 'chạy')}
      closeLabel={translate('esc back', 'esc quay lại')}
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
  const translate = useTranslateText();
  const ui = useUiTheme();
  const isChanged = () => props.plugin.trustState === 'trust-changed';
  const details = createMemo<readonly string[]>(() => {
    const p = props.plugin;
    const lines: string[] = [`SHA-256: ${p.contentHash || translate('missing', 'chưa có')}`];
    if (p.trustedHash && p.trustedHash !== p.contentHash) {
      lines.push(
        translate(`Previous trusted SHA-256: ${p.trustedHash}`, `Mã SHA-256 đã duyệt trước đó: ${p.trustedHash}`),
      );
    }
    lines.push(translate(`Source: ${formatPluginSource(p, translate)}`, `Nguồn: ${formatPluginSource(p, translate)}`));
    if (p.grants.length > 0) {
      lines.push(translate(`Executable grants (${p.grants.length}):`, `Quyền thực thi (${p.grants.length}):`));
      for (const grant of p.grants.slice(0, 8)) {
        lines.push(`  • [${grant.kind}] ${safeText(grant.summary)}`);
      }
      if (p.grants.length > 8) {
        lines.push(translate(`  … +${p.grants.length - 8} more grant(s)`, `  … thêm ${p.grants.length - 8} quyền`));
      }
    } else {
      lines.push(
        translate(
          'Executable grants: plugin manifest requires explicit SHA-256 approval',
          'Quyền thực thi: manifest plugin yêu cầu phê duyệt mã SHA-256',
        ),
      );
    }
    for (const diag of p.diagnostics.slice(0, 2)) {
      lines.push(`⚠ ${safeText(diag)}`);
    }
    return lines;
  });

  return (
    <OpenDialogConfirm
      title={translate('Approve SHA-256 Trust', 'Phê duyệt mã SHA-256')}
      subtitle={`${safeText(props.plugin.id)} v${safeText(props.plugin.version)}`}
      message={
        isChanged()
          ? translate(
              'Plugin files changed on disk since previous approval. Review the updated SHA-256 hash and execution grants before re-enabling executables.',
              'Các tệp plugin đã đổi kể từ lần phê duyệt trước. Hãy xem mã SHA-256 mới và các quyền trước khi bật lại phần có thể thực thi.',
            )
          : translate(
              'This plugin declares executable hooks, MCP servers, or LSP servers. They remain paused until you review the grants below and explicitly approve this SHA-256 hash.',
              'Plugin này khai báo hook, máy chủ MCP hoặc LSP có thể thực thi. Chúng tạm dừng cho đến khi bạn xem các quyền bên dưới và phê duyệt mã SHA-256 này.',
            )
      }
      details={details()}
      confirmLabel={translate('Approve Trust', 'Phê duyệt')}
      cancelLabel={translate('Keep Paused', 'Giữ tạm dừng')}
      confirmTone="warning"
      defaultFocus="cancel"
      busy={props.busy}
      busyText={props.busyText ?? translate('Approving SHA-256 trust…', 'Đang phê duyệt mã SHA-256…')}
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
  const translate = useTranslateText();
  const {language} = useUiLanguage();
  const issueCount = createMemo(() => props.report.checks.filter(c => c.status !== 'ok').length);

  const summary = createMemo(() => {
    const issues = issueCount();
    if (issues === 0) {
      return translate(
        `All ${props.report.checks.length} health checks passed for ${safeText(props.plugin.id)} v${safeText(props.plugin.version)}.`,
        `${safeText(props.plugin.id)} v${safeText(props.plugin.version)} đạt cả ${props.report.checks.length} mục kiểm tra.`,
      );
    }
    return translate(
      `${issues} ${issues === 1 ? 'issue' : 'issues'} detected for ${safeText(props.plugin.id)} v${safeText(props.plugin.version)} (${props.report.status}).`,
      `Phát hiện ${issues} vấn đề với ${safeText(props.plugin.id)} v${safeText(props.plugin.version)} (${pluginDoctorStatus(props.report.status, translate)}).`,
    );
  });

  const summaryTone = (): UiThemeToken =>
    props.report.status === 'healthy' ? 'success' : props.report.status === 'warning' ? 'warning' : 'error';

  const quickFixEntries = createMemo(() => {
    const out: Array<{check: PluginDoctorCheck; label: string; chord: string}> = [];
    const seen = new Set<string>();
    for (const check of props.report.checks) {
      if (!check.quickFix) continue;
      const label = formatDoctorQuickFixLabel(check, props.plugin, translate);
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
        text: `${doctorStatusGlyph(check.status)} [${check.kind}] ${safeText(formatPluginDoctorCheck(check, language()))}`,
        tone: doctorStatusTone(check.status),
        bold: check.status !== 'ok',
      });
      if (check.detail) {
        out.push({text: `   ${safeText(check.detail)}`});
      }
      if (check.quickFix) {
        const entry = fixByKey.get(`${check.quickFix}:${check.targetServer ?? ''}`);
        if (entry) {
          out.push({
            text: translate(
              `   → Quick-fix ready in footer (${entry.chord})`,
              `   → Có thao tác sửa nhanh ở cuối (${entry.chord})`,
            ),
            tone: 'accent',
          });
        }
      }
    }
    if (props.report.checks.length === 0) {
      out.push({text: translate('No diagnostic checks reported.', 'Không có kết quả kiểm tra chẩn đoán.')});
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
      title: translate('re-run', 'kiểm tra lại'),
      keybind: 'ctrl+r',
      chord: 'ctrl+r',
      disabled: Boolean(props.busy),
      onTrigger: props.onRerun,
    });
    return list;
  });

  return (
    <OpenDialogErrorDetails
      title={translate(`Doctor · ${safeText(props.plugin.id)}`, `Chẩn đoán · ${safeText(props.plugin.id)}`)}
      subtitle={translate(
        `Status: ${props.report.status} (${props.report.checks.length} checks)`,
        `Trạng thái: ${pluginDoctorStatus(props.report.status, translate)} (${props.report.checks.length} mục kiểm tra)`,
      )}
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
  const translate = useTranslateText();
  const count = () => Math.max(0, Math.min(5, props.plugin.rollbackCount ?? 0));

  const options = createMemo<OpenDialogSelectOption<string>[]>(() => {
    const total = count();
    if (total === 0) return [];
    const list: OpenDialogSelectOption<string>[] = [
      {
        id: 'rollback:latest',
        value: 'latest',
        title: props.plugin.previousVersion
          ? translate(
              `v${safeText(props.plugin.previousVersion)} (latest snapshot)`,
              `v${safeText(props.plugin.previousVersion)} (bản lưu gần nhất)`,
            )
          : translate('Latest saved snapshot', 'Bản lưu gần nhất'),
        description: translate(
          `Restore previous version from v${safeText(props.plugin.version)} (1 of ${total} saved)`,
          `Khôi phục phiên bản trước từ v${safeText(props.plugin.version)} (1 trong ${total} bản lưu)`,
        ),
        footer: translate('Restore', 'Khôi phục'),
        footerTone: 'warning',
      },
    ];
    for (let i = 2; i <= total; i++) {
      list.push({
        id: `rollback:slot-${i}`,
        value: `slot-${i}`,
        title: translate(`History snapshot #${i}`, `Bản lưu số ${i}`),
        description: translate(
          'Restore latest snapshot first to step further back in history',
          'Khôi phục bản mới nhất trước để lùi sâu hơn trong lịch sử',
        ),
        footer: translate('Earlier', 'Trước đó'),
        disabled: true,
      });
    }
    return list;
  });

  return (
    <OpenDialogSelect
      title={translate(`Rollback · ${safeText(props.plugin.id)}`, `Khôi phục · ${safeText(props.plugin.id)}`)}
      subtitle={translate(
        `Current v${safeText(props.plugin.version)} · ${count()} snapshot${count() === 1 ? '' : 's'} saved`,
        `Hiện tại v${safeText(props.plugin.version)} · ${count()} bản lưu`,
      )}
      filterable={false}
      options={options()}
      emptyText={translate(
        'No rollback history snapshots available for this plugin.',
        'Plugin này chưa có bản lưu để khôi phục.',
      )}
      detailLines={() => [
        translate(
          'Cosmew retains up to 5 rollback snapshots per installed plugin.',
          'Cosmew giữ tối đa 5 bản lưu cho mỗi plugin đã cài.',
        ),
        translate(
          'If rolled-back executables differ from your approved SHA-256 hash, Cosmew prompts for re-approval.',
          'Nếu mã SHA-256 của phần có thể thực thi khác mã đã phê duyệt, Cosmew sẽ hỏi lại.',
        ),
      ]}
      notice={props.notice}
      selectLabel={translate('restore', 'khôi phục')}
      closeLabel={translate('esc back', 'esc quay lại')}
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
  const translate = useTranslateText();
  return (
    <OpenDialogPrompt
      title={translate('Install Plugin', 'Cài plugin')}
      subtitle={translate(
        'Catalog · GitHub · npm · Git URL · Local path',
        'Danh mục · GitHub · npm · URL Git · Đường dẫn cục bộ',
      )}
      description={[
        translate(
          'Install from plugin@marketplace, owner/repo, npm:<pkg>[@version], HTTPS Git URL, or local directory path.',
          'Cài từ plugin@marketplace, owner/repo, npm:<pkg>[@version], URL Git HTTPS hoặc thư mục cục bộ.',
        ),
        translate(
          'Security: hooks & MCP servers stay paused after install until you review grants and approve SHA-256 trust.',
          'Sau khi cài, hook và máy chủ MCP tạm dừng cho đến khi bạn xem quyền và phê duyệt mã SHA-256.',
        ),
      ]}
      placeholder={translate(
        'owner/repo, npm:pkg, plugin@claude-plugins-official, Git URL, or /path',
        'owner/repo, npm:pkg, plugin@claude-plugins-official, URL Git hoặc /path',
      )}
      initialValue={props.initialValue}
      submitLabel={translate('Install', 'Cài')}
      error={props.error}
      busy={props.busy}
      busyText={props.busyText ?? translate('Installing plugin…', 'Đang cài plugin…')}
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
  const translate = useTranslateText();
  const ui = useUiTheme();
  const details = createMemo<readonly string[]>(() => {
    const p = props.plugin;
    const lines: string[] = [
      translate(`Source: ${formatPluginSource(p, translate)}`, `Nguồn: ${formatPluginSource(p, translate)}`),
      `SHA-256: ${p.contentHash ? p.contentHash.slice(0, 16) : translate('invalid', 'không hợp lệ')}`,
    ];
    const assets = formatPluginAssets(p, translate);
    if (assets) lines.push(translate(`Provides: ${assets}`, `Thành phần: ${assets}`));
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
      title={translate(`Uninstall ${safeText(props.plugin.id)}?`, `Gỡ ${safeText(props.plugin.id)}?`)}
      subtitle={`v${safeText(props.plugin.version)}`}
      message={translate(
        `Remove plugin files, registered hooks, commands, agents, and MCP server entries for ${safeText(props.plugin.id)}.`,
        `Xóa tệp plugin, hook đã đăng ký, lệnh, tác nhân và mục máy chủ MCP của ${safeText(props.plugin.id)}.`,
      )}
      details={details()}
      confirmLabel={translate('Uninstall', 'Gỡ')}
      cancelLabel={translate('Cancel', 'Hủy')}
      confirmTone="error"
      defaultFocus="cancel"
      busy={props.busy}
      busyText={props.busyText ?? translate('Uninstalling plugin…', 'Đang gỡ plugin…')}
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
  const translate = useTranslateText();
  const handleCancel = () => {
    if (props.onBack) props.onBack();
    else props.onCancel?.();
  };
  return (
    <PluginUninstallConfirmDialog
      plugin={props.plugin}
      error={props.feedback?.tone === 'error' ? props.feedback.text : undefined}
      busy={props.busy}
      busyText={
        props.cancelling ? translate('Cancelling…', 'Đang hủy…') : translate('Uninstalling plugin…', 'Đang gỡ plugin…')
      }
      width={props.width}
      onConfirm={() => props.onConfirm?.()}
      onCancel={handleCancel}
    />
  );
}
