/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, For} from 'solid-js';
import {SKILL_VISIBILITIES, type SkillMetadata, type SkillVisibility} from '@cosmew/contracts';
import {useClient} from '../../contexts/client';
import {TextLine} from '../../ui';
import {PickerDialog, useDialogRefresh, useDialogSize, type DialogProps} from '../../ui/picker-dialog';

const sources = ['project', 'user', 'system'] as const;
const groups = {project: 'Project', user: 'Personal', system: 'Built-in'};
const visibilityLabels: Record<SkillVisibility, string> = {
  on: 'on',
  'name-only': 'name-only',
  'user-invocable-only': 'user-only',
  off: 'off',
};

export function SkillsDialog(props: DialogProps & {onChange(changes: Record<string, SkillVisibility>): void}) {
  const client = useClient();
  const {revision} = useDialogRefresh();
  const catalog = createMemo(() => {
    revision();
    return client.skills();
  });
  const [changes, setChanges] = createSignal<Record<string, SkillVisibility>>({});
  const [sortByTokens, setSortByTokens] = createSignal(false);
  const size = useDialogSize(props);
  const tokens = (skill: SkillMetadata) => Math.ceil(Buffer.byteLength(skill.description) / 3);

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
            description: `${byTokens ? `~${tokens(skill)} tokens · ` : ''}${skill.description}`,
            keywords: `${skill.source} ${skill.shortPath}`,
            group: groups[source],
            skill,
          };
        }),
    );
  });

  const diagnostics = createMemo(() => [...catalog().errors, ...catalog().warnings].slice(0, 3));

  return (
    <PickerDialog
      title="Skills"
      width={size.width}
      visibleRows={Math.max(1, size.visibleRows - sources.length)}
      showSearch
      placeholder="Filter by name, description or source…"
      hint="↑/↓ navigate · Space/Enter change visibility · t sort · Esc save"
      onTextKey={(key, query, item) => {
        if (key === 't' && !query) {
          setSortByTokens(value => !value);
          return true;
        }
        if (key === ' ' && item) {
          toggle(item.skill);
          return true;
        }
        return false;
      }}
      items={items()}
      onSelect={item => toggle(item.skill)}
    >
      <For each={diagnostics()}>
        {diagnostic => <TextLine>{`${diagnostic.code}${diagnostic.path ? ` · ${diagnostic.path}` : ''}`}</TextLine>}
      </For>
    </PickerDialog>
  );
}
