/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import {ListDetailStudio} from '../../ui/layout/list-detail-studio';
import {MasterDetailPane} from '../../ui/layout/master-detail';
import {useModelNavigation} from './hooks/use-model-navigation';
import {useModels} from './hooks/use-models';
import type {ModelsDialogProps} from './types';
import {ModelInspector} from './views/model-inspector';
import {ModelListView} from './views/model-list-view';
import {renderModelsSubDialog} from './views/model-subdialogs';

export function ModelsDialog(props: ModelsDialogProps) {
  const navigation = useModelNavigation(props, overrides => <ModelsDialog {...props} {...overrides} />);
  const vm = useModels(props, navigation);

  const renderView = () => {
    const subDialog = renderModelsSubDialog(props, vm);
    if (subDialog) return subDialog;

    return (
      <ListDetailStudio
        title={vm.t('Select model', 'Chọn mô hình')}
        width={vm.size.width}
        focused
        onClose={() => vm.router.close()}
        message={vm.dialogMessage()}
        messagePlacement="body"
        footer={vm.mainFooterItems()}
        footerActive={!vm.task.busy()}
        tabs={{
          items: vm.studioTabs(),
          selected: vm.tab(),
          onSelect: vm.selectStudioTab,
          hint: vm.t('Tab/Shift+Tab switch · Click any tab', 'Tab/Shift+Tab đổi thẻ · Nhấp để chọn thẻ'),
          isActive: !vm.task.busy(),
        }}
        overview={{total: `Active: ${vm.activeModelId() || 'none'}`, segments: vm.overviewSegments()}}
      >
        <MasterDetailPane
          width={Math.max(20, vm.size.width - 4)}
          rows={vm.availableRows() ?? vm.terminal().rows}
          minSplitWidth={88}
          masterRatio={0.48}
          masterMin={46}
          arrowFocus={false}
          focus={vm.focus}
          actions={vm.inspectorActions()}
          master={(masterWidth, isSplit) => (
            <ModelListView
              masterWidth={masterWidth}
              dialogWidth={vm.size.width}
              isSplit={isSplit}
              hiddenCount={vm.hidden()}
              showAll={vm.showAll()}
              searchQuery={vm.searchQuery()}
              restoredQuery={vm.restoredQuery()}
              tab={vm.tab()}
              isEmptyRecent={vm.isEmptyRecent()}
              activeEntry={vm.highlightedEntry()}
              highlightedModel={vm.highlightedModel()}
              highlightedProvider={vm.highlightedProvider()}
              activeEffort={vm.currentEffortFor(vm.highlightedEntry())}
              note={vm.note()}
              language={vm.language()}
              t={vm.t}
              listItems={vm.listItems()}
              detailFocused={vm.focus.detailFocused()}
              initialCursor={vm.initialCursor()}
              visibleRows={vm.listVisibleRows()}
              mainInputEnabled={vm.mainInputEnabled()}
              onQueryChange={vm.setSearchQuery}
              onHighlight={vm.onHighlightItem}
              onSelectEntry={vm.handleSelectEntry}
              onSwitchToAll={() => vm.selectStudioTab('all')}
            />
          )}
          detail={detailWidth => (
            <ModelInspector
              detailWidth={detailWidth}
              entry={vm.highlightedEntry()}
              provider={vm.highlightedProvider()}
              isEmptyRecent={vm.isEmptyRecent()}
              isCurrent={vm.isCurrentEntry(vm.highlightedEntry())}
              activeEffort={vm.currentEffortFor(vm.highlightedEntry())}
              language={vm.language()}
              t={vm.t}
              busy={vm.task.busy()}
              mainInputEnabled={vm.mainInputEnabled()}
              actions={vm.inspectorActions()}
              detailFocused={vm.focus.detailFocused()}
              actionCursor={vm.focus.actionCursor()}
              onInvokeAction={idx => vm.focus.invokeAction(idx)}
              onSelectEntry={vm.handleSelectEntry}
              onPickEffort={vm.pickEffortLevel}
            />
          )}
        />
      </ListDetailStudio>
    );
  };

  return (
    <Show
      when={
        vm.pendingSwitch()
          ? `confirm:${vm.pendingSwitch()!.accountId}:${vm.pendingSwitch()!.modelId}`
          : vm.manual()
            ? 'manual'
            : vm.effortTarget()
              ? `effort:${vm.effortTarget()!.accountId}:${vm.effortTarget()!.model.id}`
              : `models:${props.accountId ?? 'all'}`
      }
      keyed
    >
      {_ => renderView()}
    </Show>
  );
}

export {EffortDialog} from './views/effort-dialog';
export {ImageModelDialog, type ImageModelDialogProps} from './views/image-model-dialog';
