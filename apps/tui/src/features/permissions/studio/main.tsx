/** @jsxImportSource @opentui/solid */
import {Match, Show, Switch} from 'solid-js';
import type {PermissionSettingsScope} from '@cosmew/contracts';
import {ListPicker} from '../../../ui/input/list-picker';
import {ListDetailStudio} from '../../../ui/layout/list-detail-studio';
import {MasterDetailPane} from '../../../ui/layout/master-detail';
import type {PermissionRulesDialogProps} from '../types';
import {StudioInspectorRouter} from './inspector-router';
import {AddRuleEffectView, AddRulePatternView, AddRuleScopeView, RemoveRuleConfirmView} from './rule-wizard-views';
import {getModeLabel} from './rules-list-model';
import {StudioIntro} from './studio-intro';
import {useRulesStudio} from './use-rules-studio';

export function PermissionRulesDialog(props: PermissionRulesDialogProps) {
  const studio = useRulesStudio(props);

  return (
    <Switch
      fallback={
        <ListDetailStudio
          width={studio.size.width}
          chromeWidth={studio.innerWidth()}
          title={studio.tr('Permissions', 'Quyền')}
          onClose={() => studio.router.close()}
          message={studio.task.message()}
          footer={studio.footerItems()}
          footerActive={!studio.adding() && !studio.remove() && !studio.task.busy()}
          tabs={{
            items: studio.studioTabs(),
            selected: studio.tab(),
            onSelect: studio.selectTab,
            isActive: !studio.adding() && !studio.remove() && !studio.focus.detailFocused(),
            showHint: !studio.narrow() && !studio.compactRows(),
            hint: studio.tr(
              'Tab/Shift+Tab/←/→ switch · Click any tab',
              'Tab/Shift+Tab/←/→ để đổi tab · Có thể bấm vào tab',
            ),
          }}
          overview={{
            total: `${studio.tr('Mode', 'Chế độ')}: ${getModeLabel(studio.permissionMode(), studio.tr)}`,
            segments: studio.overviewSegments(),
          }}
          intro={<StudioIntro studio={studio} />}
        >
          <MasterDetailPane
            width={studio.innerWidth()}
            rows={studio.effectiveRows()}
            minSplitWidth={92}
            masterRatio={0.52}
            masterMin={48}
            arrowFocus={false}
            focus={studio.focus}
            actions={studio.mainInspectorActions()}
            master={(_masterWidth, isSplit) => (
              <Show when={studio.tab()} keyed>
                {activeTab => (
                  <ListPicker
                    items={studio.buildItems()}
                    isActive={!studio.adding() && !studio.remove() && (!isSplit || !studio.focus.detailFocused())}
                    empty={
                      activeTab === 'Blocked'
                        ? studio.tr('No blocked requests in this session.', 'Phiên này chưa có yêu cầu bị chặn.')
                        : activeTab === 'Rules'
                          ? studio.tr('No rules', 'Chưa có quy tắc')
                          : undefined
                    }
                    onHighlight={item => studio.setHighlight(item.id)}
                    visibleRows={studio.pickerRows()}
                    placeholder={studio.tr('Search…', 'Tìm kiếm…')}
                    filterable={activeTab !== 'Workspace' && activeTab !== 'Mode & Trust'}
                    hint={false}
                    onTextKey={(key, query) => {
                      if (activeTab === 'Rules' && !query && key.toLowerCase() === 'c') {
                        studio.cycleRuleFilter();
                        return true;
                      }
                      if (activeTab === 'Rules' && !query && key.toLowerCase() === 'n') {
                        studio.startAddFlow();
                        return true;
                      }
                      return false;
                    }}
                    onSelect={item => studio.selectItemById(item.id)}
                  />
                )}
              </Show>
            )}
            detail={detailWidth => <StudioInspectorRouter studio={studio} detailWidth={detailWidth} />}
          />
        </ListDetailStudio>
      }
    >
      <Match when={studio.adding() === 'effect'}>
        <AddRuleEffectView
          width={studio.size.width}
          visibleRows={studio.size.visibleRows}
          message={studio.task.message()}
          narrow={studio.narrow()}
          busy={studio.task.busy()}
          onChooseEffect={effect => {
            studio.setAddingEffect(effect);
            studio.setAdding('scope');
          }}
          onBack={() => studio.setAdding(false)}
        />
      </Match>
      <Match when={studio.adding() === 'scope'}>
        <AddRuleScopeView
          effect={studio.addingEffect()}
          width={studio.size.width}
          visibleRows={studio.size.visibleRows}
          message={studio.task.message()}
          narrow={studio.narrow()}
          busy={studio.task.busy()}
          onChooseScope={scope => studio.setAdding(scope)}
          onBack={() => studio.setAdding(false)}
        />
      </Match>
      <Match when={studio.adding() && studio.adding() !== 'scope' && studio.adding() !== 'effect'}>
        <AddRulePatternView
          effect={studio.addingEffect()}
          scope={studio.adding() as PermissionSettingsScope}
          width={studio.size.width}
          visibleRows={studio.size.visibleRows}
          message={studio.task.message()}
          narrow={studio.narrow()}
          busy={studio.task.busy()}
          onSubmit={studio.submitAddRule}
          onCancel={() => studio.setAdding(false)}
        />
      </Match>
      <Match when={studio.remove()}>
        {pendingRemove => (
          <RemoveRuleConfirmView
            pending={pendingRemove()}
            width={studio.size.width}
            visibleRows={studio.size.visibleRows}
            message={studio.task.message()}
            narrow={studio.narrow()}
            busy={studio.task.busy()}
            onDecision={shouldRemove => studio.confirmRemoveRule(pendingRemove(), shouldRemove)}
            onCancel={() => studio.setRemove(null)}
          />
        )}
      </Match>
    </Switch>
  );
}
