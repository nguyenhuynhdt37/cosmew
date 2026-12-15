/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import {DialogBody} from '../../ui/dialog/dialog-layout';
import {ListDetailStudio} from '../../ui/layout/list-detail-studio';
import {SANDBOX_TABS} from './logic';
import type {SandboxDialogProps} from './types';
import {useSandbox} from './use-sandbox';
import {SandboxConfigView} from './views/sandbox-config-view';
import {SandboxDependenciesView} from './views/sandbox-dependencies-view';
import {SandboxOptionsPane} from './views/sandbox-options-pane';

export function SandboxDialog(props: SandboxDialogProps) {
  const vm = useSandbox(props);

  return (
    <ListDetailStudio
      frame="dialog"
      title="Sandbox"
      width={vm.size.width}
      chromeWidth={vm.bodyWidth()}
      onClose={() => vm.router.close()}
      message={vm.error()}
      messageTone="error"
      footer={vm.footerItems()}
      wrapFooter={false}
      tabs={{
        items: vm.studioTabs(),
        selected: SANDBOX_TABS[vm.tab()]!,
        isActive: !vm.task.busy(),
        showHint: vm.totalRows() >= 18 && !vm.narrow(),
        hint: 'Tab/Shift+Tab switch · Click any tab',
        onSelect: vm.selectTabByName,
      }}
      overview={{total: `Sandbox: ${vm.sandbox().enabled ? 'Enabled' : 'Disabled'}`, segments: vm.overviewSegments()}}
    >
      <Show
        when={vm.scrollableTab()}
        fallback={
          <Show when={vm.tab() === 0 || vm.tab() === 2}>
            <SandboxOptionsPane
              width={vm.size.width}
              rows={vm.totalRows()}
              tab={vm.tab()}
              cursor={vm.cursor()}
              busy={vm.task.busy()}
              sandbox={vm.sandbox()}
              focus={vm.focus}
              inspectorActions={vm.inspectorActions()}
              protectionMatrixRows={vm.protectionMatrixRows()}
              onCursorChange={vm.setCursor}
            />
          </Show>
        }
      >
        <DialogBody arrowKeys active={!vm.task.busy()}>
          <Show when={vm.tab() === 1}>
            <SandboxDependenciesView
              sandboxEnabled={vm.sandbox().enabled}
              busy={vm.task.busy()}
              wideDashboard={vm.wideDashboard()}
              totalRows={vm.totalRows()}
              bodyWidth={vm.bodyWidth()}
              leftColWidth={vm.leftColWidth()}
              rightColWidth={vm.rightColWidth()}
              rightContentWidth={vm.rightContentWidth()}
              dependencyLines={vm.dependencyLines()}
              dependencyProblem={vm.dependencyProblem()}
              sandboxSummaryRows={vm.sandboxSummaryRows()}
              onOpenModeTab={vm.openModeTab}
            />
          </Show>
          <Show when={vm.tab() === 3}>
            <SandboxConfigView
              sandbox={vm.sandbox()}
              wideDashboard={vm.wideDashboard()}
              leftColWidth={vm.leftColWidth()}
              rightColWidth={vm.rightColWidth()}
              rightContentWidth={vm.rightContentWidth()}
              configRows={vm.configRows()}
              sandboxSummaryRows={vm.sandboxSummaryRows()}
            />
          </Show>
        </DialogBody>
      </Show>
    </ListDetailStudio>
  );
}
