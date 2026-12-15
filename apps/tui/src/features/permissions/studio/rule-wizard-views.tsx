/** @jsxImportSource @opentui/solid */
import type {PermissionRuleEffect, PermissionSettingsScope} from '@cosmew/contracts';
import {useTranslateText} from '../../../contexts/ui-language';
import {BreadcrumbBar} from '../../../ui/layout/action-bar';
import {Dialog, PickerDialog, TextEntry} from '../../../ui/dialog/picker-dialog';
import type {PendingRuleRemoval} from '../types';
import {getEffectLabel, getScopeLabel} from './rules-list-model';

export interface AddRuleEffectViewProps {
  width: number;
  visibleRows: number;
  message?: string;
  narrow: boolean;
  busy: boolean;
  onChooseEffect: (effect: PermissionRuleEffect) => void;
  onBack: () => void;
}

export function AddRuleEffectView(props: AddRuleEffectViewProps) {
  const tr = useTranslateText();
  return (
    <PickerDialog
      title={tr('Add rule: choose rule type', 'Thêm quy tắc: chọn loại')}
      width={props.width}
      visibleRows={props.visibleRows}
      message={props.message}
      filterable={false}
      items={[
        {
          id: 'allow',
          label: getEffectLabel('allow', tr),
          description: tr('Run matching tools without asking', 'Chạy công cụ khớp quy tắc và bỏ qua bước hỏi'),
        },
        {
          id: 'ask',
          label: getEffectLabel('ask', tr),
          description: tr('Always prompt before running', 'Luôn hỏi trước khi chạy'),
        },
        {
          id: 'deny',
          label: getEffectLabel('deny', tr),
          description: tr('Always block matching tools', 'Luôn chặn công cụ khớp quy tắc'),
        },
      ]}
      onSelect={item => props.onChooseEffect(item.id as PermissionRuleEffect)}
    >
      <BreadcrumbBar
        backLabel={tr('Permissions', 'Quyền')}
        current={tr('Add rule', 'Thêm quy tắc')}
        onBack={props.onBack}
        compact={props.narrow}
        isActive={!props.busy}
      />
    </PickerDialog>
  );
}

export interface AddRuleScopeViewProps {
  effect: PermissionRuleEffect;
  width: number;
  visibleRows: number;
  message?: string;
  narrow: boolean;
  busy: boolean;
  onChooseScope: (scope: PermissionSettingsScope) => void;
  onBack: () => void;
}

export function AddRuleScopeView(props: AddRuleScopeViewProps) {
  const tr = useTranslateText();
  return (
    <PickerDialog
      title={tr(
        `Add ${props.effect} rule: which settings file?`,
        `Thêm quy tắc ${getEffectLabel(props.effect, tr)}: chọn tệp cấu hình`,
      )}
      width={props.width}
      visibleRows={props.visibleRows}
      message={props.message}
      filterable={false}
      items={(['local', 'project', 'user'] as const).map(scope => ({
        id: scope,
        label: getScopeLabel(scope, tr),
        description:
          scope === 'local'
            ? tr(
                '.cosmew/settings.local.json (this project, not shared)',
                '.cosmew/settings.local.json (riêng cho bạn trong dự án này)',
              )
            : scope === 'project'
              ? tr(
                  '.cosmew/settings.json (this project, shared with the repository)',
                  '.cosmew/settings.json (dùng chung trong kho mã này)',
                )
              : tr('~/.cosmew/settings.json (all projects)', '~/.cosmew/settings.json (tất cả dự án)'),
      }))}
      onSelect={item => props.onChooseScope(item.id as PermissionSettingsScope)}
    >
      <BreadcrumbBar
        backLabel={tr('Permissions', 'Quyền')}
        current={tr(`Add ${props.effect} rule`, `Thêm quy tắc ${getEffectLabel(props.effect, tr)}`)}
        onBack={props.onBack}
        compact={props.narrow}
        isActive={!props.busy}
      />
    </PickerDialog>
  );
}

export interface AddRulePatternViewProps {
  effect: PermissionRuleEffect;
  scope: PermissionSettingsScope;
  width: number;
  visibleRows: number;
  message?: string;
  narrow: boolean;
  busy: boolean;
  onSubmit: (rule: string) => void;
  onCancel: () => void;
}

export function AddRulePatternView(props: AddRulePatternViewProps) {
  const tr = useTranslateText();
  return (
    <Dialog
      title={tr(
        `Add ${props.effect} rule (${props.scope})`,
        `Thêm quy tắc ${getEffectLabel(props.effect, tr)} (${getScopeLabel(props.scope, tr)})`,
      )}
      width={props.width}
      visibleRows={props.visibleRows}
      message={props.message}
    >
      <BreadcrumbBar
        backLabel={tr('Permissions', 'Quyền')}
        current={tr(
          `Add ${props.effect} rule (${props.scope})`,
          `Thêm quy tắc ${getEffectLabel(props.effect, tr)} (${getScopeLabel(props.scope, tr)})`,
        )}
        onBack={props.onCancel}
        compact={props.narrow}
        isActive={!props.busy}
      />
      <TextEntry
        multiline
        label={tr('Rule pattern', 'Mẫu quy tắc')}
        placeholder="Bash(npm test:*)"
        examples={tr(
          'Examples: Bash(cmd:*) · Read(glob) · Edit(glob) · WebFetch(domain:x) · Tool(name)',
          'Ví dụ: Bash(cmd:*) · Read(glob) · Edit(glob) · WebFetch(domain:x) · Tool(name)',
        )}
        onCancel={props.onCancel}
        onSubmit={props.onSubmit}
      />
    </Dialog>
  );
}

export interface RemoveRuleConfirmViewProps {
  pending: PendingRuleRemoval;
  width: number;
  visibleRows: number;
  message?: string;
  narrow: boolean;
  busy: boolean;
  onDecision: (shouldRemove: boolean) => void;
  onCancel: () => void;
}

export function RemoveRuleConfirmView(props: RemoveRuleConfirmViewProps) {
  const tr = useTranslateText();
  return (
    <PickerDialog
      title={tr(`Remove ${props.pending.effect} rule`, `Xóa quy tắc ${getEffectLabel(props.pending.effect, tr)}`)}
      width={props.width}
      visibleRows={props.visibleRows}
      filterable={false}
      items={[
        {id: 'cancel', label: tr('Keep rule', 'Giữ quy tắc')},
        {
          id: 'remove',
          label: tr(
            `Remove ${props.pending.rule} (${props.pending.scope})`,
            `Xóa ${props.pending.rule} (${getScopeLabel(props.pending.scope, tr)})`,
          ),
        },
      ]}
      onSelect={item => props.onDecision(item.id === 'remove')}
      message={props.message}
    >
      <BreadcrumbBar
        backLabel={tr('Permissions', 'Quyền')}
        current={tr(`Remove ${props.pending.effect} rule`, `Xóa quy tắc ${getEffectLabel(props.pending.effect, tr)}`)}
        onBack={props.onCancel}
        compact={props.narrow}
        isActive={!props.busy}
      />
    </PickerDialog>
  );
}
