/** @jsxImportSource @opentui/solid */
import {createMemo} from 'solid-js';
import type {
  HookEventName,
  HookHandlerDefinition,
  HookSettingsScope,
  HookTemplate,
  HookTemplateCategory,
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

type DisplayTemplateGroup = 'Safety' | 'Formatting' | 'Testing' | 'Notifications' | 'Context';

const GROUP_ORDER: Readonly<Record<DisplayTemplateGroup, number>> = {
  Safety: 0,
  Formatting: 1,
  Testing: 2,
  Notifications: 3,
  Context: 4,
};

export function templateCategoryGroup(category: HookTemplateCategory): DisplayTemplateGroup {
  switch (category) {
    case 'security':
    case 'audit':
      return 'Safety';
    case 'formatting':
      return 'Formatting';
    case 'quality':
    case 'verification':
      return 'Testing';
    case 'notifications':
      return 'Notifications';
    case 'context':
      return 'Context';
  }
}

export function formatDefinitionSummary(definition: HookHandlerDefinition): {label: string; body: string} {
  switch (definition.type) {
    case 'command':
      return {label: 'Command', body: definition.command};
    case 'http':
      return {label: 'HTTP Webhook', body: definition.url};
    case 'prompt':
      return {label: 'Prompt', body: definition.prompt};
    case 'agent':
      return {label: 'Agent Prompt', body: definition.prompt};
    case 'mcp_tool':
      return {label: 'MCP Tool', body: `${definition.server}/${definition.tool}`};
  }
}

function formatDefinitionFlags(definition: HookHandlerDefinition): string {
  const flags: string[] = [];
  if ('async' in definition && definition.async) flags.push('async');
  if (definition.onFailure === 'block') flags.push('onFailure: block');
  if (definition.timeout !== undefined) flags.push(`${definition.timeout}s`);
  return flags.join(' · ');
}

function buildTemplateDetailLines(tpl: HookTemplate | undefined): readonly string[] {
  if (!tpl) {
    return [
      'Type to fuzzy-search 14 battle-tested templates across Safety, Formatting, Testing, Notifications & Context.',
    ];
  }
  const preview = formatDefinitionSummary(tpl.definition);
  const flags = formatDefinitionFlags(tpl.definition);
  const lines: string[] = [
    `${preview.label}: ${safeText(preview.body)}`,
    [
      `Event: ${tpl.event}`,
      `Matcher: ${tpl.matcher ? safeText(tpl.matcher) : 'all'}`,
      `Category: ${templateCategoryGroup(tpl.category)}`,
      ...(flags ? [flags] : []),
    ].join(' · '),
  ];
  if (tpl.requirements?.length) {
    lines.push(`Requires: ${safeText(tpl.requirements.join(', '))}`);
  } else if (tpl.notes) {
    lines.push(safeText(tpl.notes));
  } else {
    lines.push('Press Enter to install to User (active now) or Local (SHA-256 trust), or customize.');
  }
  return lines.slice(0, 3);
}

export interface TemplatesBrowserViewProps<TTab extends string = string> {
  templates: readonly HookTemplate[];
  loading: boolean;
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
  onPickTemplate: (template: HookTemplate) => void;
  onQuickTest: (draft: {event: HookEventName; matcher?: string; definition: HookHandlerDefinition}) => void;
  onOpenAdd: () => void;
  onReload: () => void;
  onClose: () => void;
}

/** 1-column full-viewport Templates catalog grouped into Safety, Formatting, Testing, Notifications & Context. */
export function TemplatesBrowserView<TTab extends string = string>(props: TemplatesBrowserViewProps<TTab>) {
  const sortedTemplates = createMemo(() => {
    const copy = props.templates.map((tpl, idx) => ({tpl, idx, group: templateCategoryGroup(tpl.category)}));
    copy.sort((a, b) => {
      const diff = GROUP_ORDER[a.group] - GROUP_ORDER[b.group];
      return diff !== 0 ? diff : a.idx - b.idx;
    });
    return copy;
  });

  const options = createMemo<OpenDialogSelectOption<HookTemplate>[]>(() =>
    sortedTemplates().map(({tpl, group}) => {
      const preview = formatDefinitionSummary(tpl.definition);
      const trigger = tpl.matcher ? `${tpl.event} (${safeText(tpl.matcher)})` : tpl.event;
      return {
        id: tpl.id,
        value: tpl,
        title: safeText(tpl.name),
        description: `${trigger} · ${safeText(tpl.description)}`,
        category: group,
        footer: tpl.installed ? 'Installed ✓' : 'Install',
        footerTone: tpl.installed ? 'success' : 'accent',
        searchText: [tpl.category, tpl.definition.type, preview.body, ...tpl.tags].filter(Boolean).join(' '),
      };
    }),
  );

  const keybinds = createMemo<readonly OpenDialogSelectKeybind<HookTemplate>[]>(() => [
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
        const tpl = active.value;
        props.onQuickTest({event: tpl.event, matcher: tpl.matcher, definition: tpl.definition});
      },
    },
    {
      id: 'refresh',
      chord: 'ctrl+r',
      title: 'refresh',
      disabled: props.busy,
      onTrigger: () => props.onReload(),
    },
  ]);

  return (
    <OpenDialogSelect<HookTemplate, TTab>
      title="Templates"
      placeholder="Search 14 hook templates (safety, prettier, tests, slack, git)…"
      options={options()}
      loading={props.loading && props.templates.length === 0}
      loadingText="Loading hook templates…"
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
      emptyText="No hook templates available. Press Ctrl+R to reload or Ctrl+A to build a custom hook."
      noMatchText="No matching templates. Press Esc to clear search."
      notice={props.notice}
      detailLines={active => buildTemplateDetailLines(active?.value)}
      selectLabel={active => (active ? 'install' : undefined)}
      onSelect={opt => {
        if (!props.busy) props.onPickTemplate(opt.value);
      }}
      keybinds={keybinds()}
      width={props.width}
      embedded={props.embedded}
      isActive={props.isActive}
      onClose={props.onClose}
    />
  );
}

type TemplateInstallChoice = 'user' | 'local' | 'customize' | 'dry-run';

export interface TemplateInstallPickerProps {
  template: HookTemplate;
  width: number;
  embedded?: boolean;
  busy: boolean;
  isActive: boolean;
  notice?: OpenDialogStatusNotice;
  onInstall: (template: HookTemplate, scope: HookSettingsScope) => void;
  onCustomize: (template: HookTemplate) => void;
  onDryRun: (draft: {event: HookEventName; matcher?: string; definition: HookHandlerDefinition}) => void;
  onBack: () => void;
}

/** Concise scope picker opened on Enter in Templates: 1-step User/Local install or Customize before saving. */
export function TemplateInstallPicker(props: TemplateInstallPickerProps) {
  const options = createMemo<OpenDialogSelectOption<TemplateInstallChoice>[]>(() => [
    {
      id: 'install-user',
      value: 'user',
      title: 'User (~/.cosmew/settings.json)',
      category: 'Install Scope',
      description: 'Personal settings — active immediately',
      footer: 'Active now',
      footerTone: 'success',
      disabled: props.busy,
    },
    {
      id: 'install-local',
      value: 'local',
      title: 'Local (.cosmew/settings.local.json)',
      category: 'Install Scope',
      description: 'Repository local — requires SHA-256 trust in /permissions',
      footer: 'SHA-256 trust',
      footerTone: 'warning',
      disabled: props.busy,
    },
    {
      id: 'customize',
      value: 'customize',
      title: 'Customize before saving',
      category: 'Options',
      description: 'Open Quick Hook Builder prefilled with this template',
      footer: 'Builder →',
      footerTone: 'accent',
      disabled: props.busy,
    },
    {
      id: 'dry-run',
      value: 'dry-run',
      title: 'Dry-run Test',
      category: 'Options',
      description: 'Preview matcher & validation safely without executing',
      footer: 'Safe',
      footerTone: 'path',
      disabled: props.busy,
    },
  ]);

  const handleSelect = (opt: OpenDialogSelectOption<TemplateInstallChoice>) => {
    if (props.busy) return;
    const tpl = props.template;
    if (opt.value === 'user' || opt.value === 'local') {
      props.onInstall(tpl, opt.value);
    } else if (opt.value === 'customize') {
      props.onCustomize(tpl);
    } else {
      props.onDryRun({event: tpl.event, matcher: tpl.matcher, definition: tpl.definition});
    }
  };

  return (
    <OpenDialogSelect<TemplateInstallChoice>
      title={`Install · ${safeText(props.template.name)}`}
      subtitle={`${props.template.event}${props.template.matcher ? ` · ${safeText(props.template.matcher)}` : ''}`}
      filterable={false}
      options={options()}
      notice={props.notice}
      detailLines={() => buildTemplateDetailLines(props.template)}
      selectLabel="confirm"
      closeLabel="esc back"
      onSelect={handleSelect}
      width={props.width}
      embedded={props.embedded}
      isActive={props.isActive}
      onClose={props.onBack}
    />
  );
}
