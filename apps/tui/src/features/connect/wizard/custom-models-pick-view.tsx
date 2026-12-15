/** @jsxImportSource @opentui/solid */
import type {ModelInfo} from '@cosmew/contracts';
import {createMemo, createSignal, Show, type JSX} from 'solid-js';
import {useTerminalSize} from '../../../contexts/terminal-size';
import {useUiText} from '../../../contexts/ui-language';
import {BreadcrumbBar} from '../../../ui/layout/action-bar';
import {ListPicker, type PickerItem} from '../../../ui/input/list-picker';
import {MasterDetailPane, canSplitMasterDetail} from '../../../ui/layout/master-detail';
import {useDialogRows} from '../../../ui/dialog/dialog-layout';
import {Dialog, PickerDialog, useDialogSize, type DialogProps} from '../../../ui/dialog/picker-dialog';
import {modelLimitsLabel} from '../../models/logic';
import type {ConnectProviderState} from '../types';
import {CustomProviderSummaryCard} from './custom-summary-card';

export function CustomModelsPickView(props: {
  title: string;
  dialogProps: DialogProps;
  state?: ConnectProviderState;
  hasCustomApiKey?: boolean;
  busy?: boolean;
  onboardingStep?: string;
  visibleRows?: number;
  footer?: JSX.Element;
  hint: string | false | undefined;
  message: string | undefined;
  models: readonly ModelInfo[];
  onCancel: () => void;
  onSelectId: (id: string) => void;
}) {
  const terminal = useTerminalSize();
  const dialogRows = useDialogRows();
  const size = useDialogSize(props.dialogProps);
  const copy = useUiText(
    {
      useAll: (count: number) => `Use all ${count} fetched models`,
      save: 'Save full list and select the first model',
      quick: 'Quick save',
      fetched: 'Fetched models',
      manual: 'Enter model IDs manually',
      other: 'Other',
      search: 'Search fetched models',
      back: 'Back',
    },
    {
      useAll: (count: number) => `Dùng cả ${count} mô hình đã tải`,
      save: 'Lưu danh sách và chọn mô hình đầu tiên',
      quick: 'Lưu nhanh',
      fetched: 'Mô hình đã tải',
      manual: 'Nhập ID mô hình thủ công',
      other: 'Khác',
      search: 'Tìm trong các mô hình đã tải',
      back: 'Quay lại',
    },
  );
  const [highlightedId, setHighlightedId] = createSignal<string>();

  const items = createMemo<PickerItem[]>(() => [
    {
      id: '__all',
      label: copy().useAll(props.models.length),
      description: copy().save,
      group: copy().quick,
    },
    ...props.models.map(model => ({
      id: model.id,
      label: model.id,
      description: modelLimitsLabel(model) || model.name,
      keywords: `${model.id} ${model.name}`,
      group: copy().fetched,
    })),
    {
      id: '__manual',
      label: copy().manual,
      group: copy().other,
    },
  ]);

  const highlightedModel = createMemo(() => {
    const id = highlightedId();
    return id ? props.models.find(m => m.id === id) : undefined;
  });

  const canSplit = () =>
    !props.onboardingStep &&
    Boolean(props.state) &&
    canSplitMasterDetail(Math.max(20, size.width - 4), dialogRows() ?? terminal().rows, 88, 18);

  return (
    <Show
      when={canSplit()}
      fallback={
        <PickerDialog
          title={props.title}
          {...props.dialogProps}
          step={props.onboardingStep}
          visibleRows={props.visibleRows}
          footer={props.footer}
          filterable
          showSearch
          placeholder={copy().search}
          hint={props.hint}
          message={props.message}
          onCancel={props.onCancel}
          items={items()}
          onSelect={item => props.onSelectId(item.id)}
        >
          <Show when={!props.onboardingStep}>
            <BreadcrumbBar
              backLabel={copy().back}
              current={props.title}
              onBack={props.onCancel}
              isActive={!props.busy}
              compact={size.width < 52}
            />
          </Show>
        </PickerDialog>
      }
    >
      <Dialog
        title={props.title}
        {...props.dialogProps}
        visibleRows={props.visibleRows ?? size.visibleRows}
        footer={props.footer}
        message={props.message}
      >
        <BreadcrumbBar
          backLabel={copy().back}
          current={props.title}
          onBack={props.onCancel}
          isActive={!props.busy}
          compact={size.width < 52}
        />
        <MasterDetailPane
          width={Math.max(20, size.width - 4)}
          rows={dialogRows() ?? terminal().rows}
          minSplitWidth={88}
          minSplitRows={18}
          masterRatio={0.5}
          masterMin={42}
          arrowFocus={false}
          master={() => (
            <ListPicker
              items={items()}
              isActive={!props.busy}
              filterable
              showSearch
              placeholder="Search fetched models"
              visibleRows={props.visibleRows ?? size.visibleRows}
              hint={props.hint ?? undefined}
              onHighlight={item => setHighlightedId(item.id)}
              onCancel={props.onCancel}
              onSelect={item => props.onSelectId(item.id)}
            />
          )}
          detail={detailWidth => (
            <CustomProviderSummaryCard
              state={props.state!}
              width={detailWidth}
              hasCustomApiKey={props.hasCustomApiKey}
              highlightedModel={highlightedModel()}
            />
          )}
        />
      </Dialog>
    </Show>
  );
}
