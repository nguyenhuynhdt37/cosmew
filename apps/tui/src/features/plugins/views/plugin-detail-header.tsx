/** @jsxImportSource @opentui/solid */
import {createMemo} from 'solid-js';
import type {InstalledPluginView} from '@cosmew/contracts';
import {useTranslateText} from '../../../contexts/ui-language';
import {OpenDialogSelect} from '../../../ui/dialog/open-dialog-select/main';
import {safeText} from '../../../ui/primitives/text-line';
import type {OpenDialogSelectOption} from '../../../ui/dialog/open-dialog-select/types';
import type {OpenDialogStatusNotice} from '../../../ui/dialog/open-dialog';
import {buildInstalledDetailLines, formatPluginSource, pluginNeedsTrust, pluginRowStatus} from '../model/detail-model';
import type {PluginActionKind} from '../types';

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
