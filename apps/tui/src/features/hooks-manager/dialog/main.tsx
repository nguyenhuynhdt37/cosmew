/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import {OpenDialogSelect} from '../../../ui/dialog/open-dialog-select/main';
import {HooksManagerDialog} from '../main';
import type {HooksDialogProps} from './types';
import {useHooksDialog} from './use-hooks-dialog';
import {LegacyHooksDetailView} from './views/detail-view';
import {LegacyHooksTabsView} from './views/tabs-view';

/** Primary `/hooks` dialog entry point; uses full HooksManagerDialog when supported, falling back to read-only OpenCode viewer. */
export function HooksDialog(props: HooksDialogProps) {
  return <HooksManagerDialog {...props} fallback={<LegacyHooksDialog {...props} />} />;
}

/** Read-only 1-column OpenCode fallback when backend only exposes `client.hooks()` snapshot. */
function LegacyHooksDialog(props: HooksDialogProps) {
  const controller = useHooksDialog(props);

  return (
    <Show
      when={controller.snapshot().supported}
      fallback={
        <OpenDialogSelect
          title={controller.t('Hooks', 'Hook')}
          subtitle={controller.t('Not implemented', 'Chưa được hỗ trợ')}
          filterable={false}
          options={[]}
          emptyText={controller.t(
            'No hooks configured. Hook execution is not supported by this backend.',
            'Chưa có hook được cấu hình. Backend này không hỗ trợ chạy hook.',
          )}
          detailLines={() => [
            controller.t('Hooks never grant tool permissions.', 'Hook không cấp quyền dùng công cụ.'),
          ]}
          width={controller.size.width}
          embedded={props.embedded}
          onClose={controller.closeDialog}
        />
      }
    >
      <Show
        when={controller.detailTarget()}
        keyed
        fallback={<LegacyHooksTabsView controller={controller} embedded={props.embedded} />}
      >
        {target => <LegacyHooksDetailView controller={controller} target={target} embedded={props.embedded} />}
      </Show>
    </Show>
  );
}
