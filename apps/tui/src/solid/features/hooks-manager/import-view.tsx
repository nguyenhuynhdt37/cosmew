/** @jsxImportSource @opentui/solid */
import {createMemo} from 'solid-js';
import type {
  HookEventName,
  HookHandlerDefinition,
  HookImportCandidate,
  HookImportSource,
  HookSettingsScope,
} from '@cosmew/contracts';
import {
  OpenDialogSelect,
  OpenDialogTabs,
  safeText,
  type OpenDialogSelectKeybind,
  type OpenDialogSelectOption,
  type OpenDialogStatusNotice,
  type OpenDialogTabItem,
} from '../../ui';
import {shortHookPath} from './configured-view';
import {formatDefinitionSummary} from './templates-view';

export interface ImportCandidateRow {
  source: HookImportSource;
  candidate: HookImportCandidate;
}

function isRowUntrusted(row: ImportCandidateRow): boolean {
  return Boolean(row.candidate.untrustedWorkspace || row.source.untrustedWorkspace);
}

function buildImportDetailLines(
  row: ImportCandidateRow | undefined,
  sources: readonly HookImportSource[],
  includeWorkspace: boolean,
): readonly string[] {
  if (!row) {
    const problems = sources.flatMap(src => src.problems.map(p => `${src.label}: ${p}`));
    const lines = [
      'Scans hooks from Claude Code (~/.claude/settings.json), Codex (~/.codex/hooks.json), and Cursor.',
      includeWorkspace
        ? '⚠ Untrusted workspace scan enabled — verify every command before importing.'
        : 'Press Ctrl+W to opt-in to scanning workspace .claude/settings.json (untrusted), or Ctrl+R to rescan.',
    ];
    if (problems.length > 0) lines.push(`⚠ ${safeText(problems[0]!)}`);
    return lines.slice(0, 3);
  }

  const c = row.candidate;
  const preview = formatDefinitionSummary(c.definition);
  const untrusted = isRowUntrusted(row);
  const lines: string[] = [
    `${preview.label}: ${safeText(preview.body)}`,
    [
      `Source: ${safeText(row.source.label)} (${shortHookPath(row.source.path)})`,
      `Matcher: ${c.matcher ? safeText(c.matcher) : 'all'}`,
      c.alreadyConfigured ? 'Already configured' : 'New',
      ...(c.flags.length ? [c.flags.join(', ')] : []),
    ].join(' · '),
  ];
  if (untrusted) {
    lines.push('⚠ Untrusted workspace hook — verify carefully; Local scope keeps SHA-256 trust gate.');
  } else if (row.source.problems.length > 0) {
    lines.push(`⚠ ${safeText(row.source.problems[0]!)}`);
  } else {
    lines.push('Press Enter to pick User or Local scope and import immediately.');
  }
  return lines.slice(0, 3);
}

export interface ImportHooksViewProps<TTab extends string = string> {
  sources: readonly HookImportSource[];
  loading: boolean;
  includeWorkspace: boolean;
  tabs: readonly OpenDialogTabItem<TTab>[];
  selectedTab: TTab;
  onSelectTab: (tab: TTab) => void;
  width: number;
  embedded?: boolean;
  busy: boolean;
  isActive: boolean;
  query?: string;
  onQueryChange?: (query: string) => void;
  notice?: OpenDialogStatusNotice;
  onRawPaste?: (text: string) => boolean;
  onPickCandidate: (row: ImportCandidateRow) => void;
  onImportAllTrusted: (
    items: Array<{event: HookEventName; matcher?: string; definition: HookHandlerDefinition}>,
  ) => void;
  onQuickTest: (draft: {event: HookEventName; matcher?: string; definition: HookHandlerDefinition}) => void;
  onToggleWorkspace: () => void;
  onOpenAdd: () => void;
  onRescan: () => void;
  onClose: () => void;
}

/** 1-column full-viewport Import Hooks browser discovering hooks from Claude Code / Codex / Cursor. */
export function ImportHooksView<TTab extends string = string>(props: ImportHooksViewProps<TTab>) {
  const flatRows = createMemo<readonly ImportCandidateRow[]>(() =>
    props.sources.flatMap(source => source.candidates.map(candidate => ({source, candidate}))),
  );

  const trustedNewRows = createMemo(() =>
    flatRows().filter(row => !row.candidate.alreadyConfigured && !isRowUntrusted(row)),
  );

  const options = createMemo<OpenDialogSelectOption<ImportCandidateRow>[]>(() =>
    flatRows().map(row => {
      const c = row.candidate;
      const untrusted = isRowUntrusted(row);
      const title = c.matcher ? `${c.event} · ${safeText(c.matcher)}` : c.event;
      const category = row.source.untrustedWorkspace
        ? `${safeText(row.source.label)} ⚠ Untrusted`
        : safeText(row.source.label);
      return {
        id: c.id,
        value: row,
        title,
        description: safeText(c.summary),
        category,
        footer: untrusted ? 'Untrusted ⚠' : c.alreadyConfigured ? 'Configured ✓' : 'Ready',
        footerTone: untrusted ? 'warning' : c.alreadyConfigured ? 'dim' : 'success',
        searchText: [
          row.source.label,
          row.source.path,
          c.event,
          c.matcher ?? '',
          c.summary,
          c.origin,
          c.definition.type,
          ...c.flags,
          untrusted ? 'untrusted workspace' : '',
        ].join(' '),
      };
    }),
  );

  const effectiveNotice = createMemo<OpenDialogStatusNotice | undefined>(() => {
    if (props.notice) return props.notice;
    if (props.includeWorkspace) {
      return {
        text: 'Untrusted workspace scan enabled (.claude/settings.json) — review every command before importing.',
        tone: 'warning',
      };
    }
    return undefined;
  });

  const keybinds = createMemo<readonly OpenDialogSelectKeybind<ImportCandidateRow>[]>(() => [
    {
      id: 'add',
      chord: 'ctrl+a',
      title: 'add',
      disabled: props.busy,
      onTrigger: () => props.onOpenAdd(),
    },
    {
      id: 'test',
      chord: 'ctrl+t',
      title: 'test',
      disabled: active => props.busy || !active,
      onTrigger: active => {
        if (!active) return;
        const c = active.value.candidate;
        props.onQuickTest({event: c.event, matcher: c.matcher, definition: c.definition});
      },
    },
    {
      id: 'import-all',
      chord: 'ctrl+i',
      title: `import all (${trustedNewRows().length})`,
      tone: 'success',
      hidden: () => trustedNewRows().length === 0,
      disabled: props.busy,
      onTrigger: () => {
        const items = trustedNewRows().map(r => ({
          event: r.candidate.event,
          ...(r.candidate.matcher ? {matcher: r.candidate.matcher} : {}),
          definition: r.candidate.definition,
        }));
        if (items.length > 0) props.onImportAllTrusted(items);
      },
    },
    {
      id: 'workspace',
      chord: 'ctrl+w',
      title: props.includeWorkspace ? 'hide ws' : 'scan ws',
      tone: props.includeWorkspace ? 'warning' : undefined,
      disabled: props.busy,
      onTrigger: () => props.onToggleWorkspace(),
    },
    {
      id: 'refresh',
      chord: 'ctrl+r',
      title: 'rescan',
      disabled: props.busy,
      onTrigger: () => props.onRescan(),
    },
  ]);

  return (
    <OpenDialogSelect<ImportCandidateRow, TTab>
      title="Import Hooks"
      placeholder="Search discovered hooks from Claude Code, Codex, Cursor…"
      options={options()}
      loading={props.loading && flatRows().length === 0}
      loadingText="Scanning Claude Code, Codex, and Cursor hook configs…"
      query={props.query}
      onQueryChange={props.onQueryChange}
      onRawPaste={props.onRawPaste}
      tabs={props.embedded ? undefined : props.tabs}
      selectedTab={props.embedded ? undefined : props.selectedTab}
      onSelectTab={props.embedded ? undefined : props.onSelectTab}
      subheader={
        props.embedded ? (
          <OpenDialogTabs
            tabs={props.tabs}
            selected={props.selectedTab}
            onSelect={props.onSelectTab}
            width={props.width}
            isActive={props.isActive && !props.busy}
          />
        ) : undefined
      }
      emptyText="No external hooks detected in Claude Code or Codex configs. Press Ctrl+W to opt-in to workspace scan, or Ctrl+R to rescan."
      noMatchText="No matching import candidates. Press Esc to clear search."
      notice={effectiveNotice()}
      detailLines={active => buildImportDetailLines(active?.value, props.sources, props.includeWorkspace)}
      selectLabel={active => (active ? 'import' : undefined)}
      onSelect={opt => {
        if (!props.busy) props.onPickCandidate(opt.value);
      }}
      keybinds={keybinds()}
      width={props.width}
      embedded={props.embedded}
      isActive={props.isActive}
      onClose={props.onClose}
    />
  );
}

type ImportScopeChoice = 'user' | 'local' | 'customize' | 'dry-run';

export interface ImportCandidatePickerProps {
  row: ImportCandidateRow;
  width: number;
  embedded?: boolean;
  busy: boolean;
  isActive: boolean;
  notice?: OpenDialogStatusNotice;
  onImport: (
    scope: HookSettingsScope,
    items: Array<{event: HookEventName; matcher?: string; definition: HookHandlerDefinition}>,
  ) => void;
  onCustomize: (row: ImportCandidateRow) => void;
  onDryRun: (draft: {event: HookEventName; matcher?: string; definition: HookHandlerDefinition}) => void;
  onBack: () => void;
}

/** Scope picker for importing a discovered external hook safely in 1 step. */
export function ImportCandidatePicker(props: ImportCandidatePickerProps) {
  const untrusted = () => isRowUntrusted(props.row);

  const options = createMemo<OpenDialogSelectOption<ImportScopeChoice>[]>(() => {
    const userOption: OpenDialogSelectOption<ImportScopeChoice> = {
      id: 'import-user',
      value: 'user',
      title: 'Import to User (~/.cosmew/settings.json)',
      category: 'Destination Scope',
      description: untrusted()
        ? '⚠ Untrusted workspace command — verify carefully before activating in User scope'
        : 'Personal settings — active immediately',
      footer: untrusted() ? 'Verify ⚠' : 'Active now',
      footerTone: untrusted() ? 'warning' : 'success',
      disabled: props.busy,
    };
    const localOption: OpenDialogSelectOption<ImportScopeChoice> = {
      id: 'import-local',
      value: 'local',
      title: 'Import to Local (.cosmew/settings.local.json)',
      category: 'Destination Scope',
      description: 'Repository local — stays untrusted until approved in /permissions',
      footer: 'SHA-256 trust',
      footerTone: 'warning',
      disabled: props.busy,
    };
    // For untrusted workspace hooks, put the safer SHA-256-gated Local scope first.
    const scopeOptions = untrusted() ? [localOption, userOption] : [userOption, localOption];
    return [
      ...scopeOptions,
      {
        id: 'dry-run',
        value: 'dry-run',
        title: 'Dry-run Test before importing',
        category: 'Options',
        description: 'Validate matcher & schema safely without executing',
        footer: 'Safe',
        footerTone: 'path',
        disabled: props.busy,
      },
      {
        id: 'customize',
        value: 'customize',
        title: 'Customize before saving',
        category: 'Options',
        description: 'Open Quick Hook Builder prefilled with this hook',
        footer: 'Builder →',
        footerTone: 'accent',
        disabled: props.busy,
      },
    ];
  });

  const handleSelect = (opt: OpenDialogSelectOption<ImportScopeChoice>) => {
    if (props.busy) return;
    const c = props.row.candidate;
    if (opt.value === 'user' || opt.value === 'local') {
      props.onImport(opt.value, [
        {
          event: c.event,
          ...(c.matcher ? {matcher: c.matcher} : {}),
          definition: c.definition,
        },
      ]);
    } else if (opt.value === 'customize') {
      props.onCustomize(props.row);
    } else {
      props.onDryRun({event: c.event, matcher: c.matcher, definition: c.definition});
    }
  };

  const title = () => {
    const c = props.row.candidate;
    return `Import · ${c.event}${c.matcher ? ` · ${safeText(c.matcher)}` : ''}`;
  };

  return (
    <OpenDialogSelect<ImportScopeChoice>
      title={title()}
      subtitle={safeText(props.row.source.label)}
      filterable={false}
      options={options()}
      notice={props.notice}
      detailLines={() => buildImportDetailLines(props.row, [props.row.source], untrusted())}
      selectLabel="import"
      closeLabel="esc back"
      onSelect={handleSelect}
      width={props.width}
      embedded={props.embedded}
      isActive={props.isActive}
      onClose={props.onBack}
    />
  );
}
