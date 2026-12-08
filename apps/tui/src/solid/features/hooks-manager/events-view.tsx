/** @jsxImportSource @opentui/solid */
import {createMemo} from 'solid-js';
import {
  HOOK_EVENTS,
  HOOK_EVENT_DESCRIPTIONS,
  HOOK_EVENTS_WITH_MATCHERS,
  HOOK_UNBLOCKABLE_EVENTS,
  type HookEventName,
  type HooksManagerSnapshot,
  type ManagedHookView,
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
import type {UiThemeToken} from '../../ui/ui-theme';

const MATCHER_EVENT_SET: ReadonlySet<HookEventName> = new Set(HOOK_EVENTS_WITH_MATCHERS);

export interface EventsCatalogViewProps<TTab extends string = string> {
  snapshot: HooksManagerSnapshot;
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
  onAddHookForEvent: (event: HookEventName) => void;
  onOpenAdd: () => void;
  onRefresh: () => void;
  onClose: () => void;
}

/** 1-column full-viewport catalog of all 20 lifecycle hook events with attached counts and instant Add on Enter. */
export function EventsCatalogView<TTab extends string = string>(props: EventsCatalogViewProps<TTab>) {
  const hooksByEvent = createMemo(() => {
    const map = new Map<HookEventName, ManagedHookView[]>();
    for (const hook of props.snapshot.hooks) {
      const existing = map.get(hook.event);
      if (existing) existing.push(hook);
      else map.set(hook.event, [hook]);
    }
    return map;
  });

  const statsFor = (ev: HookEventName) => {
    const attached = hooksByEvent().get(ev) ?? [];
    const active = attached.filter(h => h.status === 'active' || h.status === 'plugin-active').length;
    const total = Math.max(props.snapshot.installedCounts[ev] ?? 0, attached.length);
    return {attached, active, total};
  };

  const options = createMemo<OpenDialogSelectOption<HookEventName>[]>(() =>
    HOOK_EVENTS.map(ev => {
      const {active, total} = statsFor(ev);
      let footer: string;
      let footerTone: UiThemeToken;
      if (active > 0 && total > active) {
        footer = `${active}/${total} hooks`;
        footerTone = 'success';
      } else if (active > 0) {
        footer = `${active} ${active === 1 ? 'hook' : 'hooks'}`;
        footerTone = 'success';
      } else if (total > 0) {
        footer = `${total} pending ⚠`;
        footerTone = 'warning';
      } else {
        footer = '0 hooks';
        footerTone = 'dim';
      }
      return {
        id: ev,
        value: ev,
        title: ev,
        description: HOOK_EVENT_DESCRIPTIONS[ev],
        footer,
        footerTone,
        searchText: [
          ev,
          HOOK_EVENT_DESCRIPTIONS[ev],
          MATCHER_EVENT_SET.has(ev) ? 'matcher' : 'no-matcher',
          HOOK_UNBLOCKABLE_EVENTS.has(ev) ? 'observe-only' : 'blockable',
        ].join(' '),
      };
    }),
  );

  const detailLinesFor = (active: OpenDialogSelectOption<HookEventName> | undefined): readonly string[] => {
    const ev = active?.value;
    if (!ev) return ['Select any of the 20 lifecycle events and press Enter to add a hook for it.'];
    const {attached, active: activeCount, total} = statsFor(ev);
    const lines: string[] = [
      `${ev} — ${HOOK_EVENT_DESCRIPTIONS[ev]}`,
      [
        `Matcher: ${MATCHER_EVENT_SET.has(ev) ? 'Supported' : 'None'}`,
        HOOK_UNBLOCKABLE_EVENTS.has(ev) ? 'Observe-only' : 'Can block action',
        `Active: ${activeCount}`,
        `Total: ${total}`,
      ].join(' · '),
    ];
    if (attached.length > 0) {
      const first = attached[0]!;
      const scopeLabel = first.scope === 'plugin' && first.pluginId ? `plugin:${first.pluginId}` : first.scope;
      const more = attached.length > 1 ? ` (+${attached.length - 1} more)` : '';
      lines.push(`Attached: [${scopeLabel}] ${safeText(first.command)}${more}`);
    } else {
      lines.push(`Press Enter to create a new ${ev} hook.`);
    }
    return lines.slice(0, 3);
  };

  const keybinds = createMemo<readonly OpenDialogSelectKeybind<HookEventName>[]>(() => [
    {
      id: 'add',
      chord: 'ctrl+a',
      title: 'add',
      disabled: props.busy,
      onTrigger: () => props.onOpenAdd(),
    },
    {
      id: 'refresh',
      chord: 'ctrl+r',
      title: 'refresh',
      disabled: props.busy,
      onTrigger: () => props.onRefresh(),
    },
  ]);

  return (
    <OpenDialogSelect<HookEventName, TTab>
      title="Events"
      placeholder="Search 20 lifecycle hook events…"
      options={options()}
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
      noMatchText="No matching lifecycle events. Press Esc to clear search."
      notice={props.notice}
      detailLines={detailLinesFor}
      selectLabel={active => (active ? 'add hook' : undefined)}
      onSelect={opt => {
        if (!props.busy) props.onAddHookForEvent(opt.value);
      }}
      keybinds={keybinds()}
      width={props.width}
      embedded={props.embedded}
      isActive={props.isActive}
      onClose={props.onClose}
    />
  );
}
