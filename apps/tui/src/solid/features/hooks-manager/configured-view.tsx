/** @jsxImportSource @opentui/solid */
import {createMemo} from 'solid-js';
import type {HookHandlerType, HooksManagerSnapshot, ManagedHookView} from '@cosmew/contracts';
import {
  OpenDialogSelect,
  OpenDialogTabs,
  safeText,
  type OpenDialogSelectKeybind,
  type OpenDialogSelectOption,
  type OpenDialogStatusNotice,
  type OpenDialogTabItem,
} from '../../ui';
import type {UiThemeToken} from '../../ui/ui-theme';

const SCOPE_ORDER: Readonly<Record<ManagedHookView['scope'], number>> = {
  user: 0,
  local: 1,
  project: 2,
  plugin: 3,
};

const SCOPE_CATEGORY: Readonly<Record<ManagedHookView['scope'], string>> = {
  user: 'User',
  local: 'Local',
  project: 'Project',
  plugin: 'Plugin',
};

/**
 * Security invariant (Zero Auto-Trust):
 * Untrusted repository hooks and all plugin hooks are strictly read-only in the UI.
 */
export function isHookReadOnly(hook: ManagedHookView): boolean {
  return (
    !hook.editable ||
    hook.scope === 'plugin' ||
    hook.status === 'untrusted' ||
    hook.status === 'plugin-untrusted' ||
    hook.status === 'plugin-active' ||
    hook.status === 'plugin-disabled'
  );
}

export function isHookUntrusted(hook: ManagedHookView): boolean {
  return hook.status === 'untrusted' || hook.status === 'plugin-untrusted';
}

export function shortHookPath(path: string | undefined): string {
  if (!path) return '';
  if (path.length <= 44) return path;
  const parts = path.split('/');
  return '…/' + parts.slice(-3).join('/');
}

export function formatHookTargetLabel(handlerType: HookHandlerType): string {
  switch (handlerType) {
    case 'http':
      return 'URL';
    case 'prompt':
      return 'Prompt';
    case 'agent':
      return 'Agent prompt';
    case 'mcp_tool':
      return 'MCP tool';
    case 'command':
      return 'Command';
  }
}

export function formatHookScope(hook: ManagedHookView): string {
  if (hook.scope === 'plugin') {
    const base = hook.pluginId ? `plugin:${safeText(hook.pluginId)}` : 'plugin';
    return hook.filePath ? `${base} (${shortHookPath(hook.filePath)})` : base;
  }
  if (hook.filePath) {
    return `${hook.scope} (${shortHookPath(hook.filePath)})`;
  }
  if (hook.scope === 'user') return 'user (~/.cosmew/settings.json)';
  if (hook.scope === 'project') return 'project (.cosmew/settings.json)';
  return 'local (.cosmew/settings.local.json)';
}

export function formatHookFlags(hook: ManagedHookView): string {
  const flags = new Set<string>(hook.flags);
  if (hook.async) flags.add('async');
  if (hook.onFailure === 'block') flags.add('onFailure: block');
  if (!hook.enabled) flags.add('disabled');
  return [...flags].join(' · ');
}

export function formatHookBadge(hook: ManagedHookView): {label: string; tone: UiThemeToken} {
  switch (hook.status) {
    case 'untrusted':
      return {label: 'Untrusted repo ⚠', tone: 'warning'};
    case 'plugin-untrusted':
      return {label: 'Plugin · Untrusted ⚠', tone: 'warning'};
    case 'plugin-active':
      return {label: 'Plugin', tone: 'accent'};
    case 'plugin-disabled':
      return {label: 'Plugin · Disabled ○', tone: 'dim'};
    case 'disabled':
      return {label: 'Disabled ○', tone: 'dim'};
    case 'active':
      return {label: 'Enabled ✓', tone: 'success'};
  }
}

export function buildHookDetailLines(
  hook: ManagedHookView | undefined,
  snapshot: HooksManagerSnapshot,
): readonly string[] {
  if (!hook) {
    const lines: string[] = [];
    if (!snapshot.enabled) {
      lines.push(snapshot.disabledReason ?? 'Hooks are paused in plan mode (read-only).');
    }
    if (snapshot.untrustedRepoCount > 0) {
      lines.push(
        `${snapshot.untrustedRepoCount} untrusted repository hook${snapshot.untrustedRepoCount === 1 ? '' : 's'} — review in /permissions.`,
      );
    }
    if (snapshot.untrustedPluginCount > 0) {
      lines.push(
        `${snapshot.untrustedPluginCount} untrusted plugin hook${snapshot.untrustedPluginCount === 1 ? '' : 's'} — review in /plugin.`,
      );
    }
    if (lines.length === 0) {
      lines.push('Press Ctrl+A to add a hook or paste JSON, or switch to Templates for 14 ready-to-use hooks.');
    }
    return lines.slice(0, 3);
  }

  const lines: string[] = [];
  const targetLabel = formatHookTargetLabel(hook.handlerType);
  lines.push(`${targetLabel}: ${safeText(hook.command)}`);

  const flags = formatHookFlags(hook);
  const readOnlyTag =
    hook.status === 'untrusted'
      ? 'Untrusted repo hook (read-only)'
      : hook.status === 'plugin-untrusted'
        ? 'Untrusted plugin hook (read-only)'
        : hook.scope === 'plugin'
          ? 'Plugin hook (read-only)'
          : '';
  const metaParts = [
    `Matcher: ${hook.matcher ? safeText(hook.matcher) : 'all'}`,
    `Scope: ${formatHookScope(hook)}`,
    `${Math.max(1, Math.round(hook.timeoutMs / 1000))}s`,
    ...(readOnlyTag ? [readOnlyTag] : []),
    ...(flags ? [flags] : []),
    ...(hook.statusMessage ? [`"${safeText(hook.statusMessage)}"`] : []),
  ];
  lines.push(metaParts.join(' · '));

  if (hook.diagnostic) {
    lines.push(`⚠ ${safeText(hook.diagnostic)}`);
  } else if (hook.status === 'untrusted') {
    lines.push('⚠ Untrusted repo hook (read-only) — approve SHA-256 hash in /permissions to activate.');
  } else if (hook.status === 'plugin-untrusted') {
    lines.push('⚠ Untrusted plugin hook (read-only) — approve SHA-256 trust in /plugin.');
  } else if (hook.scope === 'plugin') {
    lines.push('Plugin hook (read-only) — manage enablement and trust in /plugin.');
  } else if (!snapshot.enabled) {
    lines.push(`⚠ ${safeText(snapshot.disabledReason ?? 'Hooks are paused in plan mode (read-only).')}`);
  } else if (snapshot.diagnostics.length > 0) {
    lines.push(`⚠ ${safeText(snapshot.diagnostics[0]!)}`);
  }

  return lines.slice(0, 3);
}

export interface ConfiguredHooksViewProps<TTab extends string = string> {
  snapshot: HooksManagerSnapshot;
  tabs: readonly OpenDialogTabItem<TTab>[];
  selectedTab: TTab;
  onSelectTab: (tab: TTab) => void;
  width: number;
  embedded?: boolean;
  busy: boolean;
  isActive: boolean;
  currentHookId?: string;
  onHighlightHook?: (hookId: string | undefined) => void;
  query?: string;
  onQueryChange?: (query: string) => void;
  notice?: OpenDialogStatusNotice;
  onRawPaste?: (text: string) => boolean;
  onToggleEnable: (hook: ManagedHookView) => void;
  onOpenActions: (hook: ManagedHookView) => void;
  onQuickTest: (hook: ManagedHookView) => void;
  onOpenAdd: () => void;
  onRefresh: () => void;
  onClose: () => void;
}

/** 1-column full-viewport Configured Hooks studio built on OpenDialogSelect. */
export function ConfiguredHooksView<TTab extends string = string>(props: ConfiguredHooksViewProps<TTab>) {
  const sortedHooks = createMemo(() => {
    const copy = props.snapshot.hooks.map((hook, idx) => ({hook, idx}));
    copy.sort((a, b) => {
      const scopeDiff = SCOPE_ORDER[a.hook.scope] - SCOPE_ORDER[b.hook.scope];
      return scopeDiff !== 0 ? scopeDiff : a.idx - b.idx;
    });
    return copy.map(entry => entry.hook);
  });

  const options = createMemo<OpenDialogSelectOption<ManagedHookView>[]>(() =>
    sortedHooks().map(hook => {
      const badge = formatHookBadge(hook);
      const title = hook.matcher ? `${hook.event} · ${safeText(hook.matcher)}` : hook.event;
      const cleanCmd = safeText(hook.command).replace(/\s+/g, ' ').trim();
      const description = hook.handlerType === 'command' ? cleanCmd : `[${hook.handlerType}] ${cleanCmd}`;
      return {
        id: hook.id,
        value: hook,
        title,
        description,
        category: SCOPE_CATEGORY[hook.scope],
        footer: badge.label,
        footerTone: badge.tone,
        searchText: [
          hook.pluginId ?? '',
          hook.handlerType,
          hook.status,
          hook.statusMessage ?? '',
          hook.filePath ?? '',
          ...hook.flags,
        ]
          .filter(Boolean)
          .join(' '),
      };
    }),
  );

  const effectiveNotice = createMemo<OpenDialogStatusNotice | undefined>(() => {
    if (props.notice) return props.notice;
    if (!props.snapshot.enabled) {
      return {
        text: props.snapshot.disabledReason ?? 'Hooks are paused in plan mode (read-only).',
        tone: 'warning',
      };
    }
    return undefined;
  });

  const keybinds = createMemo<readonly OpenDialogSelectKeybind<ManagedHookView>[]>(() => [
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
        if (active) props.onQuickTest(active.value);
      },
    },
    {
      id: 'refresh',
      chord: 'ctrl+r',
      title: 'refresh',
      disabled: props.busy,
      onTrigger: () => props.onRefresh(),
    },
  ]);

  const currentHook = createMemo(() =>
    props.currentHookId ? sortedHooks().find(h => h.id === props.currentHookId) : undefined,
  );

  return (
    <OpenDialogSelect<ManagedHookView, TTab>
      title="Hooks"
      placeholder="Search hooks by event, matcher, command, or scope…"
      options={options()}
      current={currentHook()}
      onHighlight={opt => props.onHighlightHook?.(opt?.value.id)}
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
      emptyText="No hooks configured yet. Press Ctrl+A to add one, or switch to Templates to install in 1 click."
      noMatchText="No matching hooks. Press Esc to clear search."
      notice={effectiveNotice()}
      detailLines={active => buildHookDetailLines(active?.value, props.snapshot)}
      spaceMode="whenEmpty"
      spaceLabel={active => {
        const hook = active?.value;
        if (!hook || isHookReadOnly(hook)) return undefined;
        return hook.enabled ? 'disable' : 'enable';
      }}
      onSpace={opt => {
        if (props.busy || isHookReadOnly(opt.value)) return;
        props.onToggleEnable(opt.value);
      }}
      selectLabel={active => (active ? 'actions' : undefined)}
      onSelect={opt => {
        if (!props.busy) props.onOpenActions(opt.value);
      }}
      keybinds={keybinds()}
      width={props.width}
      embedded={props.embedded}
      isActive={props.isActive}
      onClose={props.onClose}
    />
  );
}

export type HookActionId =
  'dry-run' | 'live-test' | 'validate' | 'edit' | 'toggle' | 'remove' | 'open-permissions' | 'open-plugins';

export interface HookActionsViewProps {
  hook: ManagedHookView;
  snapshot: HooksManagerSnapshot;
  width: number;
  embedded?: boolean;
  busy: boolean;
  isActive: boolean;
  notice?: OpenDialogStatusNotice;
  onDryRun: (hook: ManagedHookView) => void;
  onLiveTest: (hook: ManagedHookView) => void;
  onValidate: (hook: ManagedHookView) => void;
  onEdit: (hook: ManagedHookView) => void;
  onToggleEnable: (hook: ManagedHookView) => void;
  onRequestRemove: (hook: ManagedHookView) => void;
  onOpenPermissions?: () => void;
  onOpenPlugins?: () => void;
  onBack: () => void;
}

/** Concise full-viewport action menu opened when pressing Enter on a configured hook. */
export function HookActionsView(props: HookActionsViewProps) {
  const readOnly = () => isHookReadOnly(props.hook);
  const untrusted = () => isHookUntrusted(props.hook);
  const planPaused = () => !props.snapshot.enabled;
  const liveDisabled = () => props.busy || planPaused() || untrusted();

  const options = createMemo<OpenDialogSelectOption<HookActionId>[]>(() => {
    const hook = props.hook;
    const items: OpenDialogSelectOption<HookActionId>[] = [
      {
        id: 'dry-run',
        value: 'dry-run',
        title: 'Dry-run Test',
        category: 'Test & Verify',
        description: 'Validate definition & matcher safely without running commands',
        footer: 'Safe',
        footerTone: 'success',
        disabled: props.busy,
      },
      {
        id: 'live-test',
        value: 'live-test',
        title: 'Live Test (Sandboxed)',
        category: 'Test & Verify',
        description: planPaused()
          ? 'Disabled while hooks are paused in plan mode'
          : untrusted()
            ? 'Approve SHA-256 trust before executing live test'
            : 'Run in OS sandbox and inspect exit code, decision & redacted output',
        footer: planPaused() ? 'Plan mode' : untrusted() ? 'Untrusted ⚠' : 'Sandboxed',
        footerTone: 'warning',
        disabled: liveDisabled(),
      },
      {
        id: 'validate',
        value: 'validate',
        title: 'Validate Hook',
        category: 'Test & Verify',
        description: 'Run host schema & policy checks on this hook',
        footer: 'Check',
        footerTone: 'path',
        disabled: props.busy,
      },
    ];

    if (!readOnly()) {
      items.push(
        {
          id: 'edit',
          value: 'edit',
          title: 'Edit Hook',
          category: 'Manage',
          description: 'Modify event, matcher, handler, timeout, or scope',
          footer: 'Builder →',
          footerTone: 'accent',
          disabled: props.busy,
        },
        {
          id: 'toggle',
          value: 'toggle',
          title: hook.enabled ? 'Disable Hook' : 'Enable Hook',
          category: 'Manage',
          description: hook.enabled
            ? 'Keep hook in settings without executing it'
            : 'Re-enable this hook for matching events',
          footer: hook.enabled ? 'Disable' : 'Enable',
          footerTone: hook.enabled ? 'warning' : 'success',
          disabled: props.busy,
        },
        {
          id: 'remove',
          value: 'remove',
          title: 'Remove Hook',
          category: 'Manage',
          description: `Delete from ${hook.scope} settings (asks confirmation)`,
          footer: 'Delete',
          footerTone: 'error',
          disabled: props.busy,
        },
      );
    }

    if (hook.status === 'untrusted') {
      items.push({
        id: 'open-permissions',
        value: 'open-permissions',
        title: 'Open /permissions',
        category: 'Trust & Security',
        description: 'Review and approve repository settings SHA-256 trust',
        footer: 'Untrusted ⚠',
        footerTone: 'warning',
        disabled: props.busy,
      });
    }

    if (hook.scope === 'plugin') {
      items.push({
        id: 'open-plugins',
        value: 'open-plugins',
        title: 'Open /plugin',
        category: 'Trust & Security',
        description: 'Manage plugin enablement and SHA-256 trust in /plugin',
        footer: 'Plugin',
        footerTone: 'accent',
        disabled: props.busy,
      });
    }

    return items;
  });

  const handleSelect = (opt: OpenDialogSelectOption<HookActionId>) => {
    if (props.busy) return;
    switch (opt.value) {
      case 'dry-run':
        props.onDryRun(props.hook);
        return;
      case 'live-test':
        if (!liveDisabled()) props.onLiveTest(props.hook);
        return;
      case 'validate':
        props.onValidate(props.hook);
        return;
      case 'edit':
        if (!readOnly()) props.onEdit(props.hook);
        return;
      case 'toggle':
        if (!readOnly()) props.onToggleEnable(props.hook);
        return;
      case 'remove':
        if (!readOnly()) props.onRequestRemove(props.hook);
        return;
      case 'open-permissions':
        props.onOpenPermissions?.();
        return;
      case 'open-plugins':
        props.onOpenPlugins?.();
        return;
    }
  };

  const title = () => (props.hook.matcher ? `${props.hook.event} · ${safeText(props.hook.matcher)}` : props.hook.event);

  return (
    <OpenDialogSelect<HookActionId>
      title={`Hook Actions · ${title()}`}
      subtitle={formatHookScope(props.hook)}
      filterable={false}
      options={options()}
      notice={props.notice}
      detailLines={() => buildHookDetailLines(props.hook, props.snapshot)}
      selectLabel="run"
      closeLabel="esc back"
      onSelect={handleSelect}
      width={props.width}
      embedded={props.embedded}
      isActive={props.isActive}
      onClose={props.onBack}
    />
  );
}
