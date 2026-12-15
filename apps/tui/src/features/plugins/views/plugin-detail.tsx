/** @jsxImportSource @opentui/solid */
import {createMemo, For, Show} from 'solid-js';
import type {InstalledPluginView} from '@cosmew/contracts';
import {useTranslateText} from '../../../contexts/ui-language';
import {OpenDialogConfirm} from '../../../ui/dialog/open-dialog-confirm';
import {OpenDialogPrompt} from '../../../ui/dialog/open-dialog-prompt';
import {Text} from '../../../ui/primitives/primitives';
import {safeText, wrapText} from '../../../ui/primitives/text-line';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {formatPluginAssets, formatPluginSource} from '../model/detail-model';
import type {PluginFeedback} from '../types';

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
