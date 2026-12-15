/** @jsxImportSource @opentui/solid */
import type {JSX} from 'solid-js';
import type {ModelInfo, Provider} from '@cosmew/contracts';
import type {UiLanguage} from '@cosmew/sdk';
import {TextLine} from '../../../ui/primitives/text-line';
import {Dialog, PickerDialog, TextEntry} from '../../../ui/dialog/picker-dialog';
import type {ModelsViewModel} from '../hooks/use-models';
import {effortNotice, hasBudgetHint, levelsFor} from '../logic';
import type {EffortTarget, ModelsDialogProps, PendingAccountSwitch, TranslateFn} from '../types';

export function BudgetHint(props: {t: TranslateFn; model?: ModelInfo | null; provider?: Provider | null}) {
  return hasBudgetHint(props.model, props.provider) ? (
    <TextLine wrap="truncate-end">
      {props.t('Budget-based thinking: level sets the token budget', 'Mức suy luận quyết định ngân sách token')}
    </TextLine>
  ) : null;
}

export function PendingSwitchDialog(props: {
  dialogProps: ModelsDialogProps;
  switching: PendingAccountSwitch;
  message: string | undefined;
  t: TranslateFn;
  onCancel: () => void;
  onConfirm: (continueHistory: boolean) => void;
}) {
  return (
    <PickerDialog
      title={`${props.t('Switch to', 'Chuyển sang')} ${props.switching.providerName} · ${props.switching.modelId}`}
      {...props.dialogProps}
      filterable={false}
      initialItem="cancel"
      message={props.message}
      hint={props.t('↑/↓ move · Enter confirm · Esc back', '↑/↓ di chuyển · Enter xác nhận · Esc quay lại')}
      onCancel={props.onCancel}
      items={[
        {
          id: 'fresh',
          label: props.t('Start fresh conversation', 'Bắt đầu hội thoại mới'),
          description: props.t(
            'Starts new context; previous chat is kept in /resume',
            'Bắt đầu ngữ cảnh mới. Vẫn có thể mở phiên cũ bằng /resume.',
          ),
        },
        {
          id: 'continue',
          label: props.t('Continue current conversation', 'Tiếp tục hội thoại hiện tại'),
          description: props.t(
            'Transfers committed chat history to this account',
            'Chuyển lịch sử hội thoại đã lưu sang tài khoản này',
          ),
        },
        {
          id: 'cancel',
          label: props.t('Cancel', 'Hủy'),
        },
      ]}
      onSelect={item => {
        if (item.id === 'cancel') {
          props.onCancel();
          return;
        }
        props.onConfirm(item.id === 'continue');
      }}
    >
      <TextLine>{`Account: ${props.switching.accountAlias ?? props.switching.providerName}`}</TextLine>
    </PickerDialog>
  );
}

export function ManualModelDialog(props: {
  dialogProps: ModelsDialogProps;
  message: string | undefined;
  t: TranslateFn;
  onCancel: () => void;
  onSubmit: (value: string) => void;
}) {
  return (
    <Dialog
      title={props.t('Manual model ID', 'Nhập mã mô hình')}
      {...props.dialogProps}
      onClose={props.onCancel}
      message={props.message}
    >
      <TextEntry
        label={props.t('Model ID', 'Mã mô hình')}
        maxLength={200}
        stripWhitespace
        hint={props.t('Enter save model · Esc back', 'Enter lưu mô hình · Esc quay lại')}
        onCancel={props.onCancel}
        onSubmit={props.onSubmit}
      />
    </Dialog>
  );
}

export function ModelEffortSubDialog(props: {
  dialogProps: ModelsDialogProps;
  target: EffortTarget;
  provider: Provider | undefined;
  taskMessage: string | undefined;
  loading: boolean;
  language: UiLanguage;
  t: TranslateFn;
  onCancel: () => void;
  onHighlight: (id: string) => void;
  onSelect: (effortId: string) => void;
}) {
  return (
    <PickerDialog
      title={`${props.t('Effort', 'Mức suy luận')} · ${props.target.model.id}`}
      {...props.dialogProps}
      filterable={false}
      message={
        props.taskMessage ||
        (props.loading
          ? props.t('Loading effort levels…', 'Đang tải các mức suy luận…')
          : effortNotice(props.target.model, props.provider, props.language))
      }
      hint={props.t(
        '↑/↓ move · Enter select · Ctrl+S session only · Esc back',
        '↑/↓ di chuyển · Enter chọn · Ctrl+S chỉ phiên này · Esc quay lại',
      )}
      onCancel={props.onCancel}
      items={[
        {
          id: 'default',
          label: props.t('Auto · provider default', 'Tự động · theo nhà cung cấp'),
        },
        ...levelsFor(props.target.model).map(id => ({
          id,
          label: id,
        })),
        {
          id: 'back',
          label: props.t('Back to models', 'Về danh sách mô hình'),
        },
      ]}
      onHighlight={item => props.onHighlight(item.id)}
      onSelect={item => (item.id === 'back' ? props.onCancel() : props.onSelect(item.id))}
    >
      <BudgetHint t={props.t} model={props.target.model} provider={props.provider} />
    </PickerDialog>
  );
}

export function renderModelsSubDialog(dialogProps: ModelsDialogProps, vm: ModelsViewModel): JSX.Element | null {
  const switching = vm.pendingSwitch();
  if (switching) {
    return (
      <PendingSwitchDialog
        dialogProps={dialogProps}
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
        dialogProps={dialogProps}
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
        dialogProps={dialogProps}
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
  return null;
}
