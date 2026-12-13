/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createSignal, Match, Switch} from 'solid-js';
import {SKILL_VISIBILITIES, type SkillMetadata, type SkillVisibility} from '@cosmew/contracts';
import {useClient} from '../../contexts/client';
import {useOverlay} from '../../contexts/overlay';
import {useTranslateText, useUiText} from '../../contexts/ui-language';
import {
  OpenDialogConfirm,
  OpenDialogErrorDetails,
  OpenDialogSelect,
  OpenDialogTabs,
  openDialogInset,
  safeText,
  type OpenDialogErrorLine,
  type OpenDialogSelectKeybind,
  type OpenDialogSelectOption,
  type OpenDialogStatusNotice,
  type OpenDialogTabItem,
  type UiThemeToken,
} from '../../ui';
import {useDialogRefresh, useDialogSize, type DialogProps} from '../../ui/picker-dialog';

const SOURCES = ['project', 'user', 'system'] as const;
type SkillSourceTab = 'all' | (typeof SOURCES)[number];

const GROUP_LABELS: Record<(typeof SOURCES)[number], string> = {
  project: 'Project',
  user: 'Personal',
  system: 'Built-in',
};

const VISIBILITY_LABELS: Record<SkillVisibility, string> = {
  on: 'Enabled',
  'name-only': 'Name only',
  'user-invocable-only': 'User only',
  off: 'Disabled',
};

const VISIBILITY_BADGES: Record<SkillVisibility, string> = {
  on: 'Enabled ✓',
  'name-only': 'Name only',
  'user-invocable-only': 'User only',
  off: 'Disabled ○',
};

const VISIBILITY_GUIDES: Record<SkillVisibility, string> = {
  on: 'Shown to you and loaded automatically when relevant.',
  'name-only': 'Saves context budget: Cosmew sees the name and asks when needed.',
  'user-invocable-only': 'Runs only when you explicitly invoke /skill.',
  off: 'Hidden from both slash suggestions and AI context.',
};

function visibilityTone(visibility: SkillVisibility): UiThemeToken {
  if (visibility === 'on') return 'success';
  if (visibility === 'off') return 'dim';
  return 'warning';
}

function estimateTokens(description: string): number {
  return Math.ceil(Buffer.byteLength(description) / 3);
}

export interface SkillsDialogProps extends DialogProps {
  embedded?: boolean;
  onChange(changes: Record<string, SkillVisibility>): void;
  onFlush?: () => Promise<boolean>;
  onClose?: () => void;
  onSubflowChange?: (locked: boolean) => void;
  saveError?: string;
  onClearSaveError?: () => void;
  onRetrySuccess?: () => void;
}

export function SkillsDialog(props: SkillsDialogProps) {
  const client = useClient();
  const overlay = useOverlay();
  const tr = useTranslateText();
  const groupLabels = useUiText(GROUP_LABELS, {project: 'Dự án', user: 'Cá nhân', system: 'Tích hợp'});
  const visibilityLabels = useUiText(VISIBILITY_LABELS, {
    on: 'Đã bật',
    'name-only': 'Chỉ hiện tên',
    'user-invocable-only': 'Chỉ người dùng gọi',
    off: 'Đã tắt',
  });
  const visibilityBadges = useUiText(VISIBILITY_BADGES, {
    on: 'Đã bật ✓',
    'name-only': 'Chỉ hiện tên',
    'user-invocable-only': 'Chỉ gọi tay',
    off: 'Đã tắt ○',
  });
  const visibilityGuides = useUiText(VISIBILITY_GUIDES, {
    on: 'Hiển thị cho bạn và tự động nạp khi phù hợp.',
    'name-only': 'Tiết kiệm ngữ cảnh. Cosmew chỉ thấy tên và sẽ yêu cầu nội dung khi cần.',
    'user-invocable-only': 'Chỉ chạy khi bạn gọi bằng /skill.',
    off: 'Ẩn khỏi gợi ý lệnh và ngữ cảnh của AI.',
  });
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

  const currentVisibility = (skill: SkillMetadata): SkillVisibility => {
    const currentChanges = changes();
    return Object.hasOwn(currentChanges, skill.name)
      ? currentChanges[skill.name]!
      : (skill.visibility ?? (skill.disableModelInvocation ? 'user-invocable-only' : 'on'));
  };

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

  const sourceCounts = createMemo(() => {
    const counts = {all: 0, project: 0, user: 0, system: 0};
    for (const skill of catalog().skills) {
      counts.all++;
      counts[skill.source]++;
    }
    return counts;
  });

  const sourceTabs = createMemo<readonly OpenDialogTabItem<SkillSourceTab>[]>(() => {
    const counts = sourceCounts();
    return [
      {id: 'all', label: tr('All', 'Tất cả'), count: counts.all},
      {id: 'project', label: groupLabels().project, compactLabel: tr('Proj', 'Dự án'), count: counts.project},
      {id: 'user', label: groupLabels().user, compactLabel: tr('User', 'Cá nhân'), count: counts.user},
      {id: 'system', label: groupLabels().system, compactLabel: tr('Sys', 'Tích hợp'), count: counts.system},
    ];
  });

  const overviewSummary = createMemo(() => {
    const currentChanges = changes();
    const estimates = tokenEstimates();
    const allSkills = catalog().skills;
    let enabledCount = 0;
    let restrictedCount = 0;
    let offCount = 0;
    let totalActiveTokens = 0;
    for (const skill of allSkills) {
      const vis: SkillVisibility = Object.hasOwn(currentChanges, skill.name)
        ? currentChanges[skill.name]!
        : (skill.visibility ?? (skill.disableModelInvocation ? 'user-invocable-only' : 'on'));
      if (vis === 'on') {
        enabledCount++;
        totalActiveTokens += estimates.get(skill) ?? 0;
      } else if (vis === 'off') {
        offCount++;
      } else {
        restrictedCount++;
      }
    }
    const parts = [
      tr(`${allSkills.length} ${allSkills.length === 1 ? 'skill' : 'skills'}`, `${allSkills.length} kỹ năng`),
    ];
    if (enabledCount > 0) parts.push(tr(`${enabledCount} enabled`, `${enabledCount} đã bật`));
    if (restrictedCount > 0) parts.push(tr(`${restrictedCount} restricted`, `${restrictedCount} bị giới hạn`));
    if (offCount > 0) parts.push(tr(`${offCount} disabled`, `${offCount} đã tắt`));
    parts.push(tr(`~${totalActiveTokens} active tokens`, `~${totalActiveTokens} token đang dùng`));
    return {
      totalCount: allSkills.length,
      text: parts.join(' · '),
    };
  });

  const diagnostics = createMemo(() => [
    ...catalog().errors.map(d => ({...d, tone: 'error' as const})),
    ...catalog().warnings.map(d => ({...d, tone: 'warning' as const})),
  ]);

  const diagnosticsForSkill = (skill: SkillMetadata | undefined) => {
    const all = diagnostics();
    if (!skill || all.length === 0) return [];
    return all.filter(
      d =>
        !d.path ||
        d.path === skill.path ||
        d.path === skill.shortPath ||
        (skill.directory && d.path.startsWith(skill.directory)),
    );
  };

  const skillsBySource = createMemo(() => {
    const byTokens = sortByTokens();
    const estimates = tokenEstimates();
    const grouped: Record<(typeof SOURCES)[number], SkillMetadata[]> = {
      project: [],
      user: [],
      system: [],
    };
    for (const skill of catalog().skills) {
      grouped[skill.source].push(skill);
    }
    for (const source of SOURCES) {
      grouped[source].sort(
        (a, b) => (byTokens ? (estimates.get(b) ?? 0) - (estimates.get(a) ?? 0) : 0) || a.name.localeCompare(b.name),
      );
    }
    return grouped;
  });

  const activeSourceSkills = createMemo(() => {
    const grouped = skillsBySource();
    const tab = sourceTab();
    return tab === 'all' ? SOURCES.flatMap(source => grouped[source]) : grouped[tab];
  });

  const options = createMemo<OpenDialogSelectOption<SkillMetadata>[]>(() => {
    const currentChanges = changes();
    const byTokens = sortByTokens();
    const estimates = tokenEstimates();
    const showGroup = sourceTab() === 'all';
    const compactFooter = size.width < 56 && !byTokens;
    return activeSourceSkills().map(skill => {
      const visibility: SkillVisibility = Object.hasOwn(currentChanges, skill.name)
        ? currentChanges[skill.name]!
        : (skill.visibility ?? (skill.disableModelInvocation ? 'user-invocable-only' : 'on'));
      const skillTokens = estimates.get(skill) ?? 0;
      const lockedSuffix = skill.disableModelInvocation ? tr(' · locked', ' · đã khóa') : '';
      const tokenSuffix = compactFooter ? '' : ` · ~${skillTokens}t`;
      const searchLabels = `${GROUP_LABELS[skill.source]} ${skill.shortPath} ${VISIBILITY_LABELS[visibility]}`;
      return {
        id: skill.name,
        value: skill,
        title: skill.name,
        description: skill.description,
        category: showGroup ? groupLabels()[skill.source] : undefined,
        footer: `${visibilityBadges()[visibility]}${lockedSuffix}${tokenSuffix}`,
        footerTone: visibilityTone(visibility),
        searchText: `/${skill.name} ${skill.source} ${searchLabels}${tr('', ` ${groupLabels()[skill.source]} ${visibilityLabels()[visibility]}`)}`,
      };
    });
  });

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

  return (
    <Switch
      fallback={
        <OpenDialogSelect
          title={tr('Skills', 'Kỹ năng')}
          searchInTitle
          placeholder={tr('Search skills…', 'Tìm kỹ năng…')}
          options={options()}
          tabs={props.embedded ? undefined : sourceTabs()}
          selectedTab={props.embedded ? undefined : sourceTab()}
          onSelectTab={props.embedded ? undefined : selectSourceTab}
          subheader={
            props.embedded ? (
              <OpenDialogTabs
                tabs={sourceTabs()}
                selected={sourceTab()}
                onSelect={selectSourceTab}
                width={Math.max(16, size.width - openDialogInset(size.width) * 2)}
                isActive={!saving() && !visibilityTarget() && !detailTarget() && !saveError()}
              />
            ) : undefined
          }
          emptyText={emptyText()}
          noMatchText={tr('No matching skills', 'Không tìm thấy kỹ năng phù hợp')}
          notice={statusNotice()}
          detailLines={detailLines}
          spaceMode="whenEmpty"
          spaceLabel={active => (active?.value.disableModelInvocation ? undefined : tr('toggle', 'đổi chế độ'))}
          onSpace={opt => cycleVisibility(opt.value)}
          selectLabel={active =>
            active?.value.disableModelInvocation ? tr('details', 'chi tiết') : tr('visibility', 'hiển thị')
          }
          onSelect={opt => {
            if (opt.value.disableModelInvocation) {
              setDetailTargetName(opt.value.name);
            } else {
              setVisibilityTargetName(opt.value.name);
            }
          }}
          onQueryChange={setSearchQuery}
          onClose={handleCancelOrClose}
          closeLabel={closeLabel()}
          keybinds={keybinds()}
          width={size.width}
          embedded={props.embedded}
          isActive={!saving()}
        />
      }
    >
      <Match when={Boolean(saveError())}>
        <OpenDialogConfirm
          title={tr('Could not save skills', 'Không lưu được kỹ năng')}
          message={saveError()}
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
          busy={saving()}
          busyText={tr('Saving skill changes…', 'Đang lưu thay đổi kỹ năng…')}
          width={size.width}
          embedded={props.embedded}
          onConfirm={() => void flushChanges(Boolean(props.saveError))}
          onCancel={discardAndClose}
        />
      </Match>

      <Match when={visibilityTarget()}>
        {skill => {
          const current = () => currentVisibility(skill());
          const modeOptions = createMemo<OpenDialogSelectOption<SkillVisibility>[]>(() =>
            SKILL_VISIBILITIES.map(mode => ({
              id: mode,
              value: mode,
              title: visibilityLabels()[mode],
              description: visibilityGuides()[mode],
              current: current() === mode,
              footer: mode === 'on' ? '✓' : mode === 'off' ? '○' : undefined,
              footerTone: visibilityTone(mode),
            })),
          );
          return (
            <OpenDialogSelect
              title={`${tr('Visibility', 'Hiển thị')} · /${skill().name}`}
              subtitle={`${groupLabels()[skill().source]} · ~${tokens(skill())} ${tr('tokens', 'token')}`}
              filterable={false}
              current={current()}
              options={modeOptions()}
              selectLabel={tr('apply', 'áp dụng')}
              closeLabel={tr('esc back', 'esc quay lại')}
              detailLines={() => [`/${skill().name} · ${skill().shortPath}`, skill().description || noDescription()]}
              onSelect={opt => {
                setVisibility(skill(), opt.value);
                setVisibilityTargetName(undefined);
              }}
              onClose={() => setVisibilityTargetName(undefined)}
              width={size.width}
              embedded={props.embedded}
            />
          );
        }}
      </Match>

      <Match when={detailTarget()}>
        {skill => {
          const vis = () => currentVisibility(skill());
          const lines = createMemo<OpenDialogErrorLine[]>(() => {
            const list: OpenDialogErrorLine[] = [
              {text: `${tr('Skill', 'Kỹ năng')}: /${skill().name}`, bold: true},
              {
                text: `${tr('Visibility', 'Hiển thị')}: ${visibilityLabels()[vis()]}${skill().disableModelInvocation ? tr(' (locked by skill author)', ' (tác giả đã khóa)') : ''}`,
                tone: visibilityTone(vis()),
              },
              {text: `${tr('Source', 'Nguồn')}: ${groupLabels()[skill().source]}`},
              {text: `${tr('Token budget', 'Ngân sách token')}: ~${tokens(skill())} ${tr('tokens', 'token')}`},
              {
                text: `${tr('Model call', 'Mô hình gọi kỹ năng')}: ${skill().disableModelInvocation ? tr('User only (disableModelInvocation)', 'Chỉ người dùng được gọi (disableModelInvocation)') : tr('Allowed', 'Được phép')}`,
              },
              {text: `${tr('File path', 'Đường dẫn')}: ${skill().shortPath}`},
              {text: ''},
              {text: tr('Description', 'Mô tả'), bold: true},
              {text: skill().description || noDescription()},
              {text: ''},
              {text: tr('Visibility behavior', 'Cách hiển thị'), bold: true},
              {text: visibilityGuides()[vis()]},
            ];
            const diags = diagnosticsForSkill(skill());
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
              subtitle={`${groupLabels()[skill().source]} · ~${tokens(skill())} ${tr('tokens', 'token')}`}
              lines={lines()}
              actions={[
                {
                  id: 'back',
                  title: tr('back to skills', 'về danh sách kỹ năng'),
                  keybind: 'enter',
                  onTrigger: () => setDetailTargetName(undefined),
                },
              ]}
              width={size.width}
              embedded={props.embedded}
              onClose={() => setDetailTargetName(undefined)}
            />
          );
        }}
      </Match>
    </Switch>
  );
}
