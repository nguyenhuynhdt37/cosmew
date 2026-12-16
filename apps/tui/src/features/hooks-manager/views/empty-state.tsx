/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import {useTranslateText} from '../../../contexts/ui-language';
import {OpenDialogSelect} from '../../../ui/dialog/open-dialog-select/main';

export interface HooksEmptyStateProps {
  loadError: string;
  unsupported: boolean;
  initialLoading: boolean;
  width: number;
  embedded?: boolean;
  onRetry: () => void;
  onClose: () => void;
}

/** Trạng thái đang tải, chưa hỗ trợ và fallback thử lại lúc tải đầu trước khi có snapshot hook. */
export function HooksEmptyStateView(props: HooksEmptyStateProps) {
  const t = useTranslateText();

  return (
    <Show
      when={props.loadError}
      fallback={
        <OpenDialogSelect
          title={t('Hooks', 'Hook')}
          options={[]}
          loading={!props.unsupported}
          loadingText={t('Loading hooks…', 'Đang tải hook…')}
          emptyText={t('Hook management is not supported by this backend.', 'Backend này không hỗ trợ quản lý hook.')}
          filterable={false}
          width={props.width}
          embedded={props.embedded}
          onClose={props.onClose}
        />
      }
    >
      {err => (
        <OpenDialogSelect
          title={t('Hooks', 'Hook')}
          options={[
            {
              id: 'retry',
              value: 'retry',
              title: t('Retry loading hooks', 'Thử tải hook lại'),
              description: t(
                'Re-fetch lifecycle hooks snapshot from backend',
                'Tải lại trạng thái hook vòng đời từ backend',
              ),
              footer: t('Retry', 'Thử lại'),
              footerTone: 'accent',
            },
          ]}
          loading={props.initialLoading}
          loadingText={t('Loading hooks…', 'Đang tải hook…')}
          notice={{text: err(), tone: 'error'}}
          filterable={false}
          selectLabel={t('retry', 'thử lại')}
          keybinds={[
            {
              id: 'retry',
              chord: 'ctrl+r',
              title: t('retry', 'thử lại'),
              onTrigger: () => props.onRetry(),
            },
          ]}
          onSelect={() => props.onRetry()}
          width={props.width}
          embedded={props.embedded}
          onClose={props.onClose}
        />
      )}
    </Show>
  );
}
