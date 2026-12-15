/** @jsxImportSource @opentui/solid */
import {Match, Switch} from 'solid-js';
import type {HookEventName, HookHandlerType, HookSettingsScope} from '@cosmew/contracts';
import {useTranslateText} from '../../../contexts/ui-language';
import {OpenDialogPrompt} from '../../../ui/dialog/open-dialog-prompt';
import {OpenDialogSelect} from '../../../ui/dialog/open-dialog-select/main';
import {buildEventPickerOptions, buildHandlerTypePickerOptions, buildScopePickerOptions} from './keybindings';
import type {BuilderSubView, HookFormFieldId} from './state';

export interface HookFormSubViewProps {
  subView: BuilderSubView;
  event: HookEventName;
  scope: HookSettingsScope;
  handlerType: HookHandlerType;
  fieldValue: (id: HookFormFieldId) => string;
  width: number;
  embedded?: boolean;
  isActive: boolean;
  onSelectEvent: (event: HookEventName) => void;
  onSelectScope: (scope: HookSettingsScope) => void;
  onSelectHandlerType: (type: HookHandlerType) => void;
  onApplyField: (id: HookFormFieldId, value: string) => void;
  onBack: () => void;
}

export function HookFormSubView(props: HookFormSubViewProps) {
  const t = useTranslateText();

  return (
    <Switch>
      <Match when={props.subView.kind === 'event-picker'}>
        <OpenDialogSelect<HookEventName>
          title={t('Select Hook Event', 'Chọn sự kiện cho hook')}
          placeholder={t('Search 20 lifecycle hook events…', 'Tìm trong 20 sự kiện vòng đời của hook…')}
          current={props.event}
          options={buildEventPickerOptions(t)}
          selectLabel={t('choose', 'chọn')}
          closeLabel={t('esc back', 'esc quay lại')}
          onSelect={opt => props.onSelectEvent(opt.value)}
          width={props.width}
          embedded={props.embedded}
          isActive={props.isActive}
          onClose={props.onBack}
        />
      </Match>

      <Match when={props.subView.kind === 'scope-picker'}>
        <OpenDialogSelect<HookSettingsScope>
          title={t('Select Hook Scope', 'Chọn phạm vi cho hook')}
          filterable={false}
          current={props.scope}
          options={buildScopePickerOptions(t)}
          selectLabel={t('choose', 'chọn')}
          closeLabel={t('esc back', 'esc quay lại')}
          onSelect={opt => props.onSelectScope(opt.value)}
          width={props.width}
          embedded={props.embedded}
          isActive={props.isActive}
          onClose={props.onBack}
        />
      </Match>

      <Match when={props.subView.kind === 'type-picker'}>
        <OpenDialogSelect<HookHandlerType>
          title={t('Select Handler Type', 'Chọn loại bộ xử lý')}
          filterable={false}
          current={props.handlerType}
          options={buildHandlerTypePickerOptions(t)}
          selectLabel={t('choose', 'chọn')}
          closeLabel={t('esc back', 'esc quay lại')}
          onSelect={opt => props.onSelectHandlerType(opt.value)}
          width={props.width}
          embedded={props.embedded}
          isActive={props.isActive}
          onClose={props.onBack}
        />
      </Match>

      <Match when={props.subView.kind === 'text-prompt' ? props.subView : false}>
        {view => (
          <OpenDialogPrompt
            title={view().label}
            subtitle={`${props.event} · ${props.handlerType}`}
            description={view().description}
            placeholder={view().placeholder}
            initialValue={props.fieldValue(view().fieldId)}
            multiline={view().multiline}
            submitLabel={t('Apply', 'Áp dụng')}
            width={props.width}
            embedded={props.embedded}
            isActive={props.isActive}
            onConfirm={val => props.onApplyField(view().fieldId, val)}
            onCancel={props.onBack}
          />
        )}
      </Match>
    </Switch>
  );
}
