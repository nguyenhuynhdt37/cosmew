/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createSignal, Show} from 'solid-js';
import {
  HOOK_UNBLOCKABLE_EVENTS,
  type HookEventName,
  type HookHandlerDefinition,
  type ManagedHookView,
} from '@cosmew/contracts';
import {useTranslateText} from '../../../contexts/ui-language';
import {OpenDialogSelect} from '../../../ui/dialog/open-dialog-select/main';
import {safeText} from '../../../ui/primitives/text-line';
import type {OpenDialogStatusNotice} from '../../../ui/dialog/open-dialog';
import type {HookFormDraftPreset, HookFormSavePayload} from '../types';
import {HookFormSubView} from './fields';
import {buildHookFormKeybinds, getFieldPromptSpec} from './keybindings';
import {buildHookFormOptions} from './options';
import {
  canBlockHookEvent,
  deriveInitialValues,
  HANDLER_TYPES,
  isToggleOrEnumField,
  SCOPES,
  supportsAsyncHandler,
  type BuilderSubView,
  type HookFormFieldId,
  type HookFormValues,
} from './state';
import {buildHookFormDetailLines, buildValidatedDraft} from './validate';

export interface HookFormViewProps {
  mode: 'add' | 'edit';
  editingHook?: ManagedHookView;
  preset?: HookFormDraftPreset;
  width: number;
  embedded?: boolean;
  busy: boolean;
  isActive: boolean;
  notice?: OpenDialogStatusNotice;
  onSave: (payload: HookFormSavePayload) => void;
  onTestDraft: (draft: {
    id?: string;
    event: HookEventName;
    matcher?: string;
    definition: HookHandlerDefinition;
  }) => void;
  onOpenPasteJson?: () => void;
  onCancel: () => void;
}

const TEXT_FIELD_KEY: Partial<Record<HookFormFieldId, keyof HookFormValues>> = {
  matcher: 'matcher',
  command: 'command',
  httpUrl: 'httpUrl',
  httpHeaders: 'httpHeaders',
  httpEnvVars: 'httpEnvVars',
  prompt: 'prompt',
  model: 'model',
  mcpServer: 'mcpServer',
  mcpTool: 'mcpTool',
  mcpInput: 'mcpInput',
  statusMessage: 'statusMessage',
  timeout: 'timeoutSec',
};

/** 1-column OpenCode Quick Hook Builder built entirely on OpenDialogSelect + OpenDialogPrompt. */
export function HookFormView(props: HookFormViewProps) {
  const t = useTranslateText();
  const [values, setValues] = createSignal<HookFormValues>(
    deriveInitialValues(props.mode, props.editingHook, props.preset),
  );
  const [submitError, setSubmitError] = createSignal('');
  const [subView, setSubView] = createSignal<BuilderSubView>({kind: 'main'});

  createEffect(() => {
    const preset = props.preset;
    if (props.mode !== 'add' || !preset) return;
    setValues(deriveInitialValues('add', undefined, preset));
    setSubmitError('');
    setSubView({kind: 'main'});
  });

  const handleSave = () => {
    if (props.busy) return;
    const current = values();
    const built = buildValidatedDraft(current, t);
    if (!built.ok) {
      setSubmitError(built.errors[0] ?? t('Please complete all required fields.', 'Hãy điền tất cả trường bắt buộc.'));
      return;
    }
    setSubmitError('');
    props.onSave({
      mode: props.mode,
      id: props.editingHook?.id,
      scope: current.scope,
      event: current.event,
      matcher: built.matcher,
      definition: built.definition,
    });
  };

  const handleTest = () => {
    if (props.busy) return;
    const current = values();
    const built = buildValidatedDraft(current, t);
    if (!built.ok) {
      setSubmitError(
        built.errors[0] ??
          t('Fix validation errors before running a test.', 'Hãy sửa lỗi cấu hình trước khi chạy thử.'),
      );
      return;
    }
    setSubmitError('');
    props.onTestDraft({
      id: props.editingHook?.id,
      event: current.event,
      matcher: built.matcher,
      definition: built.definition,
    });
  };

  const fieldValue = (id: HookFormFieldId): string => {
    const key = TEXT_FIELD_KEY[id];
    if (!key) return '';
    const v = values()[key];
    return typeof v === 'string' ? v : '';
  };

  const applyFieldValue = (id: HookFormFieldId, val: string) => {
    setSubmitError('');
    const key = TEXT_FIELD_KEY[id];
    if (key) {
      setValues(prev => ({...prev, [key]: val}));
    }
    setSubView({kind: 'main'});
  };

  const cycleField = (id: HookFormFieldId) => {
    setSubmitError('');
    setValues(prev => {
      if (id === 'scope') {
        const idx = SCOPES.indexOf(prev.scope);
        return {...prev, scope: SCOPES[(idx + 1) % SCOPES.length]!};
      }
      if (id === 'handlerType') {
        const idx = HANDLER_TYPES.indexOf(prev.handlerType);
        const next = HANDLER_TYPES[(idx + 1) % HANDLER_TYPES.length]!;
        return {...prev, handlerType: next, isAsync: supportsAsyncHandler(next) ? prev.isAsync : false};
      }
      if (id === 'async') {
        const next = !prev.isAsync;
        return {...prev, isAsync: next, onFailure: next ? 'continue' : prev.onFailure};
      }
      if (id === 'onFailure') {
        if (!canBlockHookEvent(prev.event) || (supportsAsyncHandler(prev.handlerType) && prev.isAsync)) {
          return {...prev, onFailure: 'continue'};
        }
        return {...prev, onFailure: prev.onFailure === 'block' ? 'continue' : 'block'};
      }
      if (id === 'enabled') {
        return {...prev, enabled: !prev.enabled};
      }
      return prev;
    });
  };

  const activateField = (id: HookFormFieldId) => {
    if (props.busy) return;
    setSubmitError('');
    if (id === 'action-save') {
      handleSave();
      return;
    }
    if (id === 'action-test') {
      handleTest();
      return;
    }
    if (id === 'event') {
      setSubView({kind: 'event-picker'});
      return;
    }
    if (id === 'scope') {
      setSubView({kind: 'scope-picker'});
      return;
    }
    if (id === 'handlerType') {
      setSubView({kind: 'type-picker'});
      return;
    }
    if (id === 'async' || id === 'onFailure' || id === 'enabled') {
      cycleField(id);
      return;
    }
    const spec = getFieldPromptSpec(id, values().event, values().handlerType, t);
    if (spec) {
      setSubView({kind: 'text-prompt', fieldId: id, ...spec});
    }
  };

  const options = createMemo(() => buildHookFormOptions(values(), props.mode, t));
  const detailLines = createMemo(() => buildHookFormDetailLines(values(), t));
  const effectiveNotice = createMemo<OpenDialogStatusNotice | undefined>(() =>
    submitError() ? {text: submitError(), tone: 'error'} : props.notice,
  );
  const keybinds = createMemo(() =>
    buildHookFormKeybinds({
      mode: props.mode,
      busy: props.busy,
      t,
      onSave: handleSave,
      onTest: handleTest,
      onOpenPasteJson: props.onOpenPasteJson,
    }),
  );

  return (
    <Show
      when={subView().kind === 'main'}
      fallback={
        <HookFormSubView
          subView={subView()}
          event={values().event}
          scope={values().scope}
          handlerType={values().handlerType}
          fieldValue={fieldValue}
          width={props.width}
          embedded={props.embedded}
          isActive={props.isActive}
          onSelectEvent={ev => {
            setValues(prev => ({
              ...prev,
              event: ev,
              onFailure: HOOK_UNBLOCKABLE_EVENTS.has(ev) ? 'continue' : prev.onFailure,
            }));
            setSubView({kind: 'main'});
          }}
          onSelectScope={sc => {
            setValues(prev => ({...prev, scope: sc}));
            setSubView({kind: 'main'});
          }}
          onSelectHandlerType={next => {
            setValues(prev => ({
              ...prev,
              handlerType: next,
              isAsync: supportsAsyncHandler(next) ? prev.isAsync : false,
            }));
            setSubView({kind: 'main'});
          }}
          onApplyField={applyFieldValue}
          onBack={() => setSubView({kind: 'main'})}
        />
      }
    >
      <OpenDialogSelect<HookFormFieldId>
        title={
          props.mode === 'edit'
            ? t(`Edit Hook · ${values().event}`, `Sửa hook · ${values().event}`)
            : t(`Add Hook · ${values().event}`, `Thêm hook · ${values().event}`)
        }
        subtitle={
          props.preset?.sourceLabel && props.mode === 'add'
            ? t(`From ${safeText(props.preset.sourceLabel)}`, `Nguồn: ${safeText(props.preset.sourceLabel)}`)
            : undefined
        }
        filterable={false}
        options={options()}
        notice={effectiveNotice()}
        detailLines={() => detailLines()}
        spaceMode="always"
        spaceLabel={active => (isToggleOrEnumField(active?.value) ? t('cycle', 'đổi') : undefined)}
        onSpace={opt => {
          if (!props.busy && isToggleOrEnumField(opt.value)) cycleField(opt.value);
        }}
        selectLabel={active => {
          const id = active?.value;
          if (!id) return undefined;
          if (id === 'action-save') return t('save', 'lưu');
          if (id === 'action-test') return 'test';
          if (id === 'async' || id === 'onFailure' || id === 'enabled') return t('toggle', 'bật/tắt');
          return t('edit', 'sửa');
        }}
        closeLabel={t('esc back', 'esc quay lại')}
        onSelect={opt => activateField(opt.value)}
        keybinds={keybinds()}
        width={props.width}
        embedded={props.embedded}
        isActive={props.isActive}
        onClose={props.onCancel}
      />
    </Show>
  );
}
