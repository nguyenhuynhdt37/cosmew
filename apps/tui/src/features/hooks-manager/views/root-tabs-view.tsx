/** @jsxImportSource @opentui/solid */
import {Match, Switch} from 'solid-js';
import type {HooksManagerSnapshot} from '@cosmew/contracts';
import type {HooksManagerState} from '../use-hooks-manager';
import {ConfiguredHooksView} from './configured-view';
import {EventsCatalogView} from './events-view';
import {ImportHooksView} from './import-view';
import {TemplatesBrowserView} from './templates-view';

export interface HooksRootTabsViewProps {
  manager: HooksManagerState;
  snapshot: HooksManagerSnapshot;
  embedded?: boolean;
}

/** Bộ chuyển tab cấp cao nhất cho các khung Configured, Templates, Import và Events. */
export function HooksRootTabsView(props: HooksRootTabsViewProps) {
  return (
    <Switch>
      <Match when={props.manager.activeTab() === 'Configured'}>
        <ConfiguredHooksView
          snapshot={props.snapshot}
          tabs={props.manager.dialogTabs()}
          selectedTab={props.manager.activeTab()}
          onSelectTab={props.manager.switchTab}
          width={props.manager.size.width}
          embedded={props.embedded}
          busy={props.manager.task.busy()}
          isActive={!props.manager.task.busy()}
          currentHookId={props.manager.highlightedHookId()}
          onHighlightHook={props.manager.setHighlightedHookId}
          query={props.manager.queries().Configured}
          onQueryChange={q => props.manager.setTabQuery('Configured', q)}
          notice={props.manager.statusNotice()}
          onRawPaste={props.manager.handleRawPaste}
          onToggleEnable={hook => props.manager.handleToggleEnable(hook, false)}
          onOpenActions={hook => props.manager.pushFrame({kind: 'hook-actions', hookId: hook.id})}
          onQuickTest={hook =>
            props.manager.pushFrame({kind: 'test', target: {kind: 'saved', hook}, initialMode: 'dry-run'})
          }
          onOpenAdd={() => props.manager.pushFrame({kind: 'add-choice'})}
          onRefresh={props.manager.refreshSnapshot}
          onClose={props.manager.closeDialog}
        />
      </Match>
      <Match when={props.manager.activeTab() === 'Templates'}>
        <TemplatesBrowserView
          templates={props.manager.templates()}
          loading={props.manager.templatesLoading()}
          tabs={props.manager.dialogTabs()}
          selectedTab={props.manager.activeTab()}
          onSelectTab={props.manager.switchTab}
          width={props.manager.size.width}
          embedded={props.embedded}
          busy={props.manager.task.busy()}
          isActive={!props.manager.task.busy()}
          query={props.manager.queries().Templates}
          onQueryChange={q => props.manager.setTabQuery('Templates', q)}
          notice={props.manager.statusNotice()}
          onRawPaste={props.manager.handleRawPaste}
          onPickTemplate={tpl => props.manager.pushFrame({kind: 'template-install', template: tpl})}
          onQuickTest={draft =>
            props.manager.pushFrame({kind: 'test', target: {kind: 'draft', ...draft}, initialMode: 'dry-run'})
          }
          onOpenAdd={() => props.manager.pushFrame({kind: 'add-choice'})}
          onReload={() => props.manager.loadTemplates(true)}
          onClose={props.manager.closeDialog}
        />
      </Match>
      <Match when={props.manager.activeTab() === 'Import'}>
        <ImportHooksView
          sources={props.manager.importSources()}
          loading={props.manager.importLoading()}
          includeWorkspace={props.manager.includeWorkspaceImport()}
          tabs={props.manager.dialogTabs()}
          selectedTab={props.manager.activeTab()}
          onSelectTab={props.manager.switchTab}
          width={props.manager.size.width}
          embedded={props.embedded}
          busy={props.manager.task.busy()}
          isActive={!props.manager.task.busy()}
          query={props.manager.queries().Import}
          onQueryChange={q => props.manager.setTabQuery('Import', q)}
          notice={props.manager.statusNotice()}
          onRawPaste={props.manager.handleRawPaste}
          onPickCandidate={row => props.manager.pushFrame({kind: 'import-pick', row})}
          onImportAllTrusted={items => props.manager.handleImportItems('user', items)}
          onQuickTest={draft =>
            props.manager.pushFrame({kind: 'test', target: {kind: 'draft', ...draft}, initialMode: 'dry-run'})
          }
          onToggleWorkspace={props.manager.handleToggleWorkspaceImport}
          onOpenAdd={() => props.manager.pushFrame({kind: 'add-choice'})}
          onRescan={props.manager.rescanImports}
          onClose={props.manager.closeDialog}
        />
      </Match>
      <Match when={props.manager.activeTab() === 'Events'}>
        <EventsCatalogView
          snapshot={props.snapshot}
          tabs={props.manager.dialogTabs()}
          selectedTab={props.manager.activeTab()}
          onSelectTab={props.manager.switchTab}
          width={props.manager.size.width}
          embedded={props.embedded}
          busy={props.manager.task.busy()}
          isActive={!props.manager.task.busy()}
          query={props.manager.queries().Events}
          onQueryChange={q => props.manager.setTabQuery('Events', q)}
          notice={props.manager.statusNotice()}
          onRawPaste={props.manager.handleRawPaste}
          onAddHookForEvent={ev =>
            props.manager.pushFrame({
              kind: 'builder',
              mode: 'add',
              preset: {
                scope: 'user',
                event: ev,
                sourceLabel: props.manager.t(`event ${ev}`, `sự kiện ${ev}`),
              },
            })
          }
          onOpenAdd={() => props.manager.pushFrame({kind: 'add-choice'})}
          onRefresh={props.manager.refreshSnapshot}
          onClose={props.manager.closeDialog}
        />
      </Match>
    </Switch>
  );
}
