/** @jsxImportSource @opentui/solid */
import {Match, Show, Switch} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {OpenDialogSelect} from '../../ui/dialog/open-dialog-select/main';
import type {DialogProps} from '../../ui/dialog/picker-dialog';
import type {HooksStudioTab} from './types';
import {useHooksManager} from './use-hooks-manager';
import {ConfiguredHooksView} from './views/configured-view';
import {EventsCatalogView} from './views/events-view';
import {ImportHooksView} from './views/import-view';
import {HooksSubflowView} from './views/subflow-view';
import {TemplatesBrowserView} from './views/templates-view';

export interface HooksManagerDialogProps extends DialogProps {
  fallback?: JSX.Element;
  initialTab?: HooksStudioTab;
  embedded?: boolean;
  onClose?: () => void;
  onSubflowChange?: (locked: boolean) => void;
  onFullscreenChange?: (fullscreen: boolean) => void;
  onOpenPermissions?: () => void;
  onOpenPlugins?: () => void;
}

/**
 * Full-viewport 1-column OpenCode-style Hooks Manager (ADR 0184).
 * Zero MasterDetailPane / focus traps: always-on fuzzy search, smart Templates default when empty,
 * Space toggle, Enter action/install pickers, Ctrl+A Add Sheet (Builder / Paste JSON), and Esc back-stack.
 */
export function HooksManagerDialog(props: HooksManagerDialogProps) {
  const m = useHooksManager(props);

  return (
    <Show when={!m.isFallback()} fallback={props.fallback}>
      <Show
        when={m.snapshot()}
        fallback={
          <Show
            when={m.loadError()}
            fallback={
              <OpenDialogSelect
                title={m.t('Hooks', 'Hook')}
                options={[]}
                loading={!m.unsupported()}
                loadingText={m.t('Loading hooks…', 'Đang tải hook…')}
                emptyText={m.t(
                  'Hook management is not supported by this backend.',
                  'Backend này không hỗ trợ quản lý hook.',
                )}
                filterable={false}
                width={m.size.width}
                embedded={props.embedded}
                onClose={m.closeDialog}
              />
            }
          >
            {err => (
              <OpenDialogSelect
                title={m.t('Hooks', 'Hook')}
                options={[
                  {
                    id: 'retry',
                    value: 'retry',
                    title: m.t('Retry loading hooks', 'Thử tải hook lại'),
                    description: m.t(
                      'Re-fetch lifecycle hooks snapshot from backend',
                      'Tải lại trạng thái hook vòng đời từ backend',
                    ),
                    footer: m.t('Retry', 'Thử lại'),
                    footerTone: 'accent',
                  },
                ]}
                loading={m.initialLoading()}
                loadingText={m.t('Loading hooks…', 'Đang tải hook…')}
                notice={{text: err(), tone: 'error'}}
                filterable={false}
                selectLabel={m.t('retry', 'thử lại')}
                keybinds={[
                  {
                    id: 'retry',
                    chord: 'ctrl+r',
                    title: m.t('retry', 'thử lại'),
                    onTrigger: () => m.loadInitialSnapshot(),
                  },
                ]}
                onSelect={() => m.loadInitialSnapshot()}
                width={m.size.width}
                embedded={props.embedded}
                onClose={m.closeDialog}
              />
            )}
          </Show>
        }
      >
        {currentSnap => (
          <Show
            when={m.topFrame()}
            keyed
            fallback={
              <Switch>
                <Match when={m.activeTab() === 'Configured'}>
                  <ConfiguredHooksView
                    snapshot={currentSnap()}
                    tabs={m.dialogTabs()}
                    selectedTab={m.activeTab()}
                    onSelectTab={m.switchTab}
                    width={m.size.width}
                    embedded={props.embedded}
                    busy={m.task.busy()}
                    isActive={!m.task.busy()}
                    currentHookId={m.highlightedHookId()}
                    onHighlightHook={m.setHighlightedHookId}
                    query={m.queries().Configured}
                    onQueryChange={q => m.setTabQuery('Configured', q)}
                    notice={m.statusNotice()}
                    onRawPaste={m.handleRawPaste}
                    onToggleEnable={hook => m.handleToggleEnable(hook, false)}
                    onOpenActions={hook => m.pushFrame({kind: 'hook-actions', hookId: hook.id})}
                    onQuickTest={hook =>
                      m.pushFrame({kind: 'test', target: {kind: 'saved', hook}, initialMode: 'dry-run'})
                    }
                    onOpenAdd={() => m.pushFrame({kind: 'add-choice'})}
                    onRefresh={m.refreshSnapshot}
                    onClose={m.closeDialog}
                  />
                </Match>

                <Match when={m.activeTab() === 'Templates'}>
                  <TemplatesBrowserView
                    templates={m.templates()}
                    loading={m.templatesLoading()}
                    tabs={m.dialogTabs()}
                    selectedTab={m.activeTab()}
                    onSelectTab={m.switchTab}
                    width={m.size.width}
                    embedded={props.embedded}
                    busy={m.task.busy()}
                    isActive={!m.task.busy()}
                    query={m.queries().Templates}
                    onQueryChange={q => m.setTabQuery('Templates', q)}
                    notice={m.statusNotice()}
                    onRawPaste={m.handleRawPaste}
                    onPickTemplate={tpl => m.pushFrame({kind: 'template-install', template: tpl})}
                    onQuickTest={draft =>
                      m.pushFrame({kind: 'test', target: {kind: 'draft', ...draft}, initialMode: 'dry-run'})
                    }
                    onOpenAdd={() => m.pushFrame({kind: 'add-choice'})}
                    onReload={() => m.loadTemplates(true)}
                    onClose={m.closeDialog}
                  />
                </Match>

                <Match when={m.activeTab() === 'Import'}>
                  <ImportHooksView
                    sources={m.importSources()}
                    loading={m.importLoading()}
                    includeWorkspace={m.includeWorkspaceImport()}
                    tabs={m.dialogTabs()}
                    selectedTab={m.activeTab()}
                    onSelectTab={m.switchTab}
                    width={m.size.width}
                    embedded={props.embedded}
                    busy={m.task.busy()}
                    isActive={!m.task.busy()}
                    query={m.queries().Import}
                    onQueryChange={q => m.setTabQuery('Import', q)}
                    notice={m.statusNotice()}
                    onRawPaste={m.handleRawPaste}
                    onPickCandidate={row => m.pushFrame({kind: 'import-pick', row})}
                    onImportAllTrusted={items => m.handleImportItems('user', items)}
                    onQuickTest={draft =>
                      m.pushFrame({kind: 'test', target: {kind: 'draft', ...draft}, initialMode: 'dry-run'})
                    }
                    onToggleWorkspace={m.handleToggleWorkspaceImport}
                    onOpenAdd={() => m.pushFrame({kind: 'add-choice'})}
                    onRescan={m.rescanImports}
                    onClose={m.closeDialog}
                  />
                </Match>

                <Match when={m.activeTab() === 'Events'}>
                  <EventsCatalogView
                    snapshot={currentSnap()}
                    tabs={m.dialogTabs()}
                    selectedTab={m.activeTab()}
                    onSelectTab={m.switchTab}
                    width={m.size.width}
                    embedded={props.embedded}
                    busy={m.task.busy()}
                    isActive={!m.task.busy()}
                    query={m.queries().Events}
                    onQueryChange={q => m.setTabQuery('Events', q)}
                    notice={m.statusNotice()}
                    onRawPaste={m.handleRawPaste}
                    onAddHookForEvent={ev =>
                      m.pushFrame({
                        kind: 'builder',
                        mode: 'add',
                        preset: {scope: 'user', event: ev, sourceLabel: m.t(`event ${ev}`, `sự kiện ${ev}`)},
                      })
                    }
                    onOpenAdd={() => m.pushFrame({kind: 'add-choice'})}
                    onRefresh={m.refreshSnapshot}
                    onClose={m.closeDialog}
                  />
                </Match>
              </Switch>
            }
          >
            {frame => (
              <HooksSubflowView
                frame={frame}
                snapshot={currentSnap()}
                width={m.size.width}
                embedded={props.embedded}
                busy={m.task.busy()}
                notice={m.statusNotice()}
                onPushFrame={m.pushFrame}
                onPopFrame={m.popFrame}
                onValidateHook={m.runValidateHook}
                onToggleEnable={m.handleToggleEnable}
                onConfirmRemove={m.handleConfirmRemove}
                onRunTest={m.runTestAction}
                onInstallTemplate={m.handleInstallTemplate}
                onImportItems={m.handleImportItems}
                onParseSnippet={m.runParseSnippet}
                onSaveHook={m.handleSaveHook}
                onOpenPermissions={m.handleOpenPermissions}
                onOpenPlugins={m.handleOpenPlugins}
              />
            )}
          </Show>
        )}
      </Show>
    </Show>
  );
}
