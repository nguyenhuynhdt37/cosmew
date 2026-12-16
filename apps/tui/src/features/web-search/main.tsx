/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import {OpenDialogPrompt} from '../../ui/dialog/open-dialog-prompt';
import {OpenDialogSelect} from '../../ui/dialog/open-dialog-select/main';
import {useWebSearchDialog} from './hooks/use-web-search-dialog';
import type {WebSearchDialogProps} from './types';

export {formatWebSearchConfigValue, formatWebSearchStatusNotice} from './logic';
export type {WebSearchDialogProps} from './types';

/** Hộp thoại cấu hình Web Search: chọn provider ưu tiên, lưu/xóa API key trong SecureVault và kiểm tra kết nối. */
export function WebSearchDialog(props: WebSearchDialogProps) {
  const vm = useWebSearchDialog(props);

  return (
    <Show
      when={vm.promptTarget()}
      fallback={
        <OpenDialogSelect
          title={vm.tr('Web Search', 'Tìm kiếm Web')}
          subtitle={vm.subtitle()}
          searchInTitle={false}
          filterable={true}
          initialQuery={props.initialQuery}
          placeholder={vm.tr(
            'Filter providers (Exa, Tavily, Firecrawl, Parallel)…',
            'Lọc nhà cung cấp (Exa, Tavily, Firecrawl, Parallel)…',
          )}
          options={vm.options()}
          current={vm.currentValue()}
          noMatchText={vm.tr('No matching search providers', 'Không tìm thấy nhà cung cấp phù hợp')}
          notice={vm.notice()}
          selectLabel={vm.selectLabel}
          keybinds={vm.keybinds()}
          onSelect={vm.handleSelect}
          onClose={vm.handleClose}
          width={vm.size.width}
          isActive={!vm.task.busy()}
        />
      }
    >
      {target => (
        <OpenDialogPrompt
          title={vm.tr(`${target().label} API Key`, `Khóa API ${target().label}`)}
          subtitle={target().endpoint}
          description={[
            vm.tr(
              `Saved encrypted in SecureVault (takes precedence over ${target().envVar} and is never written to settings.json).`,
              `Lưu mã hóa trong SecureVault (ưu tiên hơn ${target().envVar} và không bao giờ ghi ra settings.json).`,
            ),
            vm.tr(
              'Applies immediately to the active session and subagents without restarting.',
              'Áp dụng ngay cho phiên hiện tại và subagent mà không cần khởi động lại.',
            ),
          ]}
          placeholder={vm.tr(`Paste ${target().envVar}…`, `Dán ${target().envVar}…`)}
          masked={true}
          maxLength={4096}
          submitLabel={
            target().activateAfterSave ? vm.tr('save & select', 'lưu & chọn') : vm.tr('save key', 'lưu khóa')
          }
          error={vm.promptError()}
          busy={vm.task.busy()}
          busyText={vm.busyLabel()}
          width={vm.size.width}
          onConfirm={vm.handleConfirmKey}
          onCancel={vm.cancelPrompt}
        />
      )}
    </Show>
  );
}
