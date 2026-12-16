/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import {OpenDialogSelect} from '../../../ui/dialog/open-dialog-select/main';
import {HooksManagerDialog} from '../main';
import type {HooksDialogProps} from './types';
import {useHooksDialog} from './use-hooks-dialog';
import {LegacyHooksDetailView} from './views/detail-view';
import {LegacyHooksTabsView} from './views/tabs-view';

/** Điểm vào hộp thoại `/hooks` chính; dùng HooksManagerDialog đầy đủ khi được hỗ trợ, fallback về trình xem OpenCode chỉ đọc. */
export function HooksDialog(props: HooksDialogProps) {
  return <HooksManagerDialog {...props} fallback={<LegacyHooksDialog {...props} />} />;
}

/** Bản fallback OpenCode 1 cột chỉ đọc khi backend chỉ cung cấp snapshot `client.hooks()`. */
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
