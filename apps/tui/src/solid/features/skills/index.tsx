/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createSignal, Match, Switch} from 'solid-js';
import {SKILL_VISIBILITIES, type SkillMetadata, type SkillVisibility} from '@cosmew/contracts';
import {useClient} from '../../contexts/client';
import {useOverlay} from '../../contexts/overlay';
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
      {id: 'all', label: 'All', count: counts.all},
      {id: 'project', label: 'Project', compactLabel: 'Proj', count: counts.project},
      {id: 'user', label: 'Personal', compactLabel: 'User', count: counts.user},
      {id: 'system', label: 'Built-in', compactLabel: 'Sys', count: counts.system},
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
    const parts = [`${allSkills.length} ${allSkills.length === 1 ? 'skill' : 'skills'}`];
    if (enabledCount > 0) parts.push(`${enabledCount} enabled`);
    if (restrictedCount > 0) parts.push(`${restrictedCount} restricted`);
    if (offCount > 0) parts.push(`${offCount} disabled`);
    parts.push(`~${totalActiveTokens} active tokens`);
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
      const lockedSuffix = skill.disableModelInvocation ? ' · locked' : '';
      const tokenSuffix = compactFooter ? '' : ` · ~${skillTokens}t`;
      return {
        id: skill.name,
        value: skill,
        title: skill.name,
        description: skill.description,
        category: showGroup ? GROUP_LABELS[skill.source] : undefined,
        footer: `${VISIBILITY_BADGES[visibility]}${lockedSuffix}${tokenSuffix}`,
        footerTone: visibilityTone(visibility),
        searchText: `/${skill.name} ${skill.source} ${GROUP_LABELS[skill.source]} ${skill.shortPath} ${VISIBILITY_LABELS[visibility]}`,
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
        setLocalSaveError('Could not save skill visibility changes.');
      }
    } catch {
      setLocalSaveError('Could not save skill visibility changes.');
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
      title: sortByTokens() ? 'sort name' : 'sort tokens',
      keybindLabel: 'ctrl+s',
      placement: 'secondary',
      onTrigger: () => setSortByTokens(value => !value),
    },
  ]);

  const statusNotice = createMemo<OpenDialogStatusNotice | undefined>(() => {
    if (saving()) {
      return {text: 'Saving skill visibility changes…', tone: 'info', busy: true};
    }
    const firstDiag = diagnostics()[0];
    if (firstDiag) {
      const extra = diagnostics().length > 1 ? ` (+${diagnostics().length - 1} more)` : '';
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
          : 'Add .cosmew/skills/<name>/SKILL.md or ~/.cosmew/skills/<name>/SKILL.md to create a reusable skill.',
      ];
    }
    const vis = currentVisibility(skill);
    const guide = skill.disableModelInvocation
      ? `${VISIBILITY_GUIDES[vis]} Locked by skill author (disableModelInvocation).`
      : VISIBILITY_GUIDES[vis];
    const meta = `/${skill.name} · ${GROUP_LABELS[skill.source]} · ~${tokens(skill)} tokens · ${skill.shortPath}`;
    return [guide, meta, overviewSummary().text];
  };

  const emptyText = () => {
    const tab = sourceTab();
    if (tab === 'all' || overviewSummary().totalCount === 0) {
      return 'No skills available. Add .cosmew/skills/<name>/SKILL.md to create one.';
    }
    return `No ${GROUP_LABELS[tab]} skills.`;
  };

  const closeLabel = () => {
    if (searchQuery().length > 0) return 'esc clear';
    if (props.onFlush && Object.keys(changes()).length > 0) return 'esc save';
    return 'esc';
  };

  return (
    <Switch
      fallback={
        <OpenDialogSelect
          title="Skills"
          searchInTitle
          placeholder="Search skills…"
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
          noMatchText="No matching skills"
          notice={statusNotice()}
          detailLines={detailLines}
          spaceMode="whenEmpty"
          spaceLabel={active => (active?.value.disableModelInvocation ? undefined : 'toggle')}
          onSpace={opt => cycleVisibility(opt.value)}
          selectLabel={active => (active?.value.disableModelInvocation ? 'details' : 'visibility')}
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
          title="Could not save skills"
          message={saveError()}
          details={['Retry saving skill visibility overrides or discard unsaved changes to close.']}
          confirmLabel="Retry save"
          cancelLabel="Discard changes & close"
          confirmTone="accent"
          defaultFocus="confirm"
          busy={saving()}
          busyText="Saving skill changes…"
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
              title: VISIBILITY_LABELS[mode],
              description: VISIBILITY_GUIDES[mode],
              current: current() === mode,
              footer: mode === 'on' ? '✓' : mode === 'off' ? '○' : undefined,
              footerTone: visibilityTone(mode),
            })),
          );
          return (
            <OpenDialogSelect
              title={`Visibility · /${skill().name}`}
              subtitle={`${GROUP_LABELS[skill().source]} · ~${tokens(skill())} tokens`}
              filterable={false}
              current={current()}
              options={modeOptions()}
              selectLabel="apply"
              closeLabel="esc back"
              detailLines={() => [
                `/${skill().name} · ${skill().shortPath}`,
                skill().description || 'No description provided.',
              ]}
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
              {text: `Skill: /${skill().name}`, bold: true},
              {
                text: `Visibility: ${VISIBILITY_LABELS[vis()]}${skill().disableModelInvocation ? ' (locked by skill author)' : ''}`,
                tone: visibilityTone(vis()),
              },
              {text: `Source: ${GROUP_LABELS[skill().source]}`},
              {text: `Token budget: ~${tokens(skill())} tokens`},
              {
                text: `Model call: ${skill().disableModelInvocation ? 'User only (disableModelInvocation)' : 'Allowed'}`,
              },
              {text: `File path: ${skill().shortPath}`},
              {text: ''},
              {text: 'Description', bold: true},
              {text: skill().description || 'No description provided.'},
              {text: ''},
              {text: 'Visibility behavior', bold: true},
              {text: VISIBILITY_GUIDES[vis()]},
            ];
            const diags = diagnosticsForSkill(skill());
            if (diags.length > 0) {
              list.push({text: ''}, {text: 'Diagnostics', bold: true});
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
              title={`Skill · /${skill().name}`}
              subtitle={`${GROUP_LABELS[skill().source]} · ~${tokens(skill())} tokens`}
              lines={lines()}
              actions={[
                {
                  id: 'back',
                  title: 'back to skills',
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
