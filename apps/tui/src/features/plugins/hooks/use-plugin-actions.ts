import type {InstalledPluginView, PluginDoctorCheck, PluginManagementResult} from '@cosmew/contracts';
import {formatPluginResult} from '../presentation';
import {pluginNeedsTrust} from '../model/detail-model';
import {usePluginTabKeybinds} from '../keybindings';
import type {PluginActionKind, PluginsDialogProps} from '../types';
import {createCatalogActions} from './use-catalog-actions';
import type {PluginsController} from './use-plugins-controller';

export function usePluginActions(props: PluginsDialogProps, ctrl: PluginsController) {
  const {translate, language, runner} = ctrl;

  // ── Cổng bảo mật (Bất biến tin cậy SHA-256) ──────────────────────────────

  const maybePromptTrust = (plugin: InstalledPluginView | undefined, mode: 'push' | 'replace' = 'push') => {
    if (!plugin || !pluginNeedsTrust(plugin)) return false;
    runner.setNotice({
      text: translate(
        `${plugin.id} is paused — review grants & approve SHA-256 trust.`,
        `${plugin.id} đang tạm dừng. Hãy xem quyền và phê duyệt mã SHA-256.`,
      ),
      tone: 'warning',
    });
    if (mode === 'replace') ctrl.replaceModal({kind: 'confirm-trust', pluginId: plugin.id});
    else ctrl.pushModal({kind: 'confirm-trust', pluginId: plugin.id});
    return true;
  };

  const handleTrustApproved = (plugin: InstalledPluginView, res: PluginManagementResult) => {
    const updated = res.snapshot.plugins.find(p => p.id === plugin.id) ?? plugin;
    if (updated.mcpServerNames && updated.mcpServerNames.length > 0) {
      const serverName = updated.mcpServerNames[0]!;
      const hint = props.onOpenMcp
        ? translate(
            `Open Plugin Actions → Configure Plugin MCP (${serverName}) if it needs API keys or OAuth.`,
            `Mở Thao tác plugin → Cấu hình MCP cho plugin (${serverName}) nếu cần khóa API hoặc OAuth.`,
          )
        : translate(
            `Open /mcp to configure ${serverName} API keys or OAuth.`,
            `Mở /mcp để cấu hình khóa API hoặc OAuth cho ${serverName}.`,
          );
      runner.setNotice({
        text: `${formatPluginResult({type: 'trust', id: plugin.id, hash: plugin.contentHash}, res, language())} ${hint}`,
        tone: 'success',
      });
    }
  };

  const runPluginDoctor = (plugin: InstalledPluginView, opts?: {pushIfClosed?: boolean}) => {
    runner.runAction(
      {type: 'doctor', id: plugin.id},
      {
        busyText: translate(`Running doctor on ${plugin.id}…`, `Đang chẩn đoán ${plugin.id}…`),
        after: res => {
          if (!res.ok) return;
          const report = res.doctor?.find(r => r.pluginId === plugin.id) ?? res.doctor?.[0];
          if (!report) return;
          runner.setDoctorReports(prev => ({...prev, [plugin.id]: report}));
          const issues = report.checks.filter(c => c.status !== 'ok').length;
          runner.setNotice({
            text:
              issues === 0
                ? translate(
                    `Doctor: ${plugin.id} is healthy (${report.checks.length} checks passed).`,
                    `Chẩn đoán: ${plugin.id} hoạt động tốt (${report.checks.length} mục đạt).`,
                  )
                : translate(
                    `Doctor: ${plugin.id} has ${issues} ${issues === 1 ? 'issue' : 'issues'} (${report.status}).`,
                    `Chẩn đoán: ${plugin.id} có ${issues} vấn đề.`,
                  ),
            tone: report.status === 'healthy' ? 'success' : report.status === 'warning' ? 'warning' : 'error',
          });
          if (opts?.pushIfClosed && ctrl.modal()?.kind !== 'doctor') {
            ctrl.pushModal({kind: 'doctor', pluginId: plugin.id});
          }
        },
      },
    );
  };

  const handleDoctorQuickFix = (plugin: InstalledPluginView, check: PluginDoctorCheck) => {
    switch (check.quickFix) {
      case 'trust':
        // Bất biến bảo mật: luôn điều hướng duyệt tin cậy qua bước xác nhận tường minh SHA-256 + quyền cấp.
        if (plugin.contentHash) ctrl.pushModal({kind: 'confirm-trust', pluginId: plugin.id});
        return;
      case 'mcp-env':
      case 'mcp-auth': {
        const server = check.targetServer ?? plugin.mcpServerNames?.[0];
        if (props.onOpenMcp) {
          props.onOpenMcp(server);
        } else {
          runner.setNotice({
            text: server
              ? translate(
                  `Open /mcp and select "${server}" to configure credentials or OAuth.`,
                  `Mở /mcp rồi chọn “${server}” để cấu hình thông tin xác thực hoặc OAuth.`,
                )
              : translate(
                  'Open /mcp to configure MCP environment variables or authentication.',
                  'Mở /mcp để cấu hình biến môi trường hoặc xác thực MCP.',
                ),
            tone: 'info',
          });
        }
        return;
      }
      case 'enable':
        runner.runAction(
          {type: 'enable', id: plugin.id},
          {
            busyText: translate(`Enabling ${plugin.id}…`, `Đang bật ${plugin.id}…`),
            after: res => {
              if (res.ok) runPluginDoctor(res.plugin ?? plugin);
            },
          },
        );
        return;
      case 'reinstall':
        runner.runAction(
          {type: 'update', id: plugin.id},
          {
            busyText: translate(`Updating ${plugin.id}…`, `Đang cập nhật ${plugin.id}…`),
            after: res => {
              if (!res.ok) return;
              const updated = res.plugin ?? res.snapshot.plugins.find(p => p.id === plugin.id);
              if (updated && pluginNeedsTrust(updated)) maybePromptTrust(updated, 'push');
              else if (updated) runPluginDoctor(updated);
            },
          },
        );
        return;
    }
  };

  const handlePluginAction = (plugin: InstalledPluginView, action: PluginActionKind) => {
    switch (action) {
      case 'approve-trust':
        ctrl.pushModal({kind: 'confirm-trust', pluginId: plugin.id});
        return;
      case 'configure-mcp':
        if (props.onOpenMcp && plugin.mcpServerNames?.length) props.onOpenMcp(plugin.mcpServerNames[0]);
        return;
      case 'doctor':
        runPluginDoctor(plugin, {pushIfClosed: true});
        return;
      case 'update':
        runner.runAction(
          {type: 'update', id: plugin.id},
          {
            busyText: translate(`Updating ${plugin.id}…`, `Đang cập nhật ${plugin.id}…`),
            after: res => {
              if (!res.ok) return;
              const updated = res.plugin ?? res.snapshot.plugins.find(p => p.id === plugin.id);
              maybePromptTrust(updated, 'push');
            },
          },
        );
        return;
      case 'rollback':
        ctrl.pushModal({kind: 'rollback', pluginId: plugin.id});
        return;
      case 'toggle-enable':
        runner.runAction(
          {type: plugin.enabled ? 'disable' : 'enable', id: plugin.id},
          {
            busyText: plugin.enabled
              ? translate(`Disabling ${plugin.id}…`, `Đang tắt ${plugin.id}…`)
              : translate(`Enabling ${plugin.id}…`, `Đang bật ${plugin.id}…`),
          },
        );
        return;
      case 'revoke-trust':
        runner.runAction(
          {type: 'revoke', id: plugin.id},
          {
            busyText: translate(
              `Revoking SHA-256 trust for ${plugin.id}…`,
              `Đang thu hồi phê duyệt mã SHA-256 của ${plugin.id}…`,
            ),
          },
        );
        return;
      case 'uninstall':
        ctrl.pushModal({kind: 'confirm-uninstall', pluginId: plugin.id});
        return;
    }
  };

  const handleConfirmTrust = (plugin: InstalledPluginView) => {
    if (!plugin.contentHash) {
      runner.setModalError(
        translate('Plugin is missing a valid SHA-256 content hash.', 'Plugin thiếu mã SHA-256 hợp lệ cho nội dung.'),
      );
      return;
    }
    runner.runAction(
      {type: 'trust', id: plugin.id, hash: plugin.contentHash},
      {
        busyText: translate(`Approving SHA-256 trust for ${plugin.id}…`, `Đang phê duyệt mã SHA-256 của ${plugin.id}…`),
        routeErrorToModal: true,
        after: res => {
          if (!res.ok) return;
          handleTrustApproved(plugin, res);
          ctrl.popModal();
          if (ctrl.modal()?.kind === 'doctor') {
            const refreshed = res.snapshot.plugins.find(item => item.id === plugin.id) ?? plugin;
            runPluginDoctor(refreshed);
          }
        },
      },
    );
  };

  const handleCancelTrust = (plugin: InstalledPluginView) => {
    runner.setNotice({
      text: translate(
        `${plugin.id} kept paused (untrusted). Review SHA-256 trust anytime in Installed.`,
        `${plugin.id} vẫn tạm dừng vì chưa được tin cậy. Bạn có thể xem lại mã SHA-256 trong thẻ Đã cài.`,
      ),
      tone: 'warning',
    });
    ctrl.popModal();
  };

  const handleConfirmRollback = (plugin: InstalledPluginView) => {
    runner.runAction(
      {type: 'rollback', id: plugin.id},
      {
        busyText: translate(`Rolling back ${plugin.id}…`, `Đang khôi phục ${plugin.id}…`),
        after: res => {
          if (!res.ok) return;
          const updated = res.plugin ?? res.snapshot.plugins.find(item => item.id === plugin.id);
          if (updated && pluginNeedsTrust(updated)) maybePromptTrust(updated, 'replace');
          else ctrl.popModal();
        },
      },
    );
  };

  const handleConfirmUninstall = (plugin: InstalledPluginView) => {
    runner.runAction(
      {type: 'uninstall', id: plugin.id},
      {
        busyText: translate(`Uninstalling ${plugin.id}…`, `Đang gỡ ${plugin.id}…`),
        routeErrorToModal: true,
        after: res => {
          if (res.ok) ctrl.resetModals();
        },
      },
    );
  };

  const handleSpaceToggleInstalled = (plugin: InstalledPluginView) => {
    if (runner.task.busy()) return;
    if (pluginNeedsTrust(plugin)) {
      ctrl.pushModal({kind: 'confirm-trust', pluginId: plugin.id});
      return;
    }
    runner.runAction(
      {type: plugin.enabled ? 'disable' : 'enable', id: plugin.id},
      {
        busyText: plugin.enabled
          ? translate(`Disabling ${plugin.id}…`, `Đang tắt ${plugin.id}…`)
          : translate(`Enabling ${plugin.id}…`, `Đang bật ${plugin.id}…`),
      },
    );
  };

  const catalogActions = createCatalogActions(ctrl, maybePromptTrust);
  const keybinds = usePluginTabKeybinds(ctrl, catalogActions.triggerBrowseRefresh);

  return {
    ...catalogActions,
    runPluginDoctor,
    handleDoctorQuickFix,
    handlePluginAction,
    handleConfirmTrust,
    handleCancelTrust,
    handleConfirmRollback,
    handleConfirmUninstall,
    handleSpaceToggleInstalled,
    ...keybinds,
  };
}

export type PluginActionsController = ReturnType<typeof usePluginActions>;
