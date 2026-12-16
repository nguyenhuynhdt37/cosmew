/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal} from 'solid-js';
import type {ImageModelStatus} from '@cosmew/contracts';
import {useClientState} from '../../../contexts/client';
import {useOverlay} from '../../../contexts/overlay';
import {useTranslateText} from '../../../contexts/ui-language';
import {callClient} from '../../../platform/client-call';
import type {OpenDialogStatusNotice} from '../../../ui/dialog/open-dialog';
import {OpenDialogSelect} from '../../../ui/dialog/open-dialog-select/main';
import type {OpenDialogSelectOption} from '../../../ui/dialog/open-dialog-select/types';
import {useDialogSize, useDialogTask} from '../../../ui/dialog/picker-dialog';
import {buildImageModelOptions, imageModelSubtitle, type ImageModelChoice} from '../image-model-logic';

export interface ImageModelDialogProps {
  width?: number;
  initialQuery?: string;
  onChanged?: () => void;
  onClose?: () => void;
}

export function ImageModelDialog(props: ImageModelDialogProps) {
  const {client, revision} = useClientState();
  const overlay = useOverlay();
  const tr = useTranslateText();
  const size = useDialogSize(props);
  const task = useDialogTask();
  const [localRevision, setLocalRevision] = createSignal(0);

  const status = createMemo<ImageModelStatus>(() => {
    revision();
    localRevision();
    return client.imageModelStatus();
  });

  const subtitle = createMemo(() => imageModelSubtitle(status(), tr));

  const options = createMemo<OpenDialogSelectOption<ImageModelChoice>[]>(() => buildImageModelOptions(status(), tr));

  const currentValue = createMemo<ImageModelChoice | undefined>(() => options().find(option => option.current)?.value);

  const notice = createMemo<OpenDialogStatusNotice | undefined>(() => {
    if (task.busy()) {
      return {
        text: tr('Saving image model selection…', 'Đang lưu lựa chọn mô hình tạo ảnh…'),
        tone: 'info',
        busy: true,
      };
    }
    const message = task.message();
    return message ? {text: message, tone: 'error'} : undefined;
  });

  const handleClose = () => {
    if (props.onClose) props.onClose();
    else overlay.close();
  };

  const handleSelect = (option: OpenDialogSelectOption<ImageModelChoice>) => {
    void task.run(async () => {
      await callClient(client, 'selectImageModel', option.value);
      setLocalRevision(value => value + 1);
      props.onChanged?.();
      handleClose();
    });
  };

  return (
    <OpenDialogSelect
      title={tr('Image generation model', 'Mô hình tạo ảnh')}
      subtitle={subtitle()}
      searchInTitle={false}
      filterable={options().length > 0}
      initialQuery={props.initialQuery}
      placeholder={tr(
        'Filter by model, account, provider, or tier…',
        'Lọc theo mô hình, tài khoản, nhà cung cấp hoặc tầng…',
      )}
      options={options()}
      current={currentValue()}
      emptyText={tr(
        'No image-capable accounts signed in. Run /connect to sign in to Google Gemini, OpenAI, OpenRouter, xAI, or configure a gateway image model.',
        'Chưa đăng nhập tài khoản hỗ trợ tạo ảnh. Chạy /connect để đăng nhập Google Gemini, OpenAI, OpenRouter, xAI hoặc cấu hình gateway có mô hình ảnh.',
      )}
      noMatchText={tr('No matching image models', 'Không tìm thấy mô hình tạo ảnh phù hợp')}
      notice={notice()}
      selectLabel={active =>
        !active ? undefined : active.value === null ? tr('use auto', 'dùng tự động') : tr('pin model', 'ghim mô hình')
      }
      onSelect={handleSelect}
      onClose={handleClose}
      width={size.width}
      isActive={!task.busy()}
    />
  );
}
