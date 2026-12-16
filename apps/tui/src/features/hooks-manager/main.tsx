/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import type {HooksManagerDialogProps} from './types';
import {useHooksManager} from './use-hooks-manager';
import {HooksEmptyStateView} from './views/empty-state';
import {HooksRootTabsView} from './views/root-tabs-view';
import {HooksSubflowView} from './views/subflow-view';

export type {HooksManagerDialogProps} from './types';

/**
 * Trình quản lý Hooks Manager 1 cột toàn viewport phong cách OpenCode (ADR 0184).
 * Không MasterDetailPane / không kẹt focus: tìm mờ luôn bật, mặc định Templates thông minh khi trống,
 * Space bật/tắt, Enter mở trình chọn hành động/cài đặt, Ctrl+A mở bảng Thêm (Builder / dán JSON), và Esc lùi trang.
 */
export function HooksManagerDialog(props: HooksManagerDialogProps) {
  const m = useHooksManager(props);

  return (
    <Show when={!m.isFallback()} fallback={props.fallback}>
      <Show
        when={m.snapshot()}
        fallback={
          <HooksEmptyStateView
            loadError={m.loadError()}
            unsupported={m.unsupported()}
            initialLoading={m.initialLoading()}
            width={m.size.width}
            embedded={props.embedded}
            onRetry={() => void m.loadInitialSnapshot()}
            onClose={m.closeDialog}
          />
        }
      >
        {currentSnap => (
          <Show
            when={m.topFrame()}
            keyed
            fallback={<HooksRootTabsView manager={m} snapshot={currentSnap()} embedded={props.embedded} />}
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
