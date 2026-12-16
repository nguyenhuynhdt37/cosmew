/** @jsxImportSource @opentui/solid */
import {useTranslateText} from '../../../contexts/ui-language';
import {OpenDialogConfirm} from '../../../ui/dialog/open-dialog-confirm';

export function DiscardForm(props: {
  width: number;
  embedded?: boolean;
  title?: string;
  message?: string;
  keep: () => void;
  discard: () => void;
}) {
  const tr = useTranslateText();
  return (
    <OpenDialogConfirm
      width={props.width}
      embedded={props.embedded}
      title={props.title ?? tr('Discard this draft?', 'Bỏ bản nháp này?')}
      message={props.message ?? tr('Your unsaved changes will be lost.', 'Các thay đổi chưa lưu sẽ bị mất.')}
      confirmLabel={tr('Discard draft', 'Bỏ bản nháp')}
      cancelLabel={tr('Keep editing', 'Tiếp tục chỉnh sửa')}
      confirmTone="warning"
      defaultFocus="cancel"
      onConfirm={props.discard}
      onCancel={props.keep}
    />
  );
}
