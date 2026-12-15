/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import type {Selection} from '@cosmew/contracts';
import {useOverlay} from '../../contexts/overlay';
import {ListDetailStudio} from '../../ui/layout/list-detail-studio';
import {MasterDetailPane} from '../../ui/layout/master-detail';
import {ConnectDialog} from '../connect/main';
import {MODEL_QUERY_RESTORE_FLAG, MODEL_QUERY_STATE_KEY} from './list-model';
import type {ModelsDialogProps} from './types';
import {useModels} from './use-models';
import {ModelInspector} from './views/model-inspector';
import {ModelListView} from './views/model-list-view';
import {ManualModelDialog, ModelEffortSubDialog, PendingSwitchDialog} from './views/model-subdialogs';

export function ModelsDialog(props: ModelsDialogProps) {
  const router = useOverlay();

  const openAfterLogin = (selection?: Partial<Selection> & {accountId: string}) =>
    router.open('models', () => <ModelsDialog {...props} afterLogin={selection} />);

  const vm = useModels(props, {
    openConnectForNew: () => {
      router.push('connect', () => (
        <ConnectDialog
          {...props}
          onChanged={props.onChanged}
          onOpenModels={id => {
            router.selections.delete(MODEL_QUERY_STATE_KEY);
            router.selections.delete(MODEL_QUERY_RESTORE_FLAG);
            router.open('models', () => <ModelsDialog {...props} accountId={id} onChanged={props.onChanged} />);
          }}
          onCancel={() => {
            router.selections.set(MODEL_QUERY_RESTORE_FLAG, '1');
            router.close();
          }}
          onConnected={(connectedAccountId, modelId) => {
            router.selections.delete(MODEL_QUERY_STATE_KEY);
            router.selections.delete(MODEL_QUERY_RESTORE_FLAG);
            openAfterLogin({accountId: connectedAccountId, modelId});
          }}
        />
      ));
    },
    openConnectForDisconnected: (providerId, modelId) => {
      router.open('connect', () => (
        <ConnectDialog
          {...props}
          initialProviderId={providerId}
          pendingModelId={modelId}
          onChanged={props.onChanged}
          onOpenModels={id =>
            router.open('models', () => <ModelsDialog {...props} accountId={id} onChanged={props.onChanged} />)
          }
          onCancel={() => openAfterLogin()}
          onConnected={(connectedAccountId, connectedModelId) =>
            openAfterLogin({accountId: connectedAccountId, modelId: connectedModelId})
          }
        />
      ));
    },
  });

  const renderView = () => {
    const switching = vm.pendingSwitch();
    if (switching) {
      return (
        <PendingSwitchDialog
          dialogProps={props}
          switching={switching}
          message={vm.task.message()}
          t={vm.t}
          onCancel={() => vm.setPendingSwitch(null)}
          onConfirm={continueHistory =>
            vm.applySelection(switching.accountId, switching.modelId, switching.effort, {continueHistory})
          }
        />
      );
    }

    if (vm.manual()) {
      return (
        <ManualModelDialog
          dialogProps={props}
          message={vm.task.message()}
          t={vm.t}
          onCancel={() => vm.setManual(false)}
          onSubmit={vm.submitManualModel}
        />
      );
    }

    const target = vm.effortTarget();
    if (target) {
      return (
        <ModelEffortSubDialog
          dialogProps={props}
          target={target}
          provider={vm.effortTargetProvider()}
          taskMessage={vm.task.message()}
          loading={vm.loading()}
          language={vm.language()}
          t={vm.t}
          onCancel={() => vm.setEffortTarget(null)}
          onHighlight={vm.setChosenEffort}
          onSelect={effortId => vm.applySelection(target.accountId, target.model.id, effortId)}
        />
      );
    }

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
