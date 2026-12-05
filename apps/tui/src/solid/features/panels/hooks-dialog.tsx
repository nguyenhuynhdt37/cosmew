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
import {Box, Panel, SearchBox, Text, TextLine, safeText, useDialogRows, useUiTheme} from '../../ui';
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
  const [cursor, setCursor] = createSignal(0);
  const [eventCursor, setEventCursor] = createSignal(0);
  const [inspectorCursor, setInspectorCursor] = createSignal(0);
  const [inspectedEvent, setInspectedEvent] = createSignal<HookEventName | null>(null);
  const [query, setQuery] = createSignal('');
  const [filtering, setFiltering] = createSignal(false);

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

  const filteredHooks = createMemo(() => {
    const q = query().trim().toLocaleLowerCase();
    if (!q) return hooks();
    return hooks().filter(hook =>
      `${hook.scope} ${hook.pluginId ?? ''} ${hook.event} ${hook.matcher ?? ''} ${hook.handlerType ?? 'command'} ${hook.command} ${hook.statusMessage ?? ''}`
        .toLocaleLowerCase()
        .includes(q),
    );
  });

  const filteredEvents = createMemo(() => {
    const q = query().trim().toLocaleLowerCase();
    if (!q) return HOOK_EVENTS;
    return HOOK_EVENTS.filter(
      ev => ev.toLocaleLowerCase().includes(q) || HOOK_EVENT_DESCRIPTIONS[ev].toLocaleLowerCase().includes(q),
    );
  });

  const clampedCursor = () => Math.min(cursor(), Math.max(0, filteredHooks().length - 1));
  const clampedEventCursor = () => Math.min(eventCursor(), Math.max(0, filteredEvents().length - 1));
  const selectedHook = () => filteredHooks()[clampedCursor()];
  const selectedEvent = () => filteredEvents()[clampedEventCursor()];

  const bannerLines = () =>
    (snapshot().supported && snapshot().disabledReason ? 1 : 0) +
    (snapshot().supported && pluginUntrusted() > 0 ? 1 : 0) +
    (snapshot().supported && repoUntrusted() > 0 ? 1 : 0) +
    ((availableRows() ?? 24) >= 16 ? Math.min(2, hookIssues().length) : 0) +
    (effectiveView() === 'events' && size.width >= 64 ? 1 : 0);

  const listRows = () =>
    Math.max(
      1,
      Math.min(size.visibleRows, Math.max(2, (availableRows() ?? 24) - (size.width < 64 ? 8 : 9) - bannerLines())),
    );

  const firstHandler = () => Math.max(0, clampedCursor() - listRows() + 1);
  const visibleHandlers = createMemo(() => filteredHooks().slice(firstHandler(), firstHandler() + listRows()));

  const firstEvent = () => Math.max(0, clampedEventCursor() - listRows() + 1);
  const visibleEvents = createMemo(() => filteredEvents().slice(firstEvent(), firstEvent() + listRows()));

  const inspectorActions = createMemo(() => {
    const items: {id: 'back' | 'plugins'; label: string}[] = [{id: 'back', label: 'Back to hook events'}];
    if (props.onOpenPlugins) {
      items.push({id: 'plugins', label: 'Open Plugins tab to install/trust hooks'});
    }
    return items;
  });

  createEffect(() => {
    props.onSubflowChange?.(Boolean(filtering() || query() || inspectedEvent()));
  });

  useKeymap({
    previous: () => {
      if (inspectedEvent()) {
        setInspectorCursor(n => Math.max(0, n - 1));
        return;
      }
      if (effectiveView() === 'events') {
        setEventCursor(n => Math.max(0, n - 1));
        return;
      }
      setCursor(n => Math.max(0, n - 1));
    },
    next: () => {
      if (inspectedEvent()) {
        setInspectorCursor(n => Math.min(Math.max(0, inspectorActions().length - 1), n + 1));
        return;
      }
      if (effectiveView() === 'events') {
        setEventCursor(n => Math.max(0, Math.min(Math.max(0, filteredEvents().length - 1), n + 1)));
        return;
      }
      setCursor(n => Math.max(0, Math.min(Math.max(0, filteredHooks().length - 1), n + 1)));
    },
    submit: () => {
      if (filtering()) {
        setFiltering(false);
        return;
      }
      if (inspectedEvent()) {
        const chosen = inspectorActions()[inspectorCursor()];
        setInspectedEvent(null);
        setInspectorCursor(0);
        if (chosen?.id === 'plugins') props.onOpenPlugins?.();
        return;
      }
      if (effectiveView() === 'events') {
        const ev = selectedEvent();
        if (ev) {
          setInspectorCursor(0);
          setInspectedEvent(ev);
        }
      }
    },
    close: () => {
      if (inspectedEvent()) {
        setInspectedEvent(null);
        setInspectorCursor(0);
        return;
      }
      if (filtering() || query()) {
        setFiltering(false);
        setQuery('');
        setCursor(0);
        setEventCursor(0);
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
        if (filtering()) {
          if (key.backspace || key.delete) {
            setQuery(value => Array.from(value).slice(0, -1).join(''));
            setCursor(0);
            setEventCursor(0);
            return true;
          }
          if (input) {
            setQuery(value => (value + safeText(input).replace(/\n/g, '')).slice(0, 256));
            setCursor(0);
            setEventCursor(0);
            return true;
          }
          return;
        }
        const lower = input.toLowerCase();
        if (input === '/' && !inspectedEvent() && (effectiveView() === 'events' || hooks().length > 0)) {
          setFiltering(true);
          setCursor(0);
          setEventCursor(0);
          return true;
        }
        if (lower === 'v' && snapshot().supported && !inspectedEvent()) {
          setViewMode(effectiveView() === 'events' ? 'handlers' : 'events');
          setQuery('');
          setFiltering(false);
          setCursor(0);
          setEventCursor(0);
          return true;
        }
        if (lower === 'b' && props.onOpenPlugins && (pluginUntrusted() > 0 || inspectedEvent())) {
          setInspectedEvent(null);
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
            <>
              <TextLine color={muted()}>
                {inst() > 0
                  ? 'Installed plugin hooks for this event are disabled or awaiting SHA-256 trust in Plugins.'
                  : `No active handlers. Configure in ~/.cosmew/settings.json (hooks.${ev}) or install a plugin.`}
              </TextLine>
            </>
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

  const mainHooksBody = () => (
    <>
      <Show when={!props.embedded}>
        <Text bold color={ui.color('rule')}>
          Hooks
        </Text>
      </Show>
      <TextLine>
        {snapshot().supported
          ? `${hooks().length} active hook${hooks().length === 1 ? '' : 's'} on ${configuredEventsCount()}/${HOOK_EVENTS.length} events · ${snapshot().enabled === false ? 'paused' : 'active'}`
          : 'Not implemented'}
      </TextLine>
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
        <For each={hookIssues().slice(0, 2)}>{diag => <TextLine color={warn()}>{`⚠ ${safeText(diag)}`}</TextLine>}</For>
      </Show>
      <Show when={filtering() || query()}>
        <SearchBox
          value={query()}
          placeholder={effectiveView() === 'events' ? 'Filter lifecycle events…' : 'Filter hooks…'}
          width={size.width - 4}
          focused={filtering()}
        />
      </Show>
      <Show
        when={effectiveView() === 'events'}
        fallback={
          <>
            <Show when={snapshot().supported && hooks().length === 0}>
              <TextLine color={muted()}>Configure hooks in ~/.cosmew/settings.json or install a plugin.</TextLine>
            </Show>
            <Show when={query() && filteredHooks().length === 0}>
              <TextLine color={warn()}>No matching hooks. Press Esc to clear filter.</TextLine>
            </Show>
            <Show when={visibleHandlers().length > 0}>
              <Box
                flexDirection="column"
                onMouseScroll={event => {
                  if (filteredHooks().length > 0 && event.scroll) {
                    const delta = event.scroll.direction === 'up' ? -1 : 1;
                    setCursor(n => Math.max(0, Math.min(Math.max(0, filteredHooks().length - 1), n + delta)));
                  }
                }}
              >
                <OptionList
                  width={size.width - 4}
                  cursor={clampedCursor() - firstHandler()}
                  onCursorChange={index => setCursor(firstHandler() + index)}
                  items={visibleHandlers().map((hook, index) => {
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
                    const label = `[${scopeLabel}] ${hook.event}${hook.matcher ? ` (${hook.matcher})` : ''} · ${Math.round(hook.timeoutMs / 1000)}s${suffix}`;
                    return {id: String(firstHandler() + index), label: safeText(label), numbered: false};
                  })}
                />
              </Box>
            </Show>
            <Show when={selectedHook()}>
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
          <TextLine color={muted()}>{'  Event                 Inst  Act   Description'}</TextLine>
        </Show>
        <Show when={query() && filteredEvents().length === 0}>
          <TextLine color={warn()}>No matching hook events. Press Esc to clear filter.</TextLine>
        </Show>
        <Show when={visibleEvents().length > 0}>
          <Box
            flexDirection="column"
            onMouseScroll={event => {
              if (filteredEvents().length > 0 && event.scroll) {
                const delta = event.scroll.direction === 'up' ? -1 : 1;
                setEventCursor(n => Math.max(0, Math.min(Math.max(0, filteredEvents().length - 1), n + delta)));
              }
            }}
          >
            <OptionList
              width={size.width - 4}
              cursor={clampedEventCursor() - firstEvent()}
              onCursorChange={index => setEventCursor(firstEvent() + index)}
              items={visibleEvents().map(ev => {
                const inst = installedCounts()[ev] ?? 0;
                const act = activeCounts()[ev] ?? 0;
                const label =
                  size.width >= 64
                    ? `${ev.padEnd(20)}  ${String(inst).padStart(4)}  ${String(act).padStart(4)}  ${HOOK_EVENT_DESCRIPTIONS[ev]}`
                    : `${ev.padEnd(20)} ${inst}/${act}`;
                return {id: ev, label: safeText(label), numbered: false};
              })}
            />
          </Box>
        </Show>
        <Show when={size.width < 64 && selectedEvent()}>
          {ev => (
            <TextLine color={muted()} width={size.width - 4} wrap="truncate">
              {HOOK_EVENT_DESCRIPTIONS[ev()]}
            </TextLine>
          )}
        </Show>
      </Show>
      <TextLine color={muted()}>
        {filtering()
          ? 'Type to filter · Enter finish · Esc clear'
          : !snapshot().supported
            ? 'Hooks never grant permissions · Esc to close'
            : size.width < 64
              ? `${effectiveView() === 'events' ? 'Enter inspect · ' : ''}v ${effectiveView() === 'events' ? 'hooks' : 'events'} · Esc close`
              : `${effectiveView() === 'events' ? 'Enter inspect · ' : ''}v ${effectiveView() === 'events' ? 'handlers' : 'events'} · / filter${pluginUntrusted() > 0 && props.onOpenPlugins ? ' · b plugins' : ''}${repoUntrusted() > 0 && props.onOpenPermissions ? ' · p permissions' : ''} · Esc to close`}
      </TextLine>
    </>
  );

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
