import {createEffect, createMemo, createSignal} from 'solid-js';
import {SKILL_VISIBILITIES, type SkillMetadata, type SkillVisibility} from '@cosmew/contracts';
import {useClient} from '../../contexts/client';
import {useOverlay} from '../../contexts/overlay';
import {useTranslateText, useUiText} from '../../contexts/ui-language';
import {safeText} from '../../ui/primitives/text-line';
import type {OpenDialogSelectKeybind, OpenDialogSelectOption} from '../../ui/dialog/open-dialog-select/types';
import type {OpenDialogStatusNotice, OpenDialogTabItem} from '../../ui/dialog/open-dialog';
import {useDialogRefresh, useDialogSize} from '../../ui/dialog/picker-dialog';
import {
  buildSkillSelectOptions,
  buildSkillsOverviewSummary,
  countSkillsBySource,
  filterDiagnosticsForSkill,
  groupSkillsBySource,
  resolveSkillVisibility,
} from './catalog-model';
import {
  estimateTokens,
  GROUP_LABELS,
  SOURCES,
  VI_GROUP_LABELS,
  VI_VISIBILITY_BADGES,
  VI_VISIBILITY_GUIDES,
  VI_VISIBILITY_LABELS,
  VISIBILITY_BADGES,
  VISIBILITY_GUIDES,
  VISIBILITY_LABELS,
  type SkillsDialogProps,
  type SkillSourceTab,
} from './types';

export function useSkills(props: SkillsDialogProps) {
  const client = useClient();
  const overlay = useOverlay();
  const tr = useTranslateText();
  const groupLabels = useUiText(GROUP_LABELS, VI_GROUP_LABELS);
  const visibilityLabels = useUiText(VISIBILITY_LABELS, VI_VISIBILITY_LABELS);
  const visibilityBadges = useUiText(VISIBILITY_BADGES, VI_VISIBILITY_BADGES);
  const visibilityGuides = useUiText(VISIBILITY_GUIDES, VI_VISIBILITY_GUIDES);
  const noDescription = () => tr('No description provided.', 'Chưa có mô tả.');
  const saveFailure = () =>
    tr('Could not save skill visibility changes.', 'Không lưu được thay đổi chế độ hiển thị kỹ năng.');
  const {revision} = useDialogRefresh();
  const size = useDialogSize(props);

  const catalog = createMemo(() => {
    revision();
    return client.skills();
  });

  const [changes, setChanges] = createSignal<Record<string, SkillVisibility>>({});
  const [sourceTab, setSourceTab] = createSignal<SkillSourceTab>('all');
  const [searchQuery, setSearchQuery] = createSignal('');
  const [sortByTokens, setSortByTokens] = createSignal(false);
  const [localSaveError, setLocalSaveError] = createSignal('');
  const [saving, setSaving] = createSignal(false);
  const [visibilityTargetName, setVisibilityTargetName] = createSignal<string | undefined>();
  const [detailTargetName, setDetailTargetName] = createSignal<string | undefined>();

  const saveError = () => localSaveError() || props.saveError || '';

  const tokenEstimates = createMemo(() => {
    const map = new Map<SkillMetadata, number>();
    for (const skill of catalog().skills) {
      map.set(skill, estimateTokens(skill.description));
    }
    return map;
  });
  const tokens = (skill: SkillMetadata) => tokenEstimates().get(skill) ?? 0;

  const currentVisibility = (skill: SkillMetadata): SkillVisibility => resolveSkillVisibility(skill, changes());

  const setVisibility = (skill: SkillMetadata, next: SkillVisibility) => {
    if (skill.disableModelInvocation) return;
    const currentChanges = changes();
    const initial = skill.visibility ?? 'on';
    const updated = {...currentChanges};
    if (next === initial) delete updated[skill.name];
    else updated[skill.name] = next;
    setChanges(updated);
    props.onChange(updated);
  };

  const cycleVisibility = (skill: SkillMetadata) => {
    if (skill.disableModelInvocation) return;
    const current = currentVisibility(skill);
    const next = SKILL_VISIBILITIES[(SKILL_VISIBILITIES.indexOf(current) + 1) % SKILL_VISIBILITIES.length]!;
    setVisibility(skill, next);
  };

  const sourceCounts = createMemo(() => countSkillsBySource(catalog().skills));

  const sourceTabs = createMemo<readonly OpenDialogTabItem<SkillSourceTab>[]>(() => {
    const counts = sourceCounts();
    return [
      {id: 'all', label: tr('All', 'Tất cả'), count: counts.all},
      {id: 'project', label: groupLabels().project, compactLabel: tr('Proj', 'Dự án'), count: counts.project},
      {id: 'user', label: groupLabels().user, compactLabel: tr('User', 'Cá nhân'), count: counts.user},
      {id: 'system', label: groupLabels().system, compactLabel: tr('Sys', 'Tích hợp'), count: counts.system},
    ];
  });

  const overviewSummary = createMemo(() =>
    buildSkillsOverviewSummary(catalog().skills, changes(), tokenEstimates(), tr),
  );

  const diagnostics = createMemo(() => [
    ...catalog().errors.map(d => ({...d, tone: 'error' as const})),
    ...catalog().warnings.map(d => ({...d, tone: 'warning' as const})),
  ]);

  const diagnosticsForSkill = (skill: SkillMetadata | undefined) => filterDiagnosticsForSkill(diagnostics(), skill);

  const skillsBySource = createMemo(() => groupSkillsBySource(catalog().skills, tokenEstimates(), sortByTokens()));

  const activeSourceSkills = createMemo(() => {
    const grouped = skillsBySource();
    const tab = sourceTab();
    return tab === 'all' ? SOURCES.flatMap(source => grouped[source]) : grouped[tab];
  });

  const options = createMemo<OpenDialogSelectOption<SkillMetadata>[]>(() =>
    buildSkillSelectOptions({
      skills: activeSourceSkills(),
      changes: changes(),
      estimates: tokenEstimates(),
      showGroup: sourceTab() === 'all',
      compactFooter: size.width < 56 && !sortByTokens(),
      groupLabels: groupLabels(),
      visibilityLabels: visibilityLabels(),
      visibilityBadges: visibilityBadges(),
      tr,
    }),
  );

  const visibilityTarget = createMemo(() => {
    const name = visibilityTargetName();
    return name ? catalog().skills.find(skill => skill.name === name) : undefined;
  });

  const detailTarget = createMemo(() => {
    const name = detailTargetName();
    return name ? catalog().skills.find(skill => skill.name === name) : undefined;
  });

  createEffect(() => {
    props.onSubflowChange?.(Boolean(saveError() || saving() || visibilityTarget() || detailTarget()));
  });

  const closeDialog = () => {
    if (props.onClose) props.onClose();
    else overlay.close();
  };

  const discardAndClose = () => {
    setChanges({});
    props.onChange({});
    setLocalSaveError('');
    props.onClearSaveError?.();
    setVisibilityTargetName(undefined);
    setDetailTargetName(undefined);
    closeDialog();
  };

  const flushChanges = async (fromTabSwitch = false) => {
    if (saving()) return;
    if (!props.onFlush || (!fromTabSwitch && !Object.keys(changes()).length)) {
      setLocalSaveError('');
      props.onClearSaveError?.();
      if (fromTabSwitch && props.onRetrySuccess) props.onRetrySuccess();
      else closeDialog();
      return;
    }
    setSaving(true);
    try {
      const ok = await props.onFlush();
      if (ok) {
        setChanges({});
        setLocalSaveError('');
        if (fromTabSwitch && props.onRetrySuccess) props.onRetrySuccess();
        else {
          props.onClearSaveError?.();
          closeDialog();
        }
      } else {
        setLocalSaveError(saveFailure());
      }
    } catch {
      setLocalSaveError(saveFailure());
    } finally {
      setSaving(false);
    }
  };

  const retrySave = () => {
    void flushChanges(Boolean(props.saveError));
  };

  const handleCancelOrClose = () => {
    if (props.onFlush && Object.keys(changes()).length > 0) {
      void flushChanges(false);
      return;
    }
    closeDialog();
  };

  const selectSourceTab = (next: SkillSourceTab) => {
    if (saving() || Boolean(saveError())) return;
    setSourceTab(next);
  };

  const keybinds = createMemo<readonly OpenDialogSelectKeybind<SkillMetadata>[]>(() => [
    {
      id: 'sort-tokens',
      chord: 'ctrl+s',
      title: sortByTokens() ? tr('sort name', 'xếp theo tên') : tr('sort tokens', 'xếp theo token'),
      keybindLabel: 'ctrl+s',
      placement: 'secondary',
      onTrigger: () => setSortByTokens(value => !value),
    },
  ]);

  const statusNotice = createMemo<OpenDialogStatusNotice | undefined>(() => {
    if (saving()) {
      return {
        text: tr('Saving skill visibility changes…', 'Đang lưu chế độ hiển thị kỹ năng…'),
        tone: 'info',
        busy: true,
      };
    }
    const firstDiag = diagnostics()[0];
    if (firstDiag) {
      const others = diagnostics().length - 1;
      const extra = others > 0 ? tr(` (+${others} more)`, ` (+${others} mục khác)`) : '';
      return {
        text: `⚠ ${safeText(firstDiag.code)}${firstDiag.path ? ` · ${safeText(firstDiag.path)}` : ''}${extra}`,
        tone: firstDiag.tone,
      };
    }
    return undefined;
  });

  const detailLines = (active: OpenDialogSelectOption<SkillMetadata> | undefined): readonly string[] => {
    const skill = active?.value;
    if (!skill) {
      return [
        overviewSummary().totalCount > 0
          ? overviewSummary().text
          : tr(
              'Add .cosmew/skills/<name>/SKILL.md or ~/.cosmew/skills/<name>/SKILL.md to create a reusable skill.',
              'Tạo .cosmew/skills/<name>/SKILL.md hoặc ~/.cosmew/skills/<name>/SKILL.md để thêm kỹ năng.',
            ),
      ];
    }
    const vis = currentVisibility(skill);
    const guide = skill.disableModelInvocation
      ? `${visibilityGuides()[vis]} ${tr('Locked by skill author (disableModelInvocation).', 'Tác giả kỹ năng đã khóa (disableModelInvocation).')}`
      : visibilityGuides()[vis];
    const meta = `/${skill.name} · ${groupLabels()[skill.source]} · ~${tokens(skill)} ${tr('tokens', 'token')} · ${skill.shortPath}`;
    return [guide, meta, overviewSummary().text];
  };

  const emptyText = () => {
    const tab = sourceTab();
    if (tab === 'all' || overviewSummary().totalCount === 0) {
      return tr(
        'No skills available. Add .cosmew/skills/<name>/SKILL.md to create one.',
        'Chưa có kỹ năng. Tạo .cosmew/skills/<name>/SKILL.md để thêm kỹ năng.',
      );
    }
    return tr(`No ${groupLabels()[tab]} skills.`, `Chưa có kỹ năng trong mục ${groupLabels()[tab]}.`);
  };

  const closeLabel = () => {
    if (searchQuery().length > 0) return tr('esc clear', 'esc xóa tìm kiếm');
    if (props.onFlush && Object.keys(changes()).length > 0) return tr('esc save', 'esc lưu');
    return 'esc';
  };

  return {
    tr,
    groupLabels,
    visibilityLabels,
    visibilityGuides,
    noDescription,
    size,
    sourceTab,
    setSearchQuery,
    saving,
    saveError,
    tokens,
    currentVisibility,
    setVisibility,
    cycleVisibility,
    sourceTabs,
    diagnosticsForSkill,
    options,
    visibilityTarget,
    setVisibilityTargetName,
    detailTarget,
    setDetailTargetName,
    discardAndClose,
    retrySave,
    handleCancelOrClose,
    selectSourceTab,
    keybinds,
    statusNotice,
    detailLines,
    emptyText,
    closeLabel,
  };
}

export type SkillsController = ReturnType<typeof useSkills>;
