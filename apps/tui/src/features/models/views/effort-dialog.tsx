/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal} from 'solid-js';
import {callClient} from '../../../platform/client-call';
import {useClient} from '../../../contexts/client';
import {createKeybindings as useKeybindings} from '../../../contexts/keymap';
import {useOverlay} from '../../../contexts/overlay';
import {useTranslateText, useUiLanguage} from '../../../contexts/ui-language';
import {PickerDialog, useDialogRefresh, useDialogTask} from '../../../ui/dialog/picker-dialog';
import {effortNotice, levelsFor} from '../logic';
import type {ModelsDialogProps} from '../types';
import {useEffortMetadata} from '../hooks/use-effort-metadata';
import {BudgetHint} from './model-subdialogs';

export function EffortDialog(props: ModelsDialogProps) {
  const client = useClient();
  const t = useTranslateText();
  const {language} = useUiLanguage();
  const {revision} = useDialogRefresh();
  const status = createMemo(() => {
    revision();
    return client.status();
  });
  const loading = useEffortMetadata(
    () => status().activeAccount?.id,
    () => status().activeModel?.id,
    () => status().activeModel ?? undefined,
  );
  const router = useOverlay();
  const task = useDialogTask();
  const efforts = createMemo(() => levelsFor(status().activeModel));
  const levels = createMemo(() => ['default', ...efforts()]);
  const [slider, setSlider] = createSignal(Math.max(0, levels().indexOf(status().reasoningEffort ?? 'default')));
  const apply = (id: string, sessionOnly = false) =>
    void task.run(async () => {
      if (props.isStreaming) {
        task.setMessage(t('Cancel the active response first.', 'Hãy dừng lượt đang chạy trước.'));
        return;
      }
      await callClient(client, 'setReasoningEffort', id, sessionOnly ? {scope: 'session'} : undefined);
      props.onChanged?.();
      router.close();
    });

  // Enter saves the preference; s applies only to this session.
  useKeybindings(
    {
      EffortSlider: {
        'effort:decrease': () => {
          setSlider(at => Math.max(0, at - 1));
        },
        'effort:increase': () => {
          setSlider(at => Math.min(levels().length - 1, at + 1));
        },
        'effort:confirm': () => apply(levels()[Math.min(slider(), levels().length - 1)]!),
        'effort:sessionOnly': () => apply(levels()[Math.min(slider(), levels().length - 1)]!, true),
      },
    },
    {isActive: () => !task.busy()},
  );

  return (
    <PickerDialog
      title={t('Reasoning effort', 'Mức suy luận')}
      {...props}
      message={
        task.message() ||
        (loading()
          ? t('Loading effort levels…', 'Đang tải các mức suy luận…')
          : effortNotice(status().activeModel, status().activeProvider, language()))
      }
      hint={
        efforts().length
          ? t(
              '←/→ to adjust · Enter to save · s session only · Esc to cancel',
              '←/→ điều chỉnh · Enter lưu · s chỉ phiên này · Esc hủy',
            )
          : t('Enter to reset · s session only · Esc to cancel', 'Enter đặt lại · s chỉ phiên này · Esc hủy')
      }
      filterable={false}
      cursor={slider()}
      onCursorChange={setSlider}
      items={[
        {
          id: 'default',
          label: t('Auto · provider default', 'Tự động · theo nhà cung cấp'),
          current: !status().reasoningEffort || status().reasoningEffort === 'default',
        },
        ...efforts().map(id => ({
          id,
          label: id,
          current: status().reasoningEffort === id,
        })),
      ]}
      onSelect={item =>
        void task.run(async () => {
          if (props.isStreaming) {
            task.setMessage(t('Cancel the active response first.', 'Hãy dừng lượt đang chạy trước.'));
            return;
          }
          await callClient(client, 'setReasoningEffort', item.id);
          props.onChanged?.();
          router.close();
        })
      }
    >
      <BudgetHint t={t} model={status().activeModel} provider={status().activeProvider} />
    </PickerDialog>
  );
}
