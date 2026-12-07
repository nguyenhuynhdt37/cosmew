/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createSignal, For, Show} from 'solid-js';
import {
  HOOK_EVENTS,
  HOOK_EVENT_DESCRIPTIONS,
  HOOK_EVENTS_WITH_MATCHERS,
  HOOK_UNBLOCKABLE_EVENTS,
  type HookEventName,
  type HookHandlerType,
  type HookSummaryView,
  type HooksSnapshot,
} from '@cosmew/contracts';
import {useClient} from '../../contexts/client';
import {createKeybindings, useKeymap} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTheme} from '../../contexts/theme';
import {
  Box,
  BreadcrumbBar,
  ClickableFooterBar,
  InspectorActions,
  MasterDetailPane,
  Panel,
  SearchBox,
  StudioMetaGrid,
  StudioOverview,
  StudioProblemCard,
  StudioSection,
  StudioTabs,
  Text,
  TextLine,
  canSplitMasterDetail,
  createDialogStack,
  safeText,
  useDialogFullScreen,
  useDialogRows,
  useFilterableList,
  useMasterDetailFocus,
  useUiTheme,
  wrapText,
  type FooterActionItem,
  type InspectorActionItem,
  type StudioOverviewSegment,
  type StudioOverviewTone,
  type StudioTabItem,
} from '../../ui';
import {OptionList} from '../../ui/option-list';
import {useDialogRefresh, useDialogSize, type DialogProps} from '../../ui/picker-dialog';

const HOOK_MATCHER_EVENT_SET: ReadonlySet<HookEventName> = new Set(HOOK_EVENTS_WITH_MATCHERS);

type HooksStudioTab = 'handlers' | 'events';

function hookConfigExampleLines(ev: HookEventName): readonly string[] {
  if (HOOK_MATCHER_EVENT_SET.has(ev)) {
    return [
      `{ "hooks": { "${ev}": [{`,
      '  "matcher": "Bash",',
      '  "hooks": [{ "type": "command",',
      '    "command": "echo check" }]',
      '}] } }',
    ];
  }
  return [`{ "hooks": { "${ev}": [{`, '  "hooks": [{ "type": "command",', '    "command": "echo hook" }]', '}] } }'];
}

function formatHookSource(hook: HookSummaryView): string {
  if (hook.scope === 'plugin') {
    return hook.pluginId ? `plugin:${safeText(hook.pluginId)}` : 'plugin';
  }
  if (hook.scope === 'user') return 'user (~/.cosmew/settings.json)';
  if (hook.scope === 'project') return 'project (.cosmew/settings.json)';
  return 'local (.cosmew/settings.local.json)';
}

function formatHookType(hook: HookSummaryView): string {
  const base = hook.handlerType ?? 'command';
  const tags = [hook.async ? 'async' : '', hook.onFailure === 'block' ? 'fail-closed' : ''].filter(Boolean);
  return tags.length > 0 ? `${base} (${tags.join(', ')})` : base;
}

function formatHandlerTargetLabel(handlerType?: HookHandlerType): string {
  if (handlerType === 'http') return 'URL';
  if (handlerType === 'prompt') return 'Prompt';
  if (handlerType === 'agent') return 'Agent prompt';
  if (handlerType === 'mcp_tool') return 'MCP tool';
  return 'Command';
}

function formatHookStatus(snapshot: HooksSnapshot): {value: string; tone: StudioOverviewTone} {
  if (snapshot.enabled === false) {
    const planPaused = Boolean(snapshot.disabledReason?.toLowerCase().includes('plan'));
    return {
      value: planPaused ? 'Paused in plan mode' : snapshot.disabledReason ? 'Paused' : 'Disabled',
      tone: 'warning',
    };
  }
  return {value: 'Active', tone: 'success'};
}

function formatEventStatus(
  installed: number,
  active: number,
  snapshot: HooksSnapshot,
): {value: string; tone: StudioOverviewTone} {
  if (snapshot.enabled === false) {
    const planPaused = Boolean(snapshot.disabledReason?.toLowerCase().includes('plan'));
    return {
      value: planPaused ? 'Paused in plan mode' : 'Paused',
      tone: 'warning',
    };
  }
  if (active > 0) return {value: 'Active', tone: 'success'};
  if (installed > 0) return {value: 'Untrusted', tone: 'warning'};
  return {value: 'Not configured', tone: 'foregroundMuted'};
}

export interface HooksDialogProps extends DialogProps {
  embedded?: boolean;
  onClose?: () => void;
  onSubflowChange?: (locked: boolean) => void;
  onOpenPermissions?: () => void;
  onOpenPlugins?: () => void;
}

export function HooksDialog(props: HooksDialogProps) {
  const client = useClient();
  const overlay = useOverlay();
  const {revision} = useDialogRefresh();
  const terminal = useTerminalSize();
  const theme = useTheme();
  const ui = useUiTheme();
  const size = useDialogSize(props);
  const availableRows = useDialogRows();
  const fullScreen = useDialogFullScreen();

  const closeDialog = () => {
    if (props.onClose) props.onClose();
    else overlay.close();
  };

  const snapshot = createMemo(() => {
    revision();
    return client.hooks();
  });
  const hooks = () => snapshot().hooks;
  const muted = () => theme.color('foregroundMuted');
  const warn = () => theme.color('warning');
  const [viewMode, setViewMode] = createSignal<'auto' | 'handlers' | 'events'>('auto');
  const [inspectorCursor, setInspectorCursor] = createSignal(0);
  const stack = createDialogStack<'main' | {kind: 'inspect'; event: HookEventName}>('main');
  const inspectedEvent = () => {
    const current = stack.current();
    return current === 'main' ? null : current.event;
  };

  const effectiveView = (): HooksStudioTab => {
    if (!snapshot().supported) return 'handlers';
    const mode = viewMode();
    if (mode === 'auto') return hooks().length > 0 ? 'handlers' : 'events';
    return mode;
  };

  const activeCounts = createMemo(() => {
    const counts: Partial<Record<HookEventName, number>> = {};
    for (const hook of hooks()) {
      counts[hook.event] = (counts[hook.event] ?? 0) + 1;
    }
    return counts;
  });

  const configuredEventsCount = createMemo(() => Object.values(activeCounts()).filter(n => (n ?? 0) > 0).length);
  const installedCounts = () => snapshot().installedCounts ?? activeCounts();
  const pluginUntrusted = () => snapshot().untrustedPluginCount ?? 0;
  const repoUntrusted = () =>
    snapshot().untrustedRepoCount ?? Math.max(0, (snapshot().untrustedPendingCount ?? 0) - pluginUntrusted());
  const hookIssues = () => snapshot().diagnostics ?? [];

  const mainSplit = () =>
    !inspectedEvent() && canSplitMasterDetail(Math.max(20, size.width - 4), availableRows() ?? 24, 102, 18);

  const studioTabs = createMemo<readonly StudioTabItem<HooksStudioTab>[]>(() => [
    {
      id: 'handlers',
      label: 'Active Hooks',
      compactLabel: 'Hooks',
      count: hooks().length,
      attention: pluginUntrusted() + repoUntrusted() > 0,
    },
    {
      id: 'events',
      label: 'Lifecycle Events',
      compactLabel: 'Events',
      count: HOOK_EVENTS.length,
    },
  ]);

  const overviewSegments = createMemo<readonly StudioOverviewSegment[]>(() => {
    const segments: StudioOverviewSegment[] = [
      {
        label: snapshot().enabled === false ? 'paused' : 'active',
        tone: snapshot().enabled === false ? 'warning' : 'success',
      },
    ];
    const untrustedTotal = pluginUntrusted() + repoUntrusted();
    if (untrustedTotal > 0) {
      segments.push({label: `${untrustedTotal} untrusted`, tone: 'warning'});
    }
    const issues = hookIssues().length;
    if (issues > 0) {
      segments.push({label: `${issues} ${issues === 1 ? 'issue' : 'issues'}`, tone: 'warning'});
    }
    return segments;
  });

  let handlerListRef: {filtering(): boolean; query(): string} | undefined;
  let eventListRef: {filtering(): boolean; query(): string} | undefined;
  const searchRows = () => {
    const active = effectiveView() === 'events' ? eventListRef : handlerListRef;
    return active && (active.filtering() || active.query()) ? 3 : 0;
  };

  const showTabHint = () =>
    snapshot().supported && !inspectedEvent() && (availableRows() ?? 24) >= 18 && size.width >= 56;
  const tabRows = () => (snapshot().supported ? 1 + (showTabHint() ? 1 : 0) : 0);

  const bannerLines = () =>
    (snapshot().supported && snapshot().disabledReason ? 1 : 0) +
    (snapshot().supported && !mainSplit() && pluginUntrusted() > 0 ? 1 : 0) +
    (snapshot().supported && !mainSplit() && repoUntrusted() > 0 ? 1 : 0) +
    ((availableRows() ?? 24) >= 16 ? Math.min(2, hookIssues().length) : 0) +
    (effectiveView() === 'events' && !mainSplit() && size.width >= 64 ? 1 : 0);

  const listRows = () => {
    const screenBudget = availableRows();
    if (fullScreen() && screenBudget) {
      const overviewRows = size.width < 52 ? 2 : 1;
      const nonSplitDetailRow = !mainSplit() ? 1 : 0;
      const footerRows = (!props.embedded && screenBudget >= 18 ? 1 : 0) + (size.width < 44 ? 2 : 1);
      const chrome = 2 + tabRows() + overviewRows + bannerLines() + searchRows() + nonSplitDetailRow + footerRows;
      const computed = Math.max(1, screenBudget - chrome);
      return props.visibleRows !== undefined ? Math.min(size.visibleRows, computed) : computed;
    }
    return Math.max(
      1,
      Math.min(
        size.visibleRows,
        Math.max(1, (screenBudget ?? 24) - (size.width < 64 ? 8 : 9) - tabRows() - bannerLines() - searchRows()),
      ),
    );
  };

  const handlerList = useFilterableList({
    items: hooks,
    match: (hook, q) =>
      `${hook.scope} ${hook.pluginId ?? ''} ${hook.event} ${hook.matcher ?? ''} ${hook.handlerType ?? 'command'} ${hook.command} ${hook.statusMessage ?? ''}`
        .toLocaleLowerCase()
        .includes(q),
    pageSize: listRows,
  });

  const eventList = useFilterableList<HookEventName>({
    items: HOOK_EVENTS,
    match: (ev, q) => ev.toLocaleLowerCase().includes(q) || HOOK_EVENT_DESCRIPTIONS[ev].toLocaleLowerCase().includes(q),
    pageSize: listRows,
  });

  handlerListRef = handlerList;
  eventListRef = eventList;

  const activeList = () => (effectiveView() === 'events' ? eventList : handlerList);

  const inspectorActions = createMemo(() => {
    const items: {id: 'back' | 'plugins'; label: string}[] = [{id: 'back', label: 'Back to hook events'}];
    if (props.onOpenPlugins) {
      items.push({id: 'plugins', label: 'Open Plugins tab to install/trust hooks'});
    }
    return items;
  });

  const clearFilters = () => {
    handlerList.clearFilter();
    eventList.clearFilter();
  };

  const mainInspectorActions = createMemo<InspectorActionItem[]>(() => {
    const items: InspectorActionItem[] = [];
    if (effectiveView() === 'events') {
      const ev = eventList.selected();
      if (ev) {
        items.push({
          id: 'inspect',
          label: `Open event guide: ${ev}`,
          tone: 'accent',
          hint: 'Enter',
          onTrigger: () => {
            setInspectorCursor(0);
            stack.push({kind: 'inspect', event: ev});
          },
        });
      }
    }
    if (snapshot().supported) {
      items.push({
        id: 'view',
        label: effectiveView() === 'events' ? 'Switch to Active hooks' : 'Browse all 20 lifecycle events',
        hint: 'v',
        onTrigger: () => {
          setViewMode(effectiveView() === 'events' ? 'handlers' : 'events');
          clearFilters();
        },
      });
    }
    if (props.onOpenPlugins && pluginUntrusted() > 0) {
      items.push({
        id: 'plugins',
        label: `Review ${pluginUntrusted()} untrusted plugin hook(s)`,
        tone: 'warning',
        hint: 'b',
        onTrigger: () => props.onOpenPlugins?.(),
      });
    }
    if (props.onOpenPermissions && repoUntrusted() > 0) {
      items.push({
        id: 'permissions',
        label: `Review ${repoUntrusted()} untrusted repository hook(s)`,
        tone: 'warning',
        hint: 'p',
        onTrigger: () => props.onOpenPermissions?.(),
      });
    }
    return items;
  });

  const focus = useMasterDetailFocus({
    enabled: mainSplit,
    actions: mainInspectorActions,
    isInputBusy: () => activeList().filtering(),
  });

  const switchView = (next: HooksStudioTab) => {
    if (!snapshot().supported || inspectedEvent()) return;
    setViewMode(next);
    clearFilters();
    focus.focusMaster();
  };

  const startFilter = () => {
    if (inspectedEvent() || (effectiveView() !== 'events' && hooks().length === 0)) return;
    const list = activeList();
    list.setFiltering(true);
    list.setIndex(0);
  };

  const openSelectedEvent = () => {
    if (effectiveView() !== 'events') return;
    const ev = eventList.selected();
    if (!ev) return;
    setInspectorCursor(0);
    stack.push({kind: 'inspect', event: ev});
  };

  const goBackToEvents = () => {
    stack.pop();
    setInspectorCursor(0);
  };

  const closeMain = () => {
    const list = activeList();
    if (list.filtering() || list.query()) {
      clearFilters();
      return;
    }
    closeDialog();
  };

  const canSwitchTabsByKey = () =>
    !props.embedded &&
    snapshot().supported &&
    !inspectedEvent() &&
    !focus.detailFocused() &&
    !activeList().filtering() &&
    !activeList().query();

  createKeybindings(
    {
      Tabs: {
        'tabs:next': stroke => {
          if (stroke.key === 'right') return false;
          switchView(effectiveView() === 'handlers' ? 'events' : 'handlers');
        },
        'tabs:previous': stroke => {
          if (stroke.key === 'left') return false;
          switchView(effectiveView() === 'handlers' ? 'events' : 'handlers');
        },
      },
    },
    {isActive: canSwitchTabsByKey},
  );

  createEffect(() => {
    props.onSubflowChange?.(
      Boolean(activeList().filtering() || activeList().query() || inspectedEvent() || focus.detailFocused()),
    );
  });

  useKeymap(
    {
      previous: () => {
        if (inspectedEvent()) {
          setInspectorCursor(n => Math.max(0, n - 1));
          return;
        }
        activeList().move(-1);
      },
      next: () => {
        if (inspectedEvent()) {
          setInspectorCursor(n => Math.min(Math.max(0, inspectorActions().length - 1), n + 1));
          return;
        }
        activeList().move(1);
      },
      submit: () => {
        const list = activeList();
        if (list.filtering()) {
          list.setFiltering(false);
          return;
        }
        if (inspectedEvent()) {
          const chosen = inspectorActions()[inspectorCursor()];
          stack.pop();
          setInspectorCursor(0);
          if (chosen?.id === 'plugins') props.onOpenPlugins?.();
          return;
        }
        if (effectiveView() === 'events') {
          const ev = eventList.selected();
          if (ev) {
            setInspectorCursor(0);
            stack.push({kind: 'inspect', event: ev});
          }
        }
      },
      close: () => {
        if (stack.canPop()) {
          stack.pop();
          setInspectorCursor(0);
          return;
        }
        const list = activeList();
        if (list.filtering() || list.query()) {
          handlerList.clearFilter();
          eventList.clearFilter();
          return;
        }
        closeDialog();
      },
    },
    {isActive: () => !focus.detailFocused()},
  );

  createKeybindings(
    {},
    {
      isActive: () => !focus.detailFocused(),
      onKey: (input, key) => {
        if (
          key.eventType === 'release' ||
          key.ctrl ||
          key.meta ||
          key.escape ||
          key.return ||
          key.tab ||
          key.upArrow ||
          key.downArrow ||
          key.leftArrow ||
          key.rightArrow
        )
          return;
        const list = activeList();
        if (list.filtering()) return list.handleFilterKey(input, key);
        const lower = input.toLowerCase();
        if (input === '/' && !inspectedEvent() && (effectiveView() === 'events' || hooks().length > 0)) {
          startFilter();
          return true;
        }
        if (snapshot().supported && !inspectedEvent() && !list.query()) {
          if (input === '1') {
            switchView('handlers');
            return true;
          }
          if (input === '2') {
            switchView('events');
            return true;
          }
        }
        if (lower === 'v' && snapshot().supported && !inspectedEvent()) {
          switchView(effectiveView() === 'events' ? 'handlers' : 'events');
          return true;
        }
        if (lower === 'b' && props.onOpenPlugins && (pluginUntrusted() > 0 || inspectedEvent())) {
          if (stack.canPop()) stack.pop();
          props.onOpenPlugins();
          return true;
        }
        if (lower === 'p' && repoUntrusted() > 0 && props.onOpenPermissions) {
          props.onOpenPermissions();
          return true;
        }
      },
    },
  );

  const mainFooterItems = createMemo<readonly FooterActionItem[]>(() => {
    if (activeList().filtering()) {
      return [
        {id: 'type', label: 'Type to filter'},
        {id: 'finish', keys: 'Enter', label: 'finish', onTrigger: () => activeList().setFiltering(false)},
        {id: 'clear', keys: 'Esc', label: 'clear', onTrigger: clearFilters},
      ];
    }
    if (!snapshot().supported) {
      return [
        {id: 'note', label: 'Hooks never grant permissions'},
        {id: 'close', keys: 'Esc', label: 'to close', onTrigger: closeDialog},
      ];
    }
    if (focus.detailFocused()) {
      return [
        {id: 'nav', keys: '↑/↓', label: 'action'},
        {id: 'run', keys: 'Enter', label: 'run', onTrigger: () => focus.invokeAction(focus.actionCursor())},
        {id: 'back', keys: '←/Esc', label: 'back to hooks', onTrigger: () => focus.focusMaster()},
      ];
    }
    const narrow = size.width < 48;
    const compact = size.width < 64;
    const isEvents = effectiveView() === 'events';
    const items: FooterActionItem[] = [];
    if (isEvents) {
      items.push({
        id: 'inspect',
        keys: 'Enter',
        label: narrow ? 'open' : 'inspect',
        onTrigger: openSelectedEvent,
      });
    }
    items.push({
      id: 'view',
      keys: 'v',
      label: isEvents ? (narrow ? 'hooks' : 'active hooks') : 'events',
      onTrigger: () => switchView(isEvents ? 'handlers' : 'events'),
    });
    if (!compact && (isEvents || hooks().length > 0)) {
      items.push({id: 'filter', keys: '/', label: 'filter', onTrigger: startFilter});
    }
    if (pluginUntrusted() > 0 && props.onOpenPlugins) {
      items.push({id: 'plugins', keys: 'b', label: 'plugins', onTrigger: () => props.onOpenPlugins?.()});
    }
    if (repoUntrusted() > 0 && props.onOpenPermissions) {
      items.push({id: 'permissions', keys: 'p', label: 'permissions', onTrigger: () => props.onOpenPermissions?.()});
    }
    items.push({
      id: 'close',
      keys: 'Esc',
      label: activeList().query() ? 'clear' : 'close',
      onTrigger: closeMain,
    });
    return items;
  });

  const footerItems = createMemo<readonly FooterActionItem[]>(() => {
    if (inspectedEvent()) {
      return [
        {
          id: 'select',
          keys: 'Enter',
          label: 'select',
          onTrigger: () => {
            const chosen = inspectorActions()[inspectorCursor()];
            goBackToEvents();
            if (chosen?.id === 'plugins') props.onOpenPlugins?.();
          },
        },
        {id: 'back', keys: 'Esc', label: 'back', onTrigger: goBackToEvents},
      ];
    }
    return mainFooterItems();
  });

  const eventInspectorBody = (ev: HookEventName) => {
    const eventHooks = () => hooks().filter(h => h.event === ev);
    const inst = () => installedCounts()[ev] ?? 0;
    const act = () => activeCounts()[ev] ?? 0;
    const supportsMatcher = HOOK_MATCHER_EVENT_SET.has(ev);
    const unblockable = HOOK_UNBLOCKABLE_EVENTS.has(ev);
    const exampleLines = hookConfigExampleLines(ev);
    const evStatus = () => formatEventStatus(inst(), act(), snapshot());
    return (
      <Box
        flexDirection="column"
        width="100%"
        minWidth={0}
        flexGrow={fullScreen() ? 1 : undefined}
        minHeight={fullScreen() ? 0 : undefined}
      >
        <BreadcrumbBar backLabel="Hooks" current={ev} onBack={goBackToEvents} compact={size.width < 52} />
        <MasterDetailPane
          width={Math.max(20, size.width - 4)}
          rows={availableRows() ?? terminal().rows}
          minSplitWidth={96}
          minSplitRows={18}
          masterRatio={0.44}
          masterMin={38}
          masterMax={48}
          arrowFocus={false}
          master={(masterWidth, split) => (
            <Box flexDirection="column" width={masterWidth} minWidth={0}>
              <Text bold color={ui.color('rule')} wrap="truncate-end">
                {`Event · ${ev}`}
              </Text>
              <Show
                when={split}
                fallback={
                  <>
                    <TextLine>{HOOK_EVENT_DESCRIPTIONS[ev]}</TextLine>
                    <TextLine color={muted()}>
                      {`Installed: ${inst()} · Active: ${act()} · Matcher: ${supportsMatcher ? 'supported' : 'none'} · ${unblockable ? 'observe-only' : 'can block'}`}
                    </TextLine>
                    <Show
                      when={eventHooks().length > 0}
                      fallback={
                        <TextLine color={muted()}>
                          {inst() > 0
                            ? 'Installed plugin hooks for this event are disabled or awaiting SHA-256 trust in Plugins.'
                            : `No active handlers. Configure in ~/.cosmew/settings.json (hooks.${ev}) or install a plugin.`}
                        </TextLine>
                      }
                    >
                      <For each={eventHooks().slice(0, 5)}>
                        {h => (
                          <TextLine color={muted()}>
                            {`  [${h.scope === 'plugin' && h.pluginId ? `plugin:${safeText(h.pluginId)}` : h.scope}]${h.matcher ? ` (${safeText(h.matcher)})` : ''} ${safeText(h.command)}`}
                          </TextLine>
                        )}
                      </For>
                    </Show>
                  </>
                }
              >
                <Box marginTop={1} flexDirection="column" minWidth={0}>
                  <TextLine color={muted()}>{`Matcher support: ${supportsMatcher ? 'Supported' : 'None'}`}</TextLine>
                  <TextLine
                    color={muted()}
                  >{`Blockable: ${unblockable ? 'Observe-only' : 'Can block action'}`}</TextLine>
                  <TextLine color={act() > 0 ? theme.color('success') : muted()}>
                    {`Installed: ${inst()} · Active: ${act()}`}
                  </TextLine>
                </Box>
              </Show>
              <Box marginTop={split ? 1 : 0} flexDirection="column" minWidth={0}>
                <OptionList
                  width={masterWidth}
                  cursor={inspectorCursor()}
                  onCursorChange={setInspectorCursor}
                  items={inspectorActions().map(item => ({id: item.id, label: item.label, numbered: false}))}
                />
              </Box>
            </Box>
          )}
          detail={detailWidth => {
            const wrapWidth = Math.max(16, detailWidth - 2);
            return (
              <Box flexDirection="column" width={detailWidth} minWidth={0}>
                <Text bold color={ui.color('rule')} wrap="truncate-end">
                  Event guide
                </Text>
                <StudioMetaGrid
                  width={detailWidth}
                  marginTop={1}
                  rows={[
                    {label: 'Event', value: ev},
                    {label: 'Installed', value: String(inst()), tone: inst() > 0 ? 'info' : 'foregroundMuted'},
                    {label: 'Active', value: String(act()), tone: act() > 0 ? 'success' : 'foregroundMuted'},
                    {label: 'Status', value: evStatus().value, tone: evStatus().tone},
                  ]}
                />
                <Box marginTop={1} flexDirection="column" minWidth={0}>
                  <For each={wrapText(HOOK_EVENT_DESCRIPTIONS[ev], wrapWidth)}>
                    {line => <TextLine>{line}</TextLine>}
                  </For>
                </Box>
                <StudioSection title="Registered handlers:" width={detailWidth} marginTop={1}>
                  <Show
                    when={eventHooks().length > 0}
                    fallback={
                      <For
                        each={wrapText(
                          inst() > 0
                            ? 'Installed plugin hooks for this event are disabled or awaiting SHA-256 trust in Plugins.'
                            : `No active handlers. Configure hooks.${ev} in ~/.cosmew/settings.json or install a plugin.`,
                          wrapWidth,
                        )}
                      >
                        {line => <TextLine color={muted()}>{line}</TextLine>}
                      </For>
                    }
                  >
                    <For each={eventHooks()}>
                      {h => {
                        const scopeLabel =
                          h.scope === 'plugin' && h.pluginId ? `plugin:${safeText(h.pluginId)}` : h.scope;
                        const detailLine = `  • [${scopeLabel}]${h.matcher ? ` (${safeText(h.matcher)})` : ''} ${safeText(h.command)} (${Math.round(h.timeoutMs / 1000)}s)`;
                        return <TextLine color={muted()}>{detailLine}</TextLine>;
                      }}
                    </For>
                  </Show>
                </StudioSection>
                <StudioSection title="Example configuration" width={detailWidth} marginTop={1}>
                  <TextLine color={muted()}>Configuration example (~/.cosmew/settings.json):</TextLine>
                  <For each={exampleLines}>
                    {line => <For each={wrapText(line, wrapWidth)}>{wrapped => <TextLine>{wrapped}</TextLine>}</For>}
                  </For>
                </StudioSection>
              </Box>
            );
          }}
        />
      </Box>
    );
  };

  const mainHooksBody = () => {
    const currentList = () => activeList();
    const handlerWin = () => handlerList.windowed();
    const eventWin = () => eventList.windowed();
    const detailFocused = () => focus.detailFocused();

    const masterList = (masterWidth: number, isSplit: boolean) => (
      <Show
        when={effectiveView() === 'events'}
        fallback={
          <>
            <Show when={snapshot().supported && hooks().length === 0}>
              <TextLine color={muted()}>Configure hooks in ~/.cosmew/settings.json or install a plugin.</TextLine>
            </Show>
            <Show when={handlerList.query() && handlerList.filtered().length === 0}>
              <TextLine color={warn()}>No matching hooks. Press Esc to clear filter.</TextLine>
            </Show>
            <Show when={handlerWin().items.length > 0}>
              <Box
                flexDirection="column"
                onMouseScroll={event => {
                  if (handlerList.filtered().length > 0 && event.scroll) {
                    handlerList.move(event.scroll.direction === 'up' ? -1 : 1);
                  }
                }}
              >
                <OptionList
                  width={masterWidth}
                  isActive={!detailFocused()}
                  cursor={handlerList.index() - handlerWin().start}
                  onCursorChange={index => handlerList.setIndex(handlerWin().start + index)}
                  items={handlerWin().items.map((hook, index) => {
                    const scopeLabel =
                      hook.scope === 'plugin' && hook.pluginId ? `plugin:${safeText(hook.pluginId)}` : hook.scope;
                    const typeTag =
                      hook.handlerType === 'mcp_tool'
                        ? 'mcp'
                        : hook.handlerType === 'http'
                          ? 'http'
                          : hook.handlerType === 'prompt'
                            ? 'prompt'
                            : hook.handlerType === 'agent'
                              ? 'agent'
                              : '';
                    const tags = [
                      typeTag,
                      hook.async ? 'async' : '',
                      hook.onFailure === 'block' ? 'fail-closed' : '',
                    ].filter(Boolean);
                    const suffix = tags.length ? ` · ${tags.join(' · ')}` : '';
                    const head = `[${scopeLabel}]`;
                    const bodyLabel = ` ${hook.event}${hook.matcher ? ` (${hook.matcher})` : ''} · ${Math.round(hook.timeoutMs / 1000)}s${suffix}`;
                    const label = `${head}${bodyLabel}`;
                    const scopeTone =
                      snapshot().enabled === false ? 'warning' : hook.onFailure === 'block' ? 'warning' : 'success';
                    return {
                      id: String(handlerWin().start + index),
                      label: safeText(label),
                      content: () => (
                        <Text wrap="wrap">
                          <Text color={theme.color(scopeTone)}>{safeText(head)}</Text>
                          {safeText(bodyLabel)}
                        </Text>
                      ),
                      numbered: false,
                    };
                  })}
                />
              </Box>
            </Show>
            <Show when={!isSplit && handlerList.selected()}>
              {sel => (
                <TextLine color={muted()}>
                  {`Target: ${safeText(sel().command)}${sel().statusMessage ? ` (${safeText(sel().statusMessage!)})` : ''}`}
                </TextLine>
              )}
            </Show>
          </>
        }
      >
        <Show when={!isSplit && size.width >= 64}>
          <TextLine color={muted()}>{'  Event                 Installed  Active  Description'}</TextLine>
        </Show>
        <Show when={eventList.query() && eventList.filtered().length === 0}>
          <TextLine color={warn()}>No matching hook events. Press Esc to clear filter.</TextLine>
        </Show>
        <Show when={eventWin().items.length > 0}>
          <Box
            flexDirection="column"
            onMouseScroll={event => {
              if (eventList.filtered().length > 0 && event.scroll) {
                eventList.move(event.scroll.direction === 'up' ? -1 : 1);
              }
            }}
          >
            <OptionList
              width={masterWidth}
              isActive={!detailFocused()}
              cursor={eventList.index() - eventWin().start}
              onCursorChange={index => eventList.setIndex(eventWin().start + index)}
              items={eventWin().items.map(ev => {
                const inst = installedCounts()[ev] ?? 0;
                const act = activeCounts()[ev] ?? 0;
                const counts =
                  !isSplit && size.width >= 64
                    ? `${String(inst).padStart(9)}  ${String(act).padStart(6)}`
                    : `${inst} inst/${act} act`;
                const tail = !isSplit && size.width >= 64 ? `  ${HOOK_EVENT_DESCRIPTIONS[ev]}` : '';
                const label = `${ev.padEnd(20)}  ${counts}${tail}`;
                const countTone = act > 0 ? 'success' : inst > 0 ? 'warning' : 'foregroundMuted';
                return {
                  id: ev,
                  label: safeText(label),
                  content: () => (
                    <Text wrap="wrap">
                      {`${ev.padEnd(20)}  `}
                      <Text color={theme.color(countTone)}>{counts}</Text>
                      {safeText(tail)}
                    </Text>
                  ),
                  numbered: false,
                };
              })}
            />
          </Box>
        </Show>
        <Show when={!isSplit && size.width < 64 && eventList.selected()}>
          {ev => (
            <TextLine color={muted()} width={masterWidth} wrap="truncate">
              {HOOK_EVENT_DESCRIPTIONS[ev()]}
            </TextLine>
          )}
        </Show>
      </Show>
    );

    const effectiveRows = () => availableRows() ?? terminal().rows;
    const inspectorBudget = () => {
      const rows = effectiveRows();
      const overhead =
        2 + tabRows() + (size.width < 52 ? 2 : 1) + searchRows() + (fullScreen() && rows >= 18 ? 2 : 1) + 2;
      return Math.max(8, rows - overhead);
    };
    const problemCount = () =>
      (snapshot().supported && pluginUntrusted() > 0 ? 1 : 0) + (snapshot().supported && repoUntrusted() > 0 ? 1 : 0);

    const renderInspectorProblems = (detailWidth: number, compactGap = false) => {
      const cardWidth = Math.max(16, detailWidth - 2);
      const gap = compactGap ? 0 : 1;
      return (
        <>
          <Show when={snapshot().supported && pluginUntrusted() > 0}>
            <Box marginTop={gap} flexDirection="column" minWidth={0} flexShrink={0}>
              <StudioProblemCard
                title={`${pluginUntrusted()} untrusted plugin hook${pluginUntrusted() === 1 ? '' : 's'}`}
                explanation="Plugin hooks stay paused until trusted via SHA-256."
                quickFixKey={props.onOpenPlugins ? 'b' : undefined}
                quickFixLabel={props.onOpenPlugins ? 'Review in Plugins' : 'Run /plugin to review'}
                onQuickFix={props.onOpenPlugins}
                tone="warning"
                width={cardWidth}
              />
            </Box>
          </Show>
          <Show when={snapshot().supported && repoUntrusted() > 0}>
            <Box marginTop={gap} flexDirection="column" minWidth={0} flexShrink={0}>
              <StudioProblemCard
                title={`${repoUntrusted()} untrusted repository hook${repoUntrusted() === 1 ? '' : 's'}`}
                explanation="Repository settings hooks stay ignored until trusted."
                quickFixKey={props.onOpenPermissions ? 'p' : undefined}
                quickFixLabel={props.onOpenPermissions ? 'Open Permissions' : 'Run /permissions to review'}
                onQuickFix={props.onOpenPermissions}
                tone="warning"
                width={cardWidth}
              />
            </Box>
          </Show>
        </>
      );
    };

    const detailInspector = (detailWidth: number) => {
      const wrapWidth = Math.max(16, detailWidth - 2);
      const budget = inspectorBudget();
      const problems = problemCount();
      const tight = budget < 24 + problems * 2;
      const showActions = !currentList().filtering() || budget >= 20 + problems * 4;
      if (effectiveView() === 'events') {
        const ev = eventList.selected();
        if (!ev) {
          return (
            <Box flexDirection="column" width={detailWidth} minWidth={0}>
              <TextLine color={muted()}>Select a lifecycle event to see when it fires and attached hooks.</TextLine>
              {renderInspectorProblems(detailWidth, tight)}
              <Show when={showActions}>
                <InspectorActions
                  actions={mainInspectorActions()}
                  focused={detailFocused()}
                  cursor={focus.actionCursor()}
                  onInvoke={idx => focus.invokeAction(idx)}
                />
              </Show>
            </Box>
          );
        }
        const evHooks = hooks().filter(h => h.event === ev);
        const inst = installedCounts()[ev] ?? 0;
        const act = activeCounts()[ev] ?? 0;
        const evStatus = formatEventStatus(inst, act, snapshot());
        const exampleLines = hookConfigExampleLines(ev);
        const showExample = budget >= 16 + problems * 5 + (evHooks.length > 0 ? 3 : 0);
        return (
          <Box flexDirection="column" width={detailWidth} minWidth={0}>
            <Text bold color={ui.color('rule')} wrap="truncate-end">
              {`Event · ${ev}`}
            </Text>
            <TextLine color={muted()}>
              {`Installed: ${inst} · Active: ${act} · ${HOOK_UNBLOCKABLE_EVENTS.has(ev) ? 'Observe-only' : 'Can block'}`}
            </TextLine>
            <StudioMetaGrid
              width={detailWidth}
              rows={[
                {label: 'Event', value: ev},
                {label: 'Installed', value: String(inst), tone: inst > 0 ? 'info' : 'foregroundMuted'},
                {label: 'Active', value: String(act), tone: act > 0 ? 'success' : 'foregroundMuted'},
                {label: 'Status', value: evStatus.value, tone: evStatus.tone},
              ]}
            />
            <Box marginTop={tight ? 0 : 1} flexDirection="column" minWidth={0} flexShrink={0}>
              <For each={wrapText(HOOK_EVENT_DESCRIPTIONS[ev], wrapWidth)}>{line => <TextLine>{line}</TextLine>}</For>
            </Box>
            <Show when={evHooks.length > 0}>
              <Box marginTop={tight ? 0 : 1} flexDirection="column" minWidth={0} flexShrink={0}>
                <TextLine color={muted()}>Active handlers:</TextLine>
                <For each={evHooks.slice(0, fullScreen() ? 4 : 2)}>
                  {h => (
                    <TextLine color={muted()}>
                      {`  • [${h.scope === 'plugin' && h.pluginId ? `plugin:${safeText(h.pluginId)}` : h.scope}] ${safeText(h.command)}`}
                    </TextLine>
                  )}
                </For>
              </Box>
            </Show>
            {renderInspectorProblems(detailWidth, tight)}
            <Show when={showExample}>
              <StudioSection title="Example configuration" width={detailWidth} marginTop={tight ? 0 : 1}>
                <For each={exampleLines}>
                  {line => (
                    <For each={wrapText(line, wrapWidth)}>
                      {wrapped => <TextLine color={muted()}>{wrapped}</TextLine>}
                    </For>
                  )}
                </For>
              </StudioSection>
            </Show>
            <Show when={showActions}>
              <InspectorActions
                actions={mainInspectorActions()}
                focused={detailFocused()}
                cursor={focus.actionCursor()}
                onInvoke={idx => focus.invokeAction(idx)}
              />
            </Show>
          </Box>
        );
      }
      const sel = handlerList.selected();
      if (!sel) {
        return (
          <Box flexDirection="column" width={detailWidth} minWidth={0}>
            <TextLine color={muted()}>
              Hooks automatically run safe scripts or tools on lifecycle events (before editing, running commands, or
              ending a turn).
            </TextLine>
            {renderInspectorProblems(detailWidth, tight)}
            <Show when={showActions}>
              <InspectorActions
                actions={mainInspectorActions()}
                focused={detailFocused()}
                cursor={focus.actionCursor()}
                onInvoke={idx => focus.invokeAction(idx)}
              />
            </Show>
          </Box>
        );
      }
      const hookStatus = formatHookStatus(snapshot());
      const targetLabel = formatHandlerTargetLabel(sel.handlerType);
      const timeoutSummary = `Timeout: ${Math.round(sel.timeoutMs / 1000)}s${sel.statusMessage ? ` · ${safeText(sel.statusMessage)}` : ''}`;
      const showEventNote = budget >= 17 + problems * 5;
      return (
        <Box flexDirection="column" width={detailWidth} minWidth={0}>
          <Text bold color={ui.color('rule')} wrap="truncate-end">
            {`${sel.event}${sel.matcher ? ` (${safeText(sel.matcher)})` : ''}`}
          </Text>
          <StudioSection title="Hook details" width={detailWidth}>
            <StudioMetaGrid
              width={detailWidth}
              rows={[
                {label: 'Event', value: sel.event},
                {label: 'Type', value: formatHookType(sel)},
                {label: 'Source', value: formatHookSource(sel)},
                {label: 'Matcher', value: sel.matcher ? safeText(sel.matcher) : 'All (no matcher)'},
                {label: 'Status', value: hookStatus.value, tone: hookStatus.tone},
              ]}
            />
          </StudioSection>
          <StudioSection title="Handler" width={detailWidth} marginTop={tight ? 0 : 1}>
            <For each={wrapText(`${targetLabel}: ${safeText(sel.command)}`, wrapWidth)}>
              {line => <TextLine>{line}</TextLine>}
            </For>
            <TextLine color={muted()}>{timeoutSummary}</TextLine>
          </StudioSection>
          <Show when={showEventNote}>
            <Box marginTop={tight ? 0 : 1} flexDirection="column" minWidth={0} flexShrink={0}>
              <For each={wrapText(HOOK_EVENT_DESCRIPTIONS[sel.event], wrapWidth)}>
                {line => <TextLine color={muted()}>{line}</TextLine>}
              </For>
            </Box>
          </Show>
          {renderInspectorProblems(detailWidth, tight)}
          <Show when={showActions}>
            <InspectorActions
              actions={mainInspectorActions()}
              focused={detailFocused()}
              cursor={focus.actionCursor()}
              onInvoke={idx => focus.invokeAction(idx)}
            />
          </Show>
        </Box>
      );
    };

    return (
      <Box
        flexDirection="column"
        width="100%"
        minWidth={0}
        flexGrow={fullScreen() ? 1 : undefined}
        minHeight={fullScreen() ? 0 : undefined}
      >
        <Box flexDirection="column" width="100%" minWidth={0} flexShrink={0}>
          <Show when={snapshot().supported} fallback={<TextLine color={muted()}>Not implemented</TextLine>}>
            <StudioTabs
              tabs={studioTabs()}
              selected={effectiveView()}
              onSelect={switchView}
              width={Math.max(20, size.width - 4)}
              embedded={props.embedded}
              isActive={!detailFocused()}
              showHint={showTabHint() && !detailFocused()}
            />
            <StudioOverview
              total={`${hooks().length} active hook${hooks().length === 1 ? '' : 's'} on ${configuredEventsCount()}/${HOOK_EVENTS.length} events`}
              segments={overviewSegments()}
              width={size.width}
            />
          </Show>
          <Show when={!snapshot().supported}>
            <TextLine>No hooks configured.</TextLine>
            <TextLine color={muted()}>Hook execution is not supported by this backend.</TextLine>
          </Show>
          <Show when={snapshot().supported && snapshot().disabledReason ? snapshot().disabledReason : undefined}>
            {reason => <TextLine color={warn()}>{safeText(reason())}</TextLine>}
          </Show>
          <Show when={snapshot().supported && !mainSplit() && pluginUntrusted() > 0}>
            <TextLine color={warn()}>
              {`${pluginUntrusted()} plugin hook${pluginUntrusted() === 1 ? '' : 's'} paused until trusted${props.onOpenPlugins ? ' · b review plugins' : ' in /plugin.'}`}
            </TextLine>
          </Show>
          <Show when={snapshot().supported && !mainSplit() && repoUntrusted() > 0}>
            <TextLine color={warn()}>
              {`${repoUntrusted()} repository hook${repoUntrusted() === 1 ? '' : 's'} ignored until trusted${props.onOpenPermissions ? ' · p review' : ' in /permissions.'}`}
            </TextLine>
          </Show>
          <Show when={snapshot().supported && (availableRows() ?? 24) >= 16 && hookIssues().length > 0}>
            <For each={hookIssues().slice(0, 2)}>
              {diag => <TextLine color={warn()}>{`⚠ ${safeText(diag)}`}</TextLine>}
            </For>
          </Show>
          <Show when={currentList().filtering() || currentList().query()}>
            <SearchBox
              value={currentList().query()}
              placeholder={effectiveView() === 'events' ? 'Filter lifecycle events…' : 'Filter hooks…'}
              width={size.width - 4}
              focused={currentList().filtering()}
            />
          </Show>
        </Box>
        <MasterDetailPane
          width={Math.max(20, size.width - 4)}
          rows={availableRows()}
          minSplitWidth={102}
          masterRatio={0.55}
          masterMin={56}
          masterMax={66}
          focus={focus}
          actions={mainInspectorActions()}
          master={masterList}
          detail={detailInspector}
        />
      </Box>
    );
  };

  const body = () => (
    <Show when={inspectedEvent()} fallback={mainHooksBody()}>
      {ev => eventInspectorBody(ev())}
    </Show>
  );

  return (
    <Show
      when={!props.embedded}
      fallback={
        <Box
          flexDirection="column"
          width="100%"
          minWidth={0}
          flexGrow={fullScreen() ? 1 : undefined}
          minHeight={fullScreen() ? 0 : undefined}
        >
          {body()}
          <ClickableFooterBar items={footerItems()} />
        </Box>
      }
    >
      <Panel
        title="Hooks"
        width={size.width}
        focused
        onClose={closeDialog}
        footer={<ClickableFooterBar items={footerItems()} />}
      >
        {body()}
      </Panel>
    </Show>
  );
}
