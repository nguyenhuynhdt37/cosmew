/** @jsxImportSource @opentui/solid */
import {createMemo, type Accessor} from 'solid-js';
import {SKILL_VISIBILITIES, type SkillMetadata, type SkillVisibility} from '@cosmew/contracts';
import {OpenDialogConfirm} from '../../../ui/dialog/open-dialog-confirm';
import {OpenDialogErrorDetails, type OpenDialogErrorLine} from '../../../ui/dialog/open-dialog-error';
import {OpenDialogSelect} from '../../../ui/dialog/open-dialog-select/main';
import type {OpenDialogSelectOption} from '../../../ui/dialog/open-dialog-select/types';
import {visibilityTone} from '../types';
import type {SkillsController} from '../use-skills';

export function SkillsSaveErrorView(props: {controller: SkillsController; embedded?: boolean}) {
  const c = () => props.controller;
  const tr = (en: string, vi: string) => c().tr(en, vi);

  return (
    <OpenDialogConfirm
      title={tr('Could not save skills', 'Không lưu được kỹ năng')}
      message={c().saveError()}
      details={[
        tr(
          'Retry saving skill visibility overrides or discard unsaved changes to close.',
          'Thử lưu lại chế độ hiển thị hoặc bỏ thay đổi chưa lưu để đóng.',
        ),
      ]}
      confirmLabel={tr('Retry save', 'Thử lưu lại')}
      cancelLabel={tr('Discard changes & close', 'Bỏ thay đổi và đóng')}
      confirmTone="accent"
      defaultFocus="confirm"
      busy={c().saving()}
      busyText={tr('Saving skill changes…', 'Đang lưu thay đổi kỹ năng…')}
      width={c().size.width}
      embedded={props.embedded}
      onConfirm={c().retrySave}
      onCancel={c().discardAndClose}
    />
  );
}

export function SkillVisibilityView(props: {
  controller: SkillsController;
  skill: Accessor<SkillMetadata>;
  embedded?: boolean;
}) {
  const c = () => props.controller;
  const skill = () => props.skill();
  const tr = (en: string, vi: string) => c().tr(en, vi);
  const current = () => c().currentVisibility(skill());
  const modeOptions = createMemo<OpenDialogSelectOption<SkillVisibility>[]>(() =>
    SKILL_VISIBILITIES.map(mode => ({
      id: mode,
      value: mode,
      title: c().visibilityLabels()[mode],
      description: c().visibilityGuides()[mode],
      current: current() === mode,
      footer: mode === 'on' ? '✓' : mode === 'off' ? '○' : undefined,
      footerTone: visibilityTone(mode),
    })),
  );

  return (
    <OpenDialogSelect
      title={`${tr('Visibility', 'Hiển thị')} · /${skill().name}`}
      subtitle={`${c().groupLabels()[skill().source]} · ~${c().tokens(skill())} ${tr('tokens', 'token')}`}
      filterable={false}
      current={current()}
      options={modeOptions()}
      selectLabel={tr('apply', 'áp dụng')}
      closeLabel={tr('esc back', 'esc quay lại')}
      detailLines={() => [`/${skill().name} · ${skill().shortPath}`, skill().description || c().noDescription()]}
      onSelect={opt => {
        c().setVisibility(skill(), opt.value);
        c().setVisibilityTargetName(undefined);
      }}
      onClose={() => c().setVisibilityTargetName(undefined)}
      width={c().size.width}
      embedded={props.embedded}
    />
  );
}

export function SkillDetailView(props: {
  controller: SkillsController;
  skill: Accessor<SkillMetadata>;
  embedded?: boolean;
}) {
  const c = () => props.controller;
  const skill = () => props.skill();
  const tr = (en: string, vi: string) => c().tr(en, vi);
  const vis = () => c().currentVisibility(skill());
  const lines = createMemo<OpenDialogErrorLine[]>(() => {
    const list: OpenDialogErrorLine[] = [
      {text: `${tr('Skill', 'Kỹ năng')}: /${skill().name}`, bold: true},
      {
        text: `${tr('Visibility', 'Hiển thị')}: ${c().visibilityLabels()[vis()]}${skill().disableModelInvocation ? tr(' (locked by skill author)', ' (tác giả đã khóa)') : ''}`,
        tone: visibilityTone(vis()),
      },
      {text: `${tr('Source', 'Nguồn')}: ${c().groupLabels()[skill().source]}`},
      {text: `${tr('Token budget', 'Ngân sách token')}: ~${c().tokens(skill())} ${tr('tokens', 'token')}`},
      {
        text: `${tr('Model call', 'Mô hình gọi kỹ năng')}: ${skill().disableModelInvocation ? tr('User only (disableModelInvocation)', 'Chỉ người dùng được gọi (disableModelInvocation)') : tr('Allowed', 'Được phép')}`,
      },
      {text: `${tr('File path', 'Đường dẫn')}: ${skill().shortPath}`},
      {text: ''},
      {text: tr('Description', 'Mô tả'), bold: true},
      {text: skill().description || c().noDescription()},
      {text: ''},
      {text: tr('Visibility behavior', 'Cách hiển thị'), bold: true},
      {text: c().visibilityGuides()[vis()]},
    ];
    const diags = c().diagnosticsForSkill(skill());
    if (diags.length > 0) {
      list.push({text: ''}, {text: tr('Diagnostics', 'Chẩn đoán'), bold: true});
      for (const d of diags) {
        list.push({
          text: `⚠ ${d.code}${d.path ? ` · ${d.path}` : ''}`,
          tone: d.tone,
        });
      }
    }
    return list;
  });

  return (
    <OpenDialogErrorDetails
      title={`${tr('Skill', 'Kỹ năng')} · /${skill().name}`}
      subtitle={`${c().groupLabels()[skill().source]} · ~${c().tokens(skill())} ${tr('tokens', 'token')}`}
      lines={lines()}
      actions={[
        {
          id: 'back',
          title: tr('back to skills', 'về danh sách kỹ năng'),
          keybind: 'enter',
          onTrigger: () => c().setDetailTargetName(undefined),
        },
      ]}
      width={c().size.width}
      embedded={props.embedded}
      onClose={() => c().setDetailTargetName(undefined)}
    />
  );
}
