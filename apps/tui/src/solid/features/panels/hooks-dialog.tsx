/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createSignal, For, Show} from 'solid-js';
import {
  HOOK_EVENTS,
  HOOK_EVENT_DESCRIPTIONS,
  HOOK_EVENTS_WITH_MATCHERS,
  HOOK_UNBLOCKABLE_EVENTS,
  type HookEventName,
} from '@cosmew/contracts';
import {useClient} from '../../contexts/client';
import {createKeybindings, useKeymap} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useTheme} from '../../contexts/theme';
import {
  Box,
  Panel,
  SearchBox,
  Text,
  TextLine,
  createDialogStack,
  safeText,
  useDialogRows,
  useFilterableList,
  useUiTheme,
} from '../../ui';
import {OptionList} from '../../ui/option-list';
import {useDialogRefresh, useDialogSize, type DialogProps} from '../../ui/picker-dialog';

const HOOK_MATCHER_EVENT_SET: ReadonlySet<HookEventName> = new Set(HOOK_EVENTS_WITH_MATCHERS);

export function HooksDialog(
  props: DialogProps & {
    embedded?: boolean;
    onSubflowChange?: (locked: boolean) => void;
    onOpenPermissions?: () => void;
    onOpenPlugins?: () => void;
  },
) {
  const client = useClient();
  const overlay = useOverlay();
  const {revision} = useDialogRefresh();
  const theme = useTheme();
  const ui = useUiTheme();
  const size = useDialogSize(props);
  const availableRows = useDialogRows();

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

  const effectiveView = () => {
    if (!snapshot().supported) return 'handlers';
    if (viewMode() === 'auto') return hooks().length > 0 ? 'handlers' : 'events';
    return viewMode();
  };

  const activeCounts = createMemo(() => {
    const counts: Partial<Record<HookEventName, number>> = {};
    for (const hook of hooks()) {
      counts[hook.event] = (counts[hook.event] ?? 0) + 1;
    }
    return counts;
  });

  const installedCounts = () => snapshot().installedCounts ?? activeCounts();
  const pluginUntrusted = () => snapshot().untrustedPluginCount ?? 0;
  const repoUntrusted = () =>
    snapshot().untrustedRepoCount ?? Math.max(0, (snapshot().untrustedPendingCount ?? 0) - pluginUntrusted());
  const hookIssues = () => snapshot().diagnostics ?? [];

  let handlerListRef: {filtering(): boolean; query(): string} | undefined;
  let eventListRef: {filtering(): boolean; query(): string} | undefined;
  const searchRows = () => {
    const active = effectiveView() === 'events' ? eventListRef : handlerListRef;
    return active && (active.filtering() || active.query()) ? 3 : 0;
  };

  const bannerLines = () =>
    (snapshot().supported && snapshot().disabledReason ? 1 : 0) +
    (snapshot().supported && pluginUntrusted() > 0 ? 1 : 0) +
    (snapshot().supported && repoUntrusted() > 0 ? 1 : 0) +
    ((availableRows() ?? 24) >= 16 ? Math.min(2, hookIssues().length) : 0) +
    (effectiveView() === 'events' && size.width >= 64 ? 1 : 0);

  const listRows = () =>
    Math.max(
      1,
      Math.min(
        size.visibleRows,
        Math.max(2, (availableRows() ?? 24) - (size.width < 64 ? 8 : 9) - bannerLines() - searchRows()),
      ),
    );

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

  createEffect(() => {
    props.onSubflowChange?.(Boolean(activeList().filtering() || activeList().query() || inspectedEvent()));
  });

  useKeymap({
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
      overlay.close();
    },
  });

  createKeybindings(
    {},
    {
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
          list.setFiltering(true);
          list.setIndex(0);
          return true;
        }
        if (lower === 'v' && snapshot().supported && !inspectedEvent()) {
          setViewMode(effectiveView() === 'events' ? 'handlers' : 'events');
          handlerList.clearFilter();
          eventList.clearFilter();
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

  const configuredEventsCount = () => Object.values(activeCounts()).filter(n => (n ?? 0) > 0).length;

  const eventInspectorBody = (ev: HookEventName) => {
    const eventHooks = () => hooks().filter(h => h.event === ev);
    const inst = () => installedCounts()[ev] ?? 0;
    const act = () => activeCounts()[ev] ?? 0;
    return (
      <>
        <Text bold color={ui.color('rule')}>
          {`Event · ${ev}`}
        </Text>
        <TextLine>{HOOK_EVENT_DESCRIPTIONS[ev]}</TextLine>
        <TextLine color={muted()}>
          {`Installed: ${inst()} · Active: ${act()} · Matcher: ${HOOK_MATCHER_EVENT_SET.has(ev) ? 'supported' : 'none'} · ${HOOK_UNBLOCKABLE_EVENTS.has(ev) ? 'observe-only' : 'can block'}`}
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
        <OptionList
          width={size.width - 4}
          cursor={inspectorCursor()}
          onCursorChange={setInspectorCursor}
          items={inspectorActions().map(item => ({id: item.id, label: item.label, numbered: false}))}
        />
        <TextLine color={muted()}>Enter select · Esc back</TextLine>
      </>
    );
  };

  const mainHooksBody = () => {
    const currentList = () => activeList();
    const handlerWin = () => handlerList.windowed();
    const eventWin = () => eventList.windowed();
    return (
      <>
        <Show when={!props.embedded}>
          <Text bold color={ui.color('rule')}>
            Hooks
          </Text>
        </Show>
        <Show when={snapshot().supported} fallback={<TextLine color={muted()}>Not implemented</TextLine>}>
          <Text wrap="wrap">
            {`${hooks().length} active hook${hooks().length === 1 ? '' : 's'} on ${configuredEventsCount()}/${HOOK_EVENTS.length} events · `}
            <Text color={theme.color(snapshot().enabled === false ? 'warning' : 'success')}>
              {snapshot().enabled === false ? 'paused' : 'active'}
            </Text>
          </Text>
        </Show>
        <Show when={!snapshot().supported}>
          <TextLine>No hooks configured.</TextLine>
          <TextLine color={muted()}>Hook execution is not supported by this backend.</TextLine>
        </Show>
        <Show when={snapshot().supported && snapshot().disabledReason ? snapshot().disabledReason : undefined}>
          {reason => <TextLine color={warn()}>{safeText(reason())}</TextLine>}
        </Show>
        <Show when={snapshot().supported && pluginUntrusted() > 0}>
          <TextLine color={warn()}>
            {`${pluginUntrusted()} plugin hook${pluginUntrusted() === 1 ? '' : 's'} paused until trusted${props.onOpenPlugins ? ' · b review plugins' : ' in /plugin.'}`}
          </TextLine>
        </Show>
        <Show when={snapshot().supported && repoUntrusted() > 0}>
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
                    width={size.width - 4}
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
              <Show when={handlerList.selected()}>
                {sel => (
                  <TextLine color={muted()}>
                    {`Target: ${safeText(sel().command)}${sel().statusMessage ? ` (${safeText(sel().statusMessage!)})` : ''}`}
                  </TextLine>
                )}
              </Show>
            </>
          }
        >
          <Show when={size.width >= 64}>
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
                width={size.width - 4}
                cursor={eventList.index() - eventWin().start}
                onCursorChange={index => eventList.setIndex(eventWin().start + index)}
                items={eventWin().items.map(ev => {
                  const inst = installedCounts()[ev] ?? 0;
                  const act = activeCounts()[ev] ?? 0;
                  const counts =
                    size.width >= 64
                      ? `${String(inst).padStart(9)}  ${String(act).padStart(6)}`
                      : `${inst} inst/${act} act`;
                  const tail = size.width >= 64 ? `  ${HOOK_EVENT_DESCRIPTIONS[ev]}` : '';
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
          <Show when={size.width < 64 && eventList.selected()}>
            {ev => (
              <TextLine color={muted()} width={size.width - 4} wrap="truncate">
                {HOOK_EVENT_DESCRIPTIONS[ev()]}
              </TextLine>
            )}
          </Show>
        </Show>
        <TextLine color={muted()}>
          {currentList().filtering()
            ? 'Type to filter · Enter finish · Esc clear'
            : !snapshot().supported
              ? 'Hooks never grant permissions · Esc to close'
              : size.width < 64
                ? `${effectiveView() === 'events' ? 'Enter inspect · ' : ''}v ${effectiveView() === 'events' ? 'active hooks' : 'events'} · Esc close`
                : `${effectiveView() === 'events' ? 'Enter inspect · ' : ''}v ${effectiveView() === 'events' ? 'active hooks' : 'events'} · / filter${pluginUntrusted() > 0 && props.onOpenPlugins ? ' · b plugins' : ''}${repoUntrusted() > 0 && props.onOpenPermissions ? ' · p permissions' : ''} · Esc to close`}
        </TextLine>
      </>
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
        <Box flexDirection="column" width="100%" minWidth={0}>
          {body()}
        </Box>
      }
    >
      <Panel width={size.width}>{body()}</Panel>
    </Show>
  );
}
