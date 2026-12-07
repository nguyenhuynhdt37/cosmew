/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createSignal, For, Show} from 'solid-js';
import {SKILL_VISIBILITIES, type SkillMetadata, type SkillVisibility} from '@cosmew/contracts';
import {useClient} from '../../contexts/client';
import {useOverlay} from '../../contexts/overlay';
import {useTheme} from '../../contexts/theme';
import {
  Box,
  ClickableFooterBar,
  InspectorActions,
  ListPicker,
  MasterDetailPane,
  Panel,
  StudioEmptyState,
  StudioMetaGrid,
  StudioOverview,
  StudioSection,
  StudioTabs,
  Text,
  TextLine,
  canSplitMasterDetail,
  safeText,
  useDialogFullScreen,
  useDialogRows,
  useMasterDetailFocus,
  useUiTheme,
  wrapText,
  type FooterActionItem,
  type InspectorActionItem,
  type StudioOverviewSegment,
  type StudioOverviewTone,
  type StudioTabItem,
  type UiThemeToken,
} from '../../ui';
import {OptionList} from '../../ui/option-list';
import {createKeybindings, useKeymap} from '../../contexts/keymap';
import {useDialogRefresh, useDialogSize, type DialogProps} from '../../ui/picker-dialog';

const sources = ['project', 'user', 'system'] as const;
const SOURCE_TABS = ['all', 'project', 'user', 'system'] as const;
type SkillSourceTab = (typeof SOURCE_TABS)[number];
const groups = {project: 'Project', user: 'Personal', system: 'Built-in'};
const visibilityLabels: Record<SkillVisibility, string> = {
  on: 'Enabled',
  'name-only': 'Name only',
  'user-invocable-only': 'User only',
  off: 'Disabled',
};

const visibilityGuides: Record<SkillVisibility, string> = {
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

function visibilityMetaTone(visibility: SkillVisibility): StudioOverviewTone {
  if (visibility === 'on') return 'success';
  if (visibility === 'off') return 'foregroundMuted';
  return 'warning';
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
  const theme = useTheme();
  const ui = useUiTheme();
  const {revision} = useDialogRefresh();
  const availableRows = useDialogRows();
  const fullScreen = useDialogFullScreen();
  const catalog = createMemo(() => {
    revision();
    return client.skills();
  });
  const [changes, setChanges] = createSignal<Record<string, SkillVisibility>>({});
  const [sourceTab, setSourceTab] = createSignal<SkillSourceTab>('all');
  const [searchQuery, setSearchQuery] = createSignal('');
  const [listCursor, setListCursor] = createSignal(0);
  const [sortByTokens, setSortByTokens] = createSignal(false);
  const [highlighted, setHighlighted] = createSignal<SkillMetadata>();
  const [localSaveError, setLocalSaveError] = createSignal('');
  const [saving, setSaving] = createSignal(false);
  const [errorCursor, setErrorCursor] = createSignal(0);
  const size = useDialogSize(props);
  const saveError = () => localSaveError() || props.saveError || '';

  const tokenEstimates = createMemo(() => {
    const map = new Map<SkillMetadata, number>();
    for (const skill of catalog().skills) {
      map.set(skill, Math.ceil(Buffer.byteLength(skill.description) / 3));
    }
    return map;
  });
  const tokens = (skill: SkillMetadata) => tokenEstimates().get(skill) ?? 0;

  const sourceCounts = createMemo(() => {
    const counts = {all: 0, project: 0, user: 0, system: 0};
    for (const skill of catalog().skills) {
      counts.all++;
      counts[skill.source]++;
    }
    return counts;
  });

  const studioTabs = createMemo<readonly StudioTabItem<SkillSourceTab>[]>(() => {
    const counts = sourceCounts();
    return [
      {id: 'all', label: 'All', count: counts.all},
      {id: 'project', label: 'Project', compactLabel: 'Proj', count: counts.project},
      {id: 'user', label: 'Personal', compactLabel: 'User', count: counts.user},
      {id: 'system', label: 'Built-in', compactLabel: 'Sys', count: counts.system},
    ];
  });

  const overviewStats = createMemo(() => {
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
    const segments: StudioOverviewSegment[] = [];
    if (enabledCount > 0) segments.push({label: `${enabledCount} enabled`, tone: 'success'});
    if (restrictedCount > 0) segments.push({label: `${restrictedCount} restricted`, tone: 'warning'});
    if (offCount > 0) segments.push({label: `${offCount} disabled`, tone: 'foregroundMuted'});
    segments.push({label: `~${totalActiveTokens} tokens`, tone: 'info'});
    return {
      totalCount: allSkills.length,
      totalLabel: `${allSkills.length} ${allSkills.length === 1 ? 'skill' : 'skills'}`,
      segments,
    };
  });

  const split = () => canSplitMasterDetail(size.width, availableRows(), 86, 18) && !saveError();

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

  const skillsBySource = createMemo(() => {
    const byTokens = sortByTokens();
    const estimates = tokenEstimates();
    const grouped: Record<(typeof sources)[number], SkillMetadata[]> = {
      project: [],
      user: [],
      system: [],
    };
    for (const skill of catalog().skills) {
      grouped[skill.source].push(skill);
    }
    for (const source of sources) {
      grouped[source].sort(
        (a, b) => (byTokens ? (estimates.get(b) ?? 0) - (estimates.get(a) ?? 0) : 0) || a.name.localeCompare(b.name),
      );
    }
    return grouped;
  });

  const activeSourceSkills = createMemo(() => {
    const grouped = skillsBySource();
    const tab = sourceTab();
    return tab === 'all' ? sources.flatMap(source => grouped[source]) : grouped[tab];
  });

  const items = createMemo(() => {
    const currentChanges = changes();
    const byTokens = sortByTokens();
    const isSplit = split();
    const estimates = tokenEstimates();
    const showGroup = sourceTab() === 'all';
    return activeSourceSkills().map(skill => {
      const visibility = Object.hasOwn(currentChanges, skill.name)
        ? currentChanges[skill.name]!
        : (skill.visibility ?? (skill.disableModelInvocation ? 'user-invocable-only' : 'on'));
      const skillTokens = estimates.get(skill) ?? 0;
      const tokenTag = byTokens && isSplit ? ` · ~${skillTokens}t` : '';
      return {
        id: skill.name,
        label: `/${skill.name} [${visibilityLabels[visibility]}${skill.disableModelInvocation ? ' · locked' : ''}]${tokenTag}`,
        labelTone: visibilityTone(visibility),
        dim: visibility === 'off',
        description: isSplit ? undefined : `${byTokens ? `~${skillTokens} tokens · ` : ''}${skill.description}`,
        keywords: `${skill.source} ${groups[skill.source]} ${skill.shortPath} ${skill.description}`,
        group: showGroup ? groups[skill.source] : undefined,
        skill,
      };
    });
  });

  const activeSkill = createMemo(() => {
    const visible = items();
    if (!visible.length) return undefined;
    const current = highlighted();
    if (current && visible.some(item => item.skill.name === current.name)) return current;
    return visible[0]?.skill;
  });

  const inspectorActions = createMemo<InspectorActionItem[]>(() => {
    const skill = activeSkill();
    const list: InspectorActionItem[] = [];
    if (skill && !skill.disableModelInvocation) {
      for (const mode of SKILL_VISIBILITIES) {
        const active = currentVisibility(skill) === mode;
        list.push({
          id: `vis:${mode}`,
          label: active ? `${visibilityLabels[mode]} (current)` : `Set ${visibilityLabels[mode]}`,
          tone: active ? visibilityTone(mode) : undefined,
          onTrigger: () => setVisibility(skill, mode),
        });
      }
    }
    list.push({
      id: 'sort',
      label: sortByTokens() ? 'Sort alphabetically' : 'Sort by token size',
      hint: 't',
      onTrigger: () => setSortByTokens(value => !value),
    });
    return list;
  });

  const focus = useMasterDetailFocus({
    enabled: split,
    actions: inspectorActions,
    isInputBusy: () => saving() || Boolean(saveError()),
  });

  const selectSourceTab = (next: SkillSourceTab) => {
    if (saving() || Boolean(saveError())) return;
    setSourceTab(next);
    setListCursor(0);
    focus.focusMaster();
  };

  const rotateSourceTab = (delta: 1 | -1) => {
    const idx = SOURCE_TABS.indexOf(sourceTab());
    selectSourceTab(SOURCE_TABS[(idx + delta + SOURCE_TABS.length) % SOURCE_TABS.length]!);
  };

  createKeybindings(
    {
      Tabs: {
        'tabs:next': stroke => {
          if (stroke.key === 'right') return false;
          rotateSourceTab(1);
        },
        'tabs:previous': stroke => {
          if (stroke.key === 'left') return false;
          rotateSourceTab(-1);
        },
      },
    },
    {
      isActive: () => !props.embedded && !saveError() && !saving() && !focus.detailFocused() && !searchQuery(),
    },
  );

  createEffect(() => {
    props.onSubflowChange?.(Boolean(saveError() || saving() || focus.detailFocused()));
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
    setErrorCursor(0);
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
        setErrorCursor(0);
        if (fromTabSwitch && props.onRetrySuccess) props.onRetrySuccess();
        else {
          props.onClearSaveError?.();
          closeDialog();
        }
      } else {
        setErrorCursor(0);
        setLocalSaveError('Could not save skill visibility changes.');
      }
    } catch {
      setErrorCursor(0);
      setLocalSaveError('Could not save skill visibility changes.');
    } finally {
      setSaving(false);
    }
  };

  useKeymap(
    {
      previous: () => setErrorCursor(n => Math.max(0, n - 1)),
      next: () => setErrorCursor(n => Math.min(1, n + 1)),
      submit: () => {
        if (saving()) return;
        if (errorCursor() === 0) void flushChanges(Boolean(props.saveError));
        else discardAndClose();
      },
      close: () => {
        if (!saving()) discardAndClose();
      },
    },
    {isActive: () => Boolean(saveError())},
  );

  const toggle = (skill: SkillMetadata) => {
    if (skill.disableModelInvocation) return;
    const currentChanges = changes();
    const initial = skill.visibility ?? 'on';
    const current = Object.hasOwn(currentChanges, skill.name) ? currentChanges[skill.name]! : initial;
    const next = SKILL_VISIBILITIES[(SKILL_VISIBILITIES.indexOf(current) + 1) % SKILL_VISIBILITIES.length]!;
    const updated = {...currentChanges};
    if (next === initial) delete updated[skill.name];
    else updated[skill.name] = next;
    setChanges(updated);
    props.onChange(updated);
  };

  const handleCancelOrClose = () => {
    if (props.onFlush && Object.keys(changes()).length > 0) {
      void flushChanges(false);
      return;
    }
    closeDialog();
  };

  const diagnostics = createMemo(() =>
    [
      ...catalog().errors.map(d => ({...d, tone: 'error' as const})),
      ...catalog().warnings.map(d => ({...d, tone: 'warning' as const})),
    ].slice(0, 3),
  );

  const skillDiagnostics = createMemo(() => {
    const skill = activeSkill();
    const all = diagnostics();
    if (!skill || all.length === 0) return [];
    return all.filter(
      d =>
        !d.path ||
        d.path === skill.path ||
        d.path === skill.shortPath ||
        (skill.directory && d.path.startsWith(skill.directory)),
    );
  });

  const activeGroupCount = createMemo(() => {
    if (sourceTab() !== 'all') return 0;
    const counts = sourceCounts();
    return (counts.project > 0 ? 1 : 0) + (counts.user > 0 ? 1 : 0) + (counts.system > 0 ? 1 : 0);
  });

  const compactRows = () => Boolean(availableRows() && availableRows()! < 18);
  const showTabHint = () => !focus.detailFocused() && (availableRows() ?? 24) >= 20 && size.width >= 56;
  const studioChromeRows = () => 1 + (showTabHint() ? 1 : 0) + (size.width < 52 ? 2 : 1);
  const searchRows = () => (compactRows() ? 1 : 3);
  const bannerRows = () => diagnostics().length + (!split() && activeSkill() && (availableRows() ?? 24) >= 20 ? 1 : 0);
  const visibleRows = () => {
    const screenBudget = availableRows();
    if (fullScreen() && screenBudget) {
      const footerRows = (!props.embedded && screenBudget >= 18 ? 1 : 0) + (size.width < 44 ? 2 : 1);
      const groupAndOverflow = Math.min(3, activeGroupCount()) + (compactRows() ? 0 : 1);
      const chrome = 2 + studioChromeRows() + searchRows() + bannerRows() + footerRows + groupAndOverflow;
      const computed = Math.max(1, screenBudget - chrome);
      return props.visibleRows !== undefined ? Math.min(size.visibleRows, computed) : computed;
    }
    const base = Math.max(1, size.visibleRows - Math.max(0, bannerRows() - 1) - (compactRows() ? 0 : 1));
    if (!screenBudget) return base;
    const chrome =
      (props.embedded ? 2 : 3) + studioChromeRows() + searchRows() + bannerRows() + (compactRows() ? 1 : 2);
    return Math.max(1, Math.min(base, screenBudget - chrome));
  };

  const footerItems = createMemo<readonly FooterActionItem[]>(() => {
    const filtering = Boolean(searchQuery());
    const closeLabel = filtering ? 'clear' : 'save and close';
    const closeTrigger = filtering ? undefined : handleCancelOrClose;
    const toggleActive = () => {
      const skill = activeSkill();
      if (skill) toggle(skill);
    };

    if (split()) {
      if (focus.detailFocused()) {
        return [
          {id: 'nav', keys: '↑/↓', label: 'action'},
          {id: 'apply', keys: 'Enter', label: 'apply', onTrigger: () => focus.invokeAction(focus.actionCursor())},
          {id: 'back', keys: '←/Esc', label: 'back to list', onTrigger: () => focus.focusMaster()},
        ];
      }
      return [
        {id: 'nav', keys: '↑/↓', label: 'move'},
        {id: 'toggle', keys: 'Space', label: 'toggle', onTrigger: toggleActive},
        {id: 'actions', keys: '→', label: 'actions', onTrigger: () => focus.focusDetail(0)},
        {id: 'sort', keys: 't', label: 'sort', onTrigger: () => setSortByTokens(value => !value)},
        {id: 'close', keys: 'Esc', label: closeLabel, onTrigger: closeTrigger},
      ];
    }

    if (overviewStats().totalCount === 0) {
      return [{id: 'close', keys: 'Esc', label: 'close', onTrigger: handleCancelOrClose}];
    }
    if (size.width < 64) {
      const compactItems: FooterActionItem[] = [
        {id: 'toggle', keys: 'Space', label: 'toggle', onTrigger: toggleActive},
      ];
      if (size.width >= 48) {
        compactItems.push({id: 'sort', keys: 't', label: 'sort', onTrigger: () => setSortByTokens(value => !value)});
      }
      compactItems.push({id: 'close', keys: 'Esc', label: closeLabel, onTrigger: closeTrigger});
      return compactItems;
    }
    return [
      {id: 'toggle', keys: 'Space/Enter', label: 'visibility', onTrigger: toggleActive},
      {id: 'sort', keys: 't', label: 'sort', onTrigger: () => setSortByTokens(value => !value)},
      {id: 'close', keys: 'Esc', label: closeLabel, onTrigger: closeTrigger},
    ];
  });

  const emptyMessage = () => {
    const tab = sourceTab();
    if (tab === 'all' || overviewStats().totalCount === 0) return 'No skills available.';
    return `No ${groups[tab]} skills.`;
  };

  const errorView = () => (
    <Box flexDirection="column" width="100%" minWidth={0}>
      <TextLine color={theme.color('error')}>{`⚠ ${safeText(saveError())}`}</TextLine>
      <TextLine color={theme.color('foregroundMuted')}>
        Retry saving skill visibility overrides or discard unsaved changes to close.
      </TextLine>
      <Show when={saving()}>
        <TextLine color={theme.color('info')}>Saving skill changes…</TextLine>
      </Show>
      <OptionList
        width={size.width - 4}
        cursor={errorCursor()}
        onCursorChange={setErrorCursor}
        isActive={!saving()}
        items={[
          {id: 'retry', label: 'Retry save', numbered: false},
          {id: 'discard', label: 'Discard changes & close', numbered: false},
        ]}
      />
      <TextLine color={theme.color('foregroundMuted')}>Enter select · Esc discard & close</TextLine>
    </Box>
  );

  const body = () => (
    <Show when={!saveError()} fallback={errorView()}>
      <Box
        flexDirection="column"
        width="100%"
        minWidth={0}
        flexGrow={fullScreen() ? 1 : undefined}
        minHeight={fullScreen() ? 0 : undefined}
      >
        <Box flexDirection="column" width="100%" minWidth={0} flexShrink={0}>
          <StudioTabs
            tabs={studioTabs()}
            selected={sourceTab()}
            onSelect={selectSourceTab}
            width={Math.max(20, size.width - 4)}
            embedded={props.embedded}
            isActive={!saving() && !focus.detailFocused()}
            showHint={showTabHint()}
          />
          <Show
            when={overviewStats().totalCount > 0}
            fallback={
              <StudioEmptyState
                intro="Skills give Cosmew reusable workflows. Add .cosmew/skills/<name>/SKILL.md to create one."
                width={size.width}
              />
            }
          >
            <StudioOverview total={overviewStats().totalLabel} segments={overviewStats().segments} width={size.width} />
          </Show>
          <For each={diagnostics()}>
            {diagnostic => (
              <TextLine color={theme.color(diagnostic.tone)}>
                {`${diagnostic.code}${diagnostic.path ? ` · ${diagnostic.path}` : ''}`}
              </TextLine>
            )}
          </For>
        </Box>
        <MasterDetailPane
          width={Math.max(20, size.width - 4)}
          rows={availableRows()}
          minSplitWidth={82}
          masterRatio={0.46}
          masterMin={36}
          focus={focus}
          actions={inspectorActions()}
          master={(_masterWidth, isSplit) => (
            <>
              <Show when={!isSplit && activeSkill() && (availableRows() ?? 24) >= 20 ? activeSkill() : undefined}>
                {skill => <TextLine>{`Source: ${skill().shortPath}`}</TextLine>}
              </Show>
              <ListPicker
                items={items()}
                cursor={listCursor()}
                onCursorChange={setListCursor}
                onQueryChange={setSearchQuery}
                onSelect={item => toggle(item.skill)}
                onCancel={
                  props.onFlush && Object.keys(changes()).length > 0
                    ? () => void flushChanges(false)
                    : props.onClose
                      ? props.onClose
                      : undefined
                }
                onHighlight={item => setHighlighted(item.skill)}
                hint={false}
                showSearch
                placeholder="Filter skills…"
                empty={emptyMessage()}
                visibleRows={visibleRows()}
                isActive={!saving() && !focus.detailFocused()}
                onTextKey={(key, query, item) => {
                  if (!query && !searchQuery()) {
                    if (key === '1') {
                      selectSourceTab('all');
                      return true;
                    }
                    if (key === '2') {
                      selectSourceTab('project');
                      return true;
                    }
                    if (key === '3') {
                      selectSourceTab('user');
                      return true;
                    }
                    if (key === '4') {
                      selectSourceTab('system');
                      return true;
                    }
                  }
                  if (key === 't' && !query) {
                    setSortByTokens(value => !value);
                    return true;
                  }
                  if (key === ' ' && !query && item) {
                    toggle(item.skill);
                    return true;
                  }
                  return false;
                }}
              />
            </>
          )}
          detail={detailWidth => {
            const wrapWidth = Math.max(16, detailWidth - 2);
            return (
              <Show
                when={activeSkill()}
                fallback={
                  <TextLine color={theme.color('foregroundMuted')}>
                    Add reusable instruction packs in .cosmew/skills/&lt;name&gt;/SKILL.md or ~/.cosmew/skills/.
                  </TextLine>
                }
              >
                {skill => {
                  const vis = () => currentVisibility(skill());
                  return (
                    <Box flexDirection="column" width={detailWidth} minWidth={0}>
                      <Text bold color={ui.color('rule')} wrap="truncate-end">
                        {`/${safeText(skill().name)}`}
                      </Text>
                      <StudioSection title="Details" width={detailWidth} marginTop={1}>
                        <StudioMetaGrid
                          width={detailWidth}
                          rows={[
                            {
                              label: 'Visibility',
                              value: visibilityLabels[vis()],
                              tone: visibilityMetaTone(vis()),
                            },
                            {label: 'Source', value: groups[skill().source]},
                            {label: 'Size', value: `~${tokens(skill())} tokens`, tone: 'info'},
                            {
                              label: 'Model call',
                              value: skill().disableModelInvocation ? 'User only' : 'Allowed',
                              tone: skill().disableModelInvocation ? 'warning' : 'success',
                            },
                            {label: 'File path', value: skill().shortPath},
                          ]}
                        />
                      </StudioSection>
                      <StudioSection title="Description" width={detailWidth} marginTop={1}>
                        <For each={wrapText(safeText(skill().description || 'No description provided.'), wrapWidth)}>
                          {line => <TextLine>{line}</TextLine>}
                        </For>
                      </StudioSection>
                      <StudioSection title="Visibility mode" width={detailWidth} marginTop={1}>
                        <For each={wrapText(visibilityGuides[vis()], wrapWidth)}>
                          {line => <TextLine color={theme.color('foregroundMuted')}>{line}</TextLine>}
                        </For>
                        <Show when={skill().disableModelInvocation}>
                          <TextLine color={theme.color('warning')}>
                            Locked by skill author (disableModelInvocation).
                          </TextLine>
                        </Show>
                        <Show when={skillDiagnostics().length > 0}>
                          <For each={skillDiagnostics()}>
                            {diag => (
                              <TextLine color={theme.color(diag.tone)}>
                                {`⚠ ${safeText(diag.code)}${diag.path ? ` · ${safeText(diag.path)}` : ''}`}
                              </TextLine>
                            )}
                          </For>
                        </Show>
                      </StudioSection>
                      <InspectorActions
                        actions={inspectorActions()}
                        focused={focus.detailFocused()}
                        cursor={focus.actionCursor()}
                        onInvoke={idx => focus.invokeAction(idx)}
                      />
                    </Box>
                  );
                }}
              </Show>
            );
          }}
        />
        <Show when={props.embedded}>
          <ClickableFooterBar items={footerItems()} isActive={!saving()} />
        </Show>
      </Box>
    </Show>
  );

  return (
    <Show when={!props.embedded} fallback={body()}>
      <Panel
        title="Skills"
        width={size.width}
        focused
        onClose={() => {
          if (saveError()) {
            if (!saving()) discardAndClose();
            return;
          }
          handleCancelOrClose();
        }}
        footer={!saveError() ? <ClickableFooterBar items={footerItems()} isActive={!saving()} /> : null}
      >
        {body()}
      </Panel>
    </Show>
  );
}
