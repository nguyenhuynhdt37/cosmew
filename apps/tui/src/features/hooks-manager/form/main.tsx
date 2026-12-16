/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import {OpenDialogSelect} from '../../../ui/dialog/open-dialog-select/main';
import {safeText} from '../../../ui/primitives/text-line';
import {HookFormSubView} from './fields';
import {isToggleOrEnumField, type HookFormFieldId} from './state';
import {useHookFormView, type HookFormViewProps} from './use-hook-form-view';

export type {HookFormViewProps} from './use-hook-form-view';

/** Trình tạo nhanh Quick Hook Builder 1 cột kiểu OpenCode, dựng hoàn toàn bằng OpenDialogSelect + OpenDialogPrompt. */
export function HookFormView(props: HookFormViewProps) {
  const f = useHookFormView(props);

  return (
    <Show
      when={f.subView().kind === 'main'}
      fallback={
        <HookFormSubView
          subView={f.subView()}
          event={f.values().event}
          scope={f.values().scope}
          handlerType={f.values().handlerType}
          fieldValue={f.fieldValue}
          width={props.width}
          embedded={props.embedded}
          isActive={props.isActive}
          onSelectEvent={f.selectEvent}
          onSelectScope={f.selectScope}
          onSelectHandlerType={f.selectHandlerType}
          onApplyField={f.applyFieldValue}
          onBack={f.closeSubView}
        />
      }
    >
      <OpenDialogSelect<HookFormFieldId>
        title={
          props.mode === 'edit'
            ? f.t(`Edit Hook · ${f.values().event}`, `Sửa hook · ${f.values().event}`)
            : f.t(`Add Hook · ${f.values().event}`, `Thêm hook · ${f.values().event}`)
        }
        subtitle={
          props.preset?.sourceLabel && props.mode === 'add'
            ? f.t(`From ${safeText(props.preset.sourceLabel)}`, `Nguồn: ${safeText(props.preset.sourceLabel)}`)
            : undefined
        }
        filterable={false}
        options={f.options()}
        notice={f.effectiveNotice()}
        detailLines={() => f.detailLines()}
        spaceMode="always"
        spaceLabel={active => (isToggleOrEnumField(active?.value) ? f.t('cycle', 'đổi') : undefined)}
        onSpace={opt => {
          if (!props.busy && isToggleOrEnumField(opt.value)) f.cycleField(opt.value);
        }}
        selectLabel={active => {
          const id = active?.value;
          if (!id) return undefined;
          if (id === 'action-save') return f.t('save', 'lưu');
          if (id === 'action-test') return 'test';
          if (id === 'async' || id === 'onFailure' || id === 'enabled') return f.t('toggle', 'bật/tắt');
          return f.t('edit', 'sửa');
        }}
        closeLabel={f.t('esc back', 'esc quay lại')}
        onSelect={opt => f.activateField(opt.value)}
        keybinds={f.keybinds()}
        width={props.width}
        embedded={props.embedded}
        isActive={props.isActive}
        onClose={props.onCancel}
      />
    </Show>
  );
}
