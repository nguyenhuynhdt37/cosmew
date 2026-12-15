/** @jsxImportSource @opentui/solid */
import {For, Match, Show, Switch} from 'solid-js';
import {BYPASS_PERMISSIONS_WARNING, type PermissionSettingsScope} from '@cosmew/contracts';
import {useTheme} from '../../../contexts/theme';
import {Box} from '../../../ui/primitives/primitives';
import {ListDetailStudio} from '../../../ui/layout/list-detail-studio';
import {ListPicker} from '../../../ui/input/list-picker';
import {MasterDetailPane} from '../../../ui/layout/master-detail';
import {TextLine} from '../../../ui/primitives/text-line';
import type {PermissionRulesDialogProps} from '../types';
import {BlockedInspector, WorkspaceInspector} from './blocked-workspace-inspector';
import {ModeTrustInspector} from './mode-trust-inspector';
import {AddRuleEffectView, AddRulePatternView, AddRuleScopeView, RemoveRuleConfirmView} from './rule-wizard-views';
import {RulesInspector} from './rules-inspector';
import {getModeLabel, getTabNote} from './rules-list-model';
import {useRulesStudio} from './use-rules-studio';

export function PermissionRulesDialog(props: PermissionRulesDialogProps) {
  const studio = useRulesStudio(props);
  const {color} = useTheme();
  const muted = () => color('foregroundMuted');

  const renderInspector = (detailWidth: number) => {
    const activeTab = studio.tab();
    if (activeTab === 'Rules') {
      return (
        <RulesInspector
          highlight={studio.highlight()}
          snapshot={studio.snapshot()}
          counts={studio.ruleCounts()}
          untrustedExplanation={studio.untrustedExplanation()}
          detailWidth={detailWidth}
          effectiveRows={studio.effectiveRows()}
          actions={studio.mainInspectorActions()}
          detailFocused={studio.focus.detailFocused()}
          actionCursor={studio.focus.actionCursor()}
          quickFixActive={!studio.adding() && !studio.remove() && !studio.task.busy()}
          onInvokeAction={idx => studio.focus.invokeAction(idx)}
          onOpenModeTrust={() => studio.selectTab('Mode & Trust')}
        />
      );
    }
    if (activeTab === 'Mode & Trust') {
      const id = studio.highlight();
      const hasModeOrPending =
        id.startsWith('mode:') || studio.snapshot().pendingTrust.some(p => id.endsWith(`:${p.path}`));
      if (hasModeOrPending) {
        return (
          <ModeTrustInspector
            highlight={id}
            snapshot={studio.snapshot()}
            permissionMode={studio.permissionMode()}
            sessionGrantCount={studio.sessionGrantCount()}
            detailWidth={detailWidth}
            effectiveRows={studio.effectiveRows()}
            actions={studio.mainInspectorActions()}
            detailFocused={studio.focus.detailFocused()}
            actionCursor={studio.focus.actionCursor()}
            onInvokeAction={idx => studio.focus.invokeAction(idx)}
          />
        );
      }
    }
    if (activeTab === 'Blocked') {
      return <BlockedInspector highlight={studio.highlight()} blocked={studio.blocked()} detailWidth={detailWidth} />;
    }
    return (
      <WorkspaceInspector
        highlight={studio.highlight()}
        workspace={studio.statusInfo().workspace}
        detailWidth={detailWidth}
      />
    );
  };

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
          intro={
            <>
              <Show
                when={studio.tab() === 'Rules'}
                fallback={<TextLine>{getTabNote(studio.tab(), studio.tr)}</TextLine>}
              >
                <TextLine color={muted()}>{studio.filterBar()}</TextLine>
              </Show>
              <Show when={studio.permissionMode() === 'bypassPermissions'}>
                <TextLine color={color('error')}>
                  {studio.tr(
                    BYPASS_PERMISSIONS_WARNING,
                    'CẢNH BÁO: Chế độ bỏ qua hỏi quyền tự duyệt thao tác sửa tệp, câu lệnh và truy cập mạng thông thường qua sandbox. Lệnh chạy tại thư mục bên ngoài vẫn cần phê duyệt. Sandbox (nếu bật), quy tắc từ chối và nhật ký kiểm toán vẫn có hiệu lực. Chỉ dùng trong môi trường có thể bỏ đi.',
                  )}
                </TextLine>
              </Show>
              <Show when={studio.tab() === 'Mode & Trust'}>
                <Show
                  when={!studio.narrow()}
                  fallback={
                    <TextLine color={muted()}>
                      {studio.tr(
                        `Sandbox ${studio.snapshot().sandbox.enabled ? 'on' : 'OFF'} · session grants ${studio.sessionGrantCount()}`,
                        `Sandbox ${studio.snapshot().sandbox.enabled ? 'bật' : 'TẮT'} · ${studio.sessionGrantCount()} quyền trong phiên`,
                      )}
                    </TextLine>
                  }
                >
                  <>
                    <TextLine color={muted()}>
                      {studio.tr(
                        `Sandbox: ${studio.snapshot().sandbox.enabled ? 'on' : 'OFF'} · Auto-allow sandboxed Bash: ${studio.snapshot().sandbox.autoAllowBashIfSandboxed ? 'on' : 'off'} · Allowed domains: ${studio.snapshot().sandbox.allowedDomains.length}`,
                        `Sandbox: ${studio.snapshot().sandbox.enabled ? 'bật' : 'TẮT'} · Tự cho phép Bash trong sandbox: ${studio.snapshot().sandbox.autoAllowBashIfSandboxed ? 'bật' : 'tắt'} · Số tên miền được phép: ${studio.snapshot().sandbox.allowedDomains.length}`,
                      )}
                    </TextLine>
                    <TextLine color={muted()}>
                      {studio.tr(
                        `Active grants: session grants ${studio.sessionGrantCount()} · Ctrl+X revoke`,
                        `${studio.sessionGrantCount()} quyền đang dùng trong phiên · Ctrl+X để thu hồi`,
                      )}
                    </TextLine>
                  </>
                </Show>
              </Show>
              <For each={studio.snapshot().diagnostics.slice(0, 2)}>
                {line => <TextLine color={muted()}>{line}</TextLine>}
              </For>
              <Show when={!studio.narrow() && !studio.compactRows()}>
                <Box height={1} />
              </Show>
            </>
          }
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
            detail={renderInspector}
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
