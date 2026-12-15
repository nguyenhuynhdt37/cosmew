/** @jsxImportSource @opentui/solid */
import {Match, Switch} from 'solid-js';
import {OpenDialogPrompt} from '../../../ui/dialog/open-dialog-prompt';
import type {PluginDialogModal} from '../types';
import type {PluginActionsController} from '../hooks/use-plugin-actions';
import type {PluginsController} from '../hooks/use-plugins-controller';
import {PluginGitHubSearchView} from './plugin-browse';
import {PluginInstallPromptDialog, PluginTrustConfirmDialog, PluginUninstallConfirmDialog} from './plugin-detail';
import {PluginActionsDialog, PluginRollbackDialog} from './plugin-detail-header';
import {PluginDoctorDialog} from './plugin-doctor';
import {
  AddMarketplacePromptDialog,
  MarketplaceActionsDialog,
  MarketplaceRemoveConfirmDialog,
} from './marketplace-dialogs';

export interface PluginModalRouterProps {
  controller: PluginsController;
  actions: PluginActionsController;
  embedded?: boolean;
  canOpenMcp: boolean;
}

export function PluginModalRouter(props: PluginModalRouterProps) {
  const translate = () => props.controller.translate;
  const runner = () => props.controller.runner;

  const matchKind = <K extends PluginDialogModal['kind']>(
    kind: K,
  ): Extract<PluginDialogModal, {kind: K}> | undefined => {
    const c = props.controller.modal();
    return c && c.kind === kind ? (c as Extract<PluginDialogModal, {kind: K}>) : undefined;
  };

  const matchPlugin = (kind: 'confirm-trust' | 'plugin-actions' | 'rollback' | 'confirm-uninstall') => {
    const c = matchKind(kind);
    return c ? props.controller.findPluginById(c.pluginId) : undefined;
  };

  const matchDoctor = () => {
    const c = matchKind('doctor');
    if (!c) return undefined;
    const plugin = props.controller.findPluginById(c.pluginId);
    const report = runner().doctorReports()[c.pluginId];
    return plugin && report ? {plugin, report} : undefined;
  };

  const matchMarketplace = (kind: 'marketplace-actions' | 'confirm-remove-marketplace') => {
    const c = matchKind(kind);
    return c ? props.controller.findMarketplaceByName(c.marketplace) : undefined;
  };

  const clearError = () => {
    if (runner().modalError()) runner().setModalError(undefined);
  };

  return (
    <Switch>
      <Match when={matchKind('install-spec')}>
        {m => (
          <PluginInstallPromptDialog
            initialValue={m().initialValue}
            error={runner().modalError()}
            busy={runner().task.busy()}
            busyText={
              runner().cancelling()
                ? translate()('Cancelling…', 'Đang hủy…')
                : translate()('Installing plugin…', 'Đang cài plugin…')
            }
            width={props.controller.effectiveWidth()}
            embedded={props.embedded}
            onChange={clearError}
            onConfirm={props.actions.handleInstallSpecSubmit}
            onCancel={props.controller.popModal}
          />
        )}
      </Match>

      <Match when={matchKind('github-search-prompt')}>
        {m => (
          <OpenDialogPrompt
            title={translate()('Search GitHub Plugins', 'Tìm plugin trên GitHub')}
            subtitle={translate()('Live GitHub discovery', 'Tìm trực tiếp trên GitHub')}
            description={[
              translate()(
                'Search public GitHub repositories for installable Cosmew & Claude plugins.',
                'Tìm plugin cài được cho Cosmew và Claude trong các kho mã công khai trên GitHub.',
              ),
              translate()(
                'Matching results can be installed with 1 click; executable plugins pause until SHA-256 approval.',
                'Chọn kết quả để cài. Plugin có thể thực thi vẫn tạm dừng cho đến khi bạn phê duyệt mã SHA-256.',
              ),
            ]}
            placeholder={translate()(
              'e.g. chrome devtools, postgres, security hooks…',
              'Ví dụ: chrome devtools, postgres, security hooks…',
            )}
            initialValue={m().initialQuery}
            submitLabel={translate()('Search', 'Tìm')}
            error={runner().modalError()}
            busy={runner().task.busy()}
            busyText={
              runner().cancelling()
                ? translate()('Cancelling…', 'Đang hủy…')
                : translate()('Searching GitHub…', 'Đang tìm trên GitHub…')
            }
            width={props.controller.effectiveWidth()}
            embedded={props.embedded}
            onChange={clearError}
            onConfirm={props.actions.handleGitHubSearchSubmit}
            onCancel={props.controller.popModal}
          />
        )}
      </Match>

      <Match when={matchKind('github-search-results')}>
        {m => (
          <PluginGitHubSearchView
            query={m().query}
            entries={m().entries}
            installedIds={props.controller.installedIds()}
            installingSpec={runner().installingSpec()}
            notice={runner().notice()}
            busy={runner().task.busy()}
            width={props.controller.effectiveWidth()}
            embedded={props.embedded}
            onSelectItem={props.actions.handleCatalogItemSelect}
            onSearchAgain={() => props.controller.replaceModal({kind: 'github-search-prompt', initialQuery: m().query})}
            onClose={props.controller.popModal}
          />
        )}
      </Match>

      <Match when={matchPlugin('confirm-trust')}>
        {plugin => (
          <PluginTrustConfirmDialog
            plugin={plugin()}
            error={runner().modalError()}
            busy={runner().task.busy()}
            busyText={
              runner().cancelling()
                ? translate()('Cancelling…', 'Đang hủy…')
                : translate()('Approving SHA-256 trust…', 'Đang phê duyệt mã SHA-256…')
            }
            width={props.controller.effectiveWidth()}
            embedded={props.embedded}
            onConfirm={() => props.actions.handleConfirmTrust(plugin())}
            onCancel={() => props.actions.handleCancelTrust(plugin())}
          />
        )}
      </Match>

      <Match when={matchPlugin('plugin-actions')}>
        {plugin => (
          <PluginActionsDialog
            plugin={plugin()}
            canOpenMcp={props.canOpenMcp}
            notice={runner().notice()}
            busy={runner().task.busy()}
            width={props.controller.effectiveWidth()}
            embedded={props.embedded}
            onAction={action => props.actions.handlePluginAction(plugin(), action)}
            onClose={props.controller.popModal}
          />
        )}
      </Match>

      <Match when={matchDoctor()}>
        {state => (
          <PluginDoctorDialog
            plugin={state().plugin}
            report={state().report}
            notice={runner().notice()}
            busy={runner().task.busy()}
            width={props.controller.effectiveWidth()}
            embedded={props.embedded}
            onQuickFix={check => props.actions.handleDoctorQuickFix(state().plugin, check)}
            onRerun={() => props.actions.runPluginDoctor(state().plugin)}
            onClose={props.controller.popModal}
          />
        )}
      </Match>

      <Match when={matchPlugin('rollback')}>
        {plugin => (
          <PluginRollbackDialog
            plugin={plugin()}
            notice={runner().notice()}
            busy={runner().task.busy()}
            width={props.controller.effectiveWidth()}
            embedded={props.embedded}
            onRollback={() => props.actions.handleConfirmRollback(plugin())}
            onClose={props.controller.popModal}
          />
        )}
      </Match>

      <Match when={matchPlugin('confirm-uninstall')}>
        {plugin => (
          <PluginUninstallConfirmDialog
            plugin={plugin()}
            error={runner().modalError()}
            busy={runner().task.busy()}
            busyText={
              runner().cancelling()
                ? translate()('Cancelling…', 'Đang hủy…')
                : translate()('Uninstalling plugin…', 'Đang gỡ plugin…')
            }
            width={props.controller.effectiveWidth()}
            embedded={props.embedded}
            onConfirm={() => props.actions.handleConfirmUninstall(plugin())}
            onCancel={props.controller.popModal}
          />
        )}
      </Match>

      <Match when={matchKind('add-marketplace')}>
        <AddMarketplacePromptDialog
          error={runner().modalError()}
          busy={runner().task.busy()}
          busyText={
            runner().cancelling()
              ? translate()('Cancelling…', 'Đang hủy…')
              : translate()('Adding marketplace…', 'Đang thêm kho plugin…')
          }
          width={props.controller.effectiveWidth()}
          embedded={props.embedded}
          onChange={clearError}
          onConfirm={props.actions.handleAddMarketplaceConfirm}
          onCancel={props.controller.popModal}
        />
      </Match>

      <Match when={matchMarketplace('marketplace-actions')}>
        {mkt => (
          <MarketplaceActionsDialog
            marketplace={mkt()}
            installedIds={props.controller.installedIds()}
            notice={runner().notice()}
            busy={runner().task.busy()}
            width={props.controller.effectiveWidth()}
            embedded={props.embedded}
            onAction={action => props.actions.handleMarketplaceAction(mkt().name, action)}
            onClose={props.controller.popModal}
          />
        )}
      </Match>

      <Match when={matchMarketplace('confirm-remove-marketplace')}>
        {mkt => (
          <MarketplaceRemoveConfirmDialog
            marketplace={mkt()}
            installedIds={props.controller.installedIds()}
            error={runner().modalError()}
            busy={runner().task.busy()}
            busyText={
              runner().cancelling()
                ? translate()('Cancelling…', 'Đang hủy…')
                : translate()('Removing marketplace…', 'Đang bỏ đăng ký kho plugin…')
            }
            width={props.controller.effectiveWidth()}
            embedded={props.embedded}
            onConfirm={() => props.actions.handleConfirmRemoveMarketplace(mkt().name)}
            onCancel={props.controller.popModal}
          />
        )}
      </Match>
    </Switch>
  );
}
