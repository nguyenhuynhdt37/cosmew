/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createSignal, For, Show} from 'solid-js';
import {SKILL_VISIBILITIES, type SkillMetadata, type SkillVisibility} from '@cosmew/contracts';
import {useClient} from '../../contexts/client';
import {useOverlay} from '../../contexts/overlay';
import {useTheme} from '../../contexts/theme';
import {Box, ListPicker, TextLine, safeText, useDialogRows, type UiThemeToken} from '../../ui';
import {OptionList} from '../../ui/option-list';
import {useKeymap} from '../../contexts/keymap';
import {Dialog, useDialogRefresh, useDialogSize, type DialogProps} from '../../ui/picker-dialog';

const sources = ['project', 'user', 'system'] as const;
const groups = {project: 'Project', user: 'Personal', system: 'Built-in'};
const visibilityLabels: Record<SkillVisibility, string> = {
  on: 'Enabled',
  'name-only': 'Name only',
  'user-invocable-only': 'User only',
  off: 'Disabled',
};

function visibilityTone(visibility: SkillVisibility): UiThemeToken {
  if (visibility === 'on') return 'success';
  if (visibility === 'off') return 'dim';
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
  const {revision} = useDialogRefresh();
  const availableRows = useDialogRows();
  const catalog = createMemo(() => {
    revision();
    return client.skills();
  });
  const [changes, setChanges] = createSignal<Record<string, SkillVisibility>>({});
  const [sortByTokens, setSortByTokens] = createSignal(false);
  const [highlighted, setHighlighted] = createSignal<SkillMetadata>();
  const [localSaveError, setLocalSaveError] = createSignal('');
  const [saving, setSaving] = createSignal(false);
  const [errorCursor, setErrorCursor] = createSignal(0);
  const size = useDialogSize(props);
  const tokens = (skill: SkillMetadata) => Math.ceil(Buffer.byteLength(skill.description) / 3);
  const saveError = () => localSaveError() || props.saveError || '';

  createEffect(() => {
    props.onSubflowChange?.(Boolean(saveError() || saving()));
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

  const items = createMemo(() => {
    const currentChanges = changes();
    const byTokens = sortByTokens();
    const {skills} = catalog();
    return sources.flatMap(source =>
      skills
        .filter(skill => skill.source === source)
        .sort((a, b) => (byTokens ? tokens(b) - tokens(a) : 0) || a.name.localeCompare(b.name))
        .map(skill => {
          const visibility = Object.hasOwn(currentChanges, skill.name)
            ? currentChanges[skill.name]!
            : (skill.visibility ?? (skill.disableModelInvocation ? 'user-invocable-only' : 'on'));
          return {
            id: skill.name,
            label: `/${skill.name} [${visibilityLabels[visibility]}${skill.disableModelInvocation ? ' · locked' : ''}]`,
            labelTone: visibilityTone(visibility),
            dim: visibility === 'off',
            description: `${byTokens ? `~${tokens(skill)} tokens · ` : ''}${skill.description}`,
            keywords: `${skill.source} ${skill.shortPath}`,
            group: groups[source],
            skill,
          };
        }),
    );
  });

  const diagnostics = createMemo(() =>
    [
      ...catalog().errors.map(d => ({...d, tone: 'error' as const})),
      ...catalog().warnings.map(d => ({...d, tone: 'warning' as const})),
    ].slice(0, 3),
  );

  const compactRows = () => Boolean(availableRows() && availableRows()! < 18);
  const searchRows = () => (compactRows() ? 1 : 3);
  const bannerRows = () =>
    (!items().length ? 2 : 0) + diagnostics().length + (highlighted() && (availableRows() ?? 24) >= 20 ? 1 : 0);
  const visibleRows = () => {
    const screenBudget = availableRows();
    const base = Math.max(1, size.visibleRows - Math.max(0, bannerRows() - 1) - (compactRows() ? 0 : 1));
    if (!screenBudget) return base;
    const chrome = (props.embedded ? 3 : 4) + searchRows() + bannerRows() + (compactRows() ? 1 : 2);
    return Math.max(1, Math.min(base, screenBudget - chrome));
  };

  const hint = () =>
    !items().length
      ? 'Esc close'
      : size.width < 64
        ? 'Space toggle · Esc save and close'
        : 'Space/Enter visibility · t sort · Esc save and close';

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
      <Box flexDirection="column" width="100%" minWidth={0}>
        <Show when={!items().length}>
          <TextLine>Skills are reusable instructions.</TextLine>
          <TextLine>Add .cosmew/skills/&lt;name&gt;/SKILL.md.</TextLine>
        </Show>
        <For each={diagnostics()}>
          {diagnostic => (
            <TextLine color={theme.color(diagnostic.tone)}>
              {`${diagnostic.code}${diagnostic.path ? ` · ${diagnostic.path}` : ''}`}
            </TextLine>
          )}
        </For>
        <Show when={highlighted() && (availableRows() ?? 24) >= 20 ? highlighted() : undefined}>
          {skill => <TextLine>{`Source: ${skill().shortPath}`}</TextLine>}
        </Show>
        <ListPicker
          items={items()}
          onSelect={item => toggle(item.skill)}
          onCancel={
            props.onFlush && Object.keys(changes()).length > 0
              ? () => void flushChanges(false)
              : props.onClose
                ? props.onClose
                : undefined
          }
          onHighlight={item => setHighlighted(item.skill)}
          hint={hint()}
          showSearch
          placeholder="Filter skills…"
          empty="No skills available."
          visibleRows={visibleRows()}
          isActive={!saving()}
          onTextKey={(key, query, item) => {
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
      </Box>
    </Show>
  );

  return (
    <Show when={!props.embedded} fallback={body()}>
      <Dialog title="Skills" width={size.width} visibleRows={size.visibleRows}>
        {body()}
      </Dialog>
    </Show>
  );
}
