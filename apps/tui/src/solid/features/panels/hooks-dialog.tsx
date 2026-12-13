/** @jsxImportSource @opentui/solid */
import {
  englishHookText,
  hookEventDescription,
  type HookText,
  hookPauseNotice,
  hookScopeLabel,
} from '../hooks-manager/copy';
import {useTranslateText} from '../../contexts/ui-language';
import {createEffect, createMemo, createSignal, Show} from 'solid-js';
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
import {useOverlay} from '../../contexts/overlay';
import {
  OpenDialogErrorDetails,
  OpenDialogSelect,
  OpenDialogTabs,
  safeText,
  type OpenDialogErrorAction,
  type OpenDialogErrorLine,
  type OpenDialogSelectKeybind,
  type OpenDialogSelectOption,
  type OpenDialogStatusNotice,
  type OpenDialogTabItem,
} from '../../ui';
import type {UiThemeToken} from '../../ui/ui-theme';
import {useDialogRefresh, useDialogSize, type DialogProps} from '../../ui/picker-dialog';
import {HooksManagerDialog, type HooksStudioTab} from '../hooks-manager';

const HOOK_MATCHER_EVENT_SET: ReadonlySet<HookEventName> = new Set(HOOK_EVENTS_WITH_MATCHERS);

const LEGACY_SCOPE_ORDER: Readonly<Record<HookSummaryView['scope'], number>> = {
  user: 0,
  local: 1,
  project: 2,
  plugin: 3,
};

const LEGACY_SCOPE_LABEL: Readonly<Record<HookSummaryView['scope'], string>> = {
  user: 'User',
  local: 'Local',
  project: 'Project',
  plugin: 'Plugin',
};

type LegacyHooksTab = 'handlers' | 'events';

type LegacyDetailTarget = {kind: 'hook'; hook: HookSummaryView} | {kind: 'event'; event: HookEventName};

function hookConfigExampleLines(ev: HookEventName): readonly string[] {
  if (HOOK_MATCHER_EVENT_SET.has(ev)) {
    return [
      `{ "hooks": { "${ev}": [{`,
      '  "matcher": "Bash",',
      '  "hooks": [{ "type": "command", "command": "echo check" }]',
      '}] } }',
    ];
  }
  return [`{ "hooks": { "${ev}": [{`, '  "hooks": [{ "type": "command", "command": "echo hook" }]', '}] } }'];
}

function formatHookSource(hook: HookSummaryView, t: HookText = englishHookText): string {
  if (hook.scope === 'plugin') {
    return hook.pluginId ? `plugin:${safeText(hook.pluginId)}` : 'plugin';
  }
  if (hook.scope === 'user') return `${hookScopeLabel('user', t)} (~/.cosmew/settings.json)`;
  if (hook.scope === 'project') return `${hookScopeLabel('project', t)} (.cosmew/settings.json)`;
  return `${hookScopeLabel('local', t)} (.cosmew/settings.local.json)`;
}

function formatHookType(hook: HookSummaryView): string {
  const base = hook.handlerType ?? 'command';
  const tags = [hook.async ? 'async' : '', hook.onFailure === 'block' ? 'fail-closed' : ''].filter(Boolean);
  return tags.length > 0 ? `${base} (${tags.join(', ')})` : base;
}

function formatHandlerTargetLabel(handlerType?: HookHandlerType, t: HookText = englishHookText): string {
  if (handlerType === 'http') return 'URL';
  if (handlerType === 'prompt') return t('Prompt', 'Lời nhắc');
  if (handlerType === 'agent') return t('Agent prompt', 'Lời nhắc cho agent');
  if (handlerType === 'mcp_tool') return t('MCP tool', 'Công cụ MCP');
  return t('Command', 'Lệnh');
}

function formatSnapshotPauseNotice(snapshot: HooksSnapshot, t: HookText = englishHookText): string | undefined {
  if (snapshot.enabled !== false) return undefined;
  const planPaused = Boolean(snapshot.disabledReason?.toLowerCase().includes('plan'));
  if (snapshot.disabledReason) return safeText(hookPauseNotice(snapshot.disabledReason, t) ?? snapshot.disabledReason);
  return planPaused
    ? t('Paused in plan mode', 'Đang tạm dừng trong chế độ lập kế hoạch')
    : t('Hooks are disabled.', 'Hook đã bị tắt.');
}

export interface HooksDialogProps extends DialogProps {
  initialTab?: HooksStudioTab;
  embedded?: boolean;
  onClose?: () => void;
  onSubflowChange?: (locked: boolean) => void;
  onFullscreenChange?: (fullscreen: boolean) => void;
  onOpenPermissions?: () => void;
  onOpenPlugins?: () => void;
}

/** Primary `/hooks` dialog entry point; uses full HooksManagerDialog when supported, falling back to read-only OpenCode viewer. */
export function HooksDialog(props: HooksDialogProps) {
  return <HooksManagerDialog {...props} fallback={<LegacyHooksDialog {...props} />} />;
}

/** Read-only 1-column OpenCode fallback when backend only exposes `client.hooks()` snapshot. */
function LegacyHooksDialog(props: HooksDialogProps) {
  const t = useTranslateText();
  const client = useClient();
  const overlay = useOverlay();
  const {revision} = useDialogRefresh();
  const size = useDialogSize(props);

  const closeDialog = () => {
    if (props.onClose) props.onClose();
    else overlay.close();
  };

  const snapshot = createMemo(() => {
    revision();
    return client.hooks();
  });

  const hooks = () => snapshot().hooks;
  const [manualTab, setManualTab] = createSignal<LegacyHooksTab | undefined>(
    props.initialTab === 'Events' ? 'events' : props.initialTab === 'Configured' ? 'handlers' : undefined,
  );
  const [detailTarget, setDetailTarget] = createSignal<LegacyDetailTarget | undefined>(undefined);
  const [queries, setQueries] = createSignal<Record<LegacyHooksTab, string>>({handlers: '', events: ''});

  const effectiveTab = createMemo<LegacyHooksTab>(() => {
    if (!snapshot().supported) return 'handlers';
    const explicit = manualTab();
    if (explicit) return explicit;
    return hooks().length > 0 ? 'handlers' : 'events';
  });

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
  const diagnostics = () => snapshot().diagnostics ?? [];

  const tabs = createMemo<readonly OpenDialogTabItem<LegacyHooksTab>[]>(() => [
    {id: 'handlers', label: t('Hooks', 'Hook'), compactLabel: t('Hooks', 'Hook'), count: hooks().length},
    {id: 'events', label: t('Events', 'Sự kiện'), compactLabel: t('Events', 'Sự kiện'), count: HOOK_EVENTS.length},
  ]);

  const sortedHooks = createMemo(() => {
    const list = hooks().map((hook, idx) => ({hook, idx}));
    list.sort((a, b) => {
      const diff = LEGACY_SCOPE_ORDER[a.hook.scope] - LEGACY_SCOPE_ORDER[b.hook.scope];
      return diff !== 0 ? diff : a.idx - b.idx;
    });
    return list.map(entry => entry.hook);
  });

  const hookOptions = createMemo<OpenDialogSelectOption<HookSummaryView>[]>(() =>
    sortedHooks().map((hook, index) => {
      const paused = snapshot().enabled === false;
      const badge: {label: string; tone: UiThemeToken} = paused
        ? {label: t('Paused ⚠', 'Đang tạm dừng ⚠'), tone: 'warning'}
        : hook.scope === 'plugin'
          ? {label: 'Plugin', tone: 'accent'}
          : hook.enabled === false
            ? {label: t('Disabled ○', 'Đã tắt ○'), tone: 'dim'}
            : {label: t('Enabled ✓', 'Đã bật ✓'), tone: 'success'};
      const title = hook.matcher ? `${hook.event} · ${safeText(hook.matcher)}` : hook.event;
      const cleanCmd = safeText(hook.command).replace(/\s+/g, ' ').trim();
      const desc = hook.handlerType && hook.handlerType !== 'command' ? `[${hook.handlerType}] ${cleanCmd}` : cleanCmd;
      return {
        id: `${hook.scope}:${hook.pluginId ?? ''}:${hook.event}:${hook.matcher ?? ''}:${index}`,
        value: hook,
        title,
        description: desc,
        category: LEGACY_SCOPE_LABEL[hook.scope],
        footer: badge.label,
        footerTone: badge.tone,
        searchText: [hook.pluginId ?? '', hook.handlerType ?? '', hook.statusMessage ?? ''].filter(Boolean).join(' '),
      };
    }),
  );

  const eventOptions = createMemo<OpenDialogSelectOption<HookEventName>[]>(() =>
    HOOK_EVENTS.map(ev => {
      const act = activeCounts()[ev] ?? 0;
      const inst = installedCounts()[ev] ?? 0;
      const footer =
        act > 0
          ? t(`${act} ${act === 1 ? 'hook' : 'hooks'}`, `${act} hook`)
          : inst > 0
            ? t(`${inst} untrusted ⚠`, `${inst} chưa được tin cậy ⚠`)
            : t('0 hooks', '0 hook');
      const footerTone: UiThemeToken = act > 0 ? 'success' : inst > 0 ? 'warning' : 'dim';
      return {
        id: ev,
        value: ev,
        title: ev,
        description: hookEventDescription(ev, t),
        footer,
        footerTone,
        searchText: `${ev} ${HOOK_EVENT_DESCRIPTIONS[ev]}`,
      };
    }),
  );

  const statusNotice = createMemo<OpenDialogStatusNotice | undefined>(() => {
    const pausedText = formatSnapshotPauseNotice(snapshot(), t);
    if (pausedText) return {text: pausedText, tone: 'warning'};
    if (repoUntrusted() > 0 && pluginUntrusted() > 0) {
      return {
        text: t(
          `${repoUntrusted()} untrusted repo & ${pluginUntrusted()} untrusted plugin hook(s) awaiting SHA-256 trust.`,
          `${repoUntrusted()} hook từ kho mã và ${pluginUntrusted()} hook từ plugin đang chờ duyệt mã băm SHA-256.`,
        ),
        tone: 'warning',
      };
    }
    if (repoUntrusted() > 0) {
      return {
        text: t(
          `${repoUntrusted()} untrusted repository hook${repoUntrusted() === 1 ? '' : 's'} — review in /permissions.`,
          `${repoUntrusted()} hook từ kho mã chưa được tin cậy. Xem trong /permissions.`,
        ),
        tone: 'warning',
      };
    }
    if (pluginUntrusted() > 0) {
      return {
        text: t(
          `${pluginUntrusted()} untrusted plugin hook${pluginUntrusted() === 1 ? '' : 's'} — review in /plugin.`,
          `${pluginUntrusted()} hook từ plugin chưa được tin cậy. Xem trong /plugin.`,
        ),
        tone: 'warning',
      };
    }
    if (diagnostics().length > 0) {
      return {text: `⚠ ${safeText(diagnostics()[0]!)}`, tone: 'warning'};
    }
    return undefined;
  });

  createEffect(() => {
    const activeQuery = queries()[effectiveTab()];
    props.onSubflowChange?.(Boolean(detailTarget() || activeQuery.trim()));
    props.onFullscreenChange?.(Boolean(detailTarget()));
  });

  const sharedKeybinds = createMemo<readonly OpenDialogSelectKeybind<unknown>[]>(() => {
    const list: OpenDialogSelectKeybind<unknown>[] = [];
    if (repoUntrusted() > 0 && props.onOpenPermissions) {
      list.push({
        id: 'permissions',
        chord: 'ctrl+g',
        title: t('permissions', 'quyền'),
        tone: 'warning',
        onTrigger: () => props.onOpenPermissions?.(),
      });
    }
    if (pluginUntrusted() > 0 && props.onOpenPlugins) {
      list.push({
        id: 'plugins',
        chord: 'ctrl+b',
        title: t('plugins', 'plugin'),
        tone: 'warning',
        onTrigger: () => props.onOpenPlugins?.(),
      });
    }
    return list;
  });

  const renderDetailView = (target: LegacyDetailTarget) => {
    const actions: OpenDialogErrorAction[] = [];
    if (repoUntrusted() > 0 && props.onOpenPermissions) {
      actions.push({
        id: 'open-permissions',
        title: t('Open /permissions', 'Mở /permissions'),
        keybind: 'ctrl+g',
        chord: 'ctrl+g',
        tone: 'warning',
        onTrigger: () => props.onOpenPermissions?.(),
      });
    }
    if (props.onOpenPlugins && (pluginUntrusted() > 0 || (target.kind === 'hook' && target.hook.scope === 'plugin'))) {
      actions.push({
        id: 'open-plugins',
        title: t('Open /plugin', 'Mở /plugin'),
        keybind: 'ctrl+b',
        chord: 'ctrl+b',
        tone: 'accent',
        onTrigger: () => props.onOpenPlugins?.(),
      });
    }

    if (target.kind === 'hook') {
      const h = target.hook;
      const lines: OpenDialogErrorLine[] = [
        {text: t(`Event:      ${h.event}`, `Sự kiện:        ${h.event}`), tone: 'accent', bold: true},
        {text: t(`Source:     ${formatHookSource(h)}`, `Nguồn:          ${formatHookSource(h, t)}`)},
        {text: t(`Type:       ${formatHookType(h)}`, `Loại:           ${formatHookType(h)}`)},
        {
          text: t(
            `Matcher:    ${h.matcher ? safeText(h.matcher) : 'All targets (no matcher)'}`,
            `Quy tắc khớp:   ${h.matcher ? safeText(h.matcher) : 'mọi đối tượng'}`,
          ),
        },
        {
          text: t(
            `Timeout:    ${Math.max(1, Math.round(h.timeoutMs / 1000))}s`,
            `Thời hạn:       ${Math.max(1, Math.round(h.timeoutMs / 1000))} giây`,
          ),
        },
        ...(h.statusMessage
          ? [{text: t(`Status msg: ${safeText(h.statusMessage)}`, `Thông báo:      ${safeText(h.statusMessage)}`)}]
          : []),
        {text: ''},
        {text: `${formatHandlerTargetLabel(h.handlerType, t)}`, tone: 'accent', bold: true},
        {text: safeText(h.command)},
        {text: ''},
        {text: hookEventDescription(h.event, t)},
      ];
      return (
        <OpenDialogErrorDetails
          title={`${h.event}${h.matcher ? ` · ${safeText(h.matcher)}` : ''}`}
          subtitle={formatHookSource(h)}
          summary={
            snapshot().enabled === false
              ? t('Paused in plan mode', 'Đang tạm dừng trong chế độ lập kế hoạch')
              : t('Active hook (read-only view)', 'Hook đang hoạt động (chỉ đọc)')
          }
          summaryTone={snapshot().enabled === false ? 'warning' : 'success'}
          lines={lines}
          actions={actions}
          width={size.width}
          embedded={props.embedded}
          onClose={() => setDetailTarget(undefined)}
        />
      );
    }

    const ev = target.event;
    const attached = hooks().filter(h => h.event === ev);
    const act = activeCounts()[ev] ?? 0;
    const inst = installedCounts()[ev] ?? 0;
    const lines: OpenDialogErrorLine[] = [
      {text: hookEventDescription(ev, t), tone: 'accent', bold: true},
      {
        text: t(
          `Installed: ${inst} · Active: ${act} · Matcher: ${HOOK_MATCHER_EVENT_SET.has(ev) ? 'Supported' : 'None'} · ${HOOK_UNBLOCKABLE_EVENTS.has(ev) ? 'Observe-only' : 'Can block action'}`,
          `Đã cài: ${inst} · Hoạt động: ${act} · Quy tắc khớp: ${HOOK_MATCHER_EVENT_SET.has(ev) ? 'có hỗ trợ' : 'không có'} · ${HOOK_UNBLOCKABLE_EVENTS.has(ev) ? 'Chỉ quan sát' : 'Có thể chặn thao tác'}`,
        ),
      },
      {text: ''},
      {
        text: t(`Registered handlers (${attached.length})`, `Bộ xử lý đã đăng ký (${attached.length})`),
        tone: 'accent',
        bold: true,
      },
    ];
    if (attached.length === 0) {
      lines.push({
        text:
          inst > 0
            ? t(
                'Installed hooks for this event are disabled or awaiting SHA-256 trust.',
                'Hook đã cài cho sự kiện này đang tắt hoặc chờ duyệt mã băm SHA-256.',
              )
            : t(
                `No active handlers. Configure hooks.${ev} in ~/.cosmew/settings.json.`,
                `Chưa có bộ xử lý đang hoạt động. Cấu hình hooks.${ev} trong ~/.cosmew/settings.json.`,
              ),
      });
    } else {
      for (const h of attached) {
        lines.push({
          text: `• [${formatHookSource(h)}]${h.matcher ? ` (${safeText(h.matcher)})` : ''} ${safeText(h.command)}`,
        });
      }
    }
    lines.push(
      {text: ''},
      {
        text: t('Example configuration (~/.cosmew/settings.json)', 'Cấu hình mẫu (~/.cosmew/settings.json)'),
        tone: 'accent',
        bold: true,
      },
    );
    for (const example of hookConfigExampleLines(ev)) {
      lines.push({text: example});
    }
    return (
      <OpenDialogErrorDetails
        title={t(`Event · ${ev}`, `Sự kiện · ${ev}`)}
        subtitle={t(`${act} active / ${inst} installed`, `${act} hoạt động / ${inst} đã cài`)}
        summary={
          snapshot().enabled === false
            ? t('Paused in plan mode', 'Đang tạm dừng trong chế độ lập kế hoạch')
            : act > 0
              ? t('Active', 'Đang hoạt động')
              : inst > 0
                ? 'Untrusted'
                : t('Not configured', 'Chưa cấu hình')
        }
        summaryTone={snapshot().enabled === false ? 'warning' : act > 0 ? 'success' : inst > 0 ? 'warning' : 'dim'}
        lines={lines}
        actions={actions}
        width={size.width}
        embedded={props.embedded}
        onClose={() => setDetailTarget(undefined)}
      />
    );
  };

  const setTabQuery = (tab: LegacyHooksTab, value: string) => {
    setQueries(prev => (prev[tab] === value ? prev : {...prev, [tab]: value}));
  };

  return (
    <Show
      when={snapshot().supported}
      fallback={
        <OpenDialogSelect
          title={t('Hooks', 'Hook')}
          subtitle={t('Not implemented', 'Chưa được hỗ trợ')}
          filterable={false}
          options={[]}
          emptyText={t(
            'No hooks configured. Hook execution is not supported by this backend.',
            'Chưa có hook được cấu hình. Backend này không hỗ trợ chạy hook.',
          )}
          detailLines={() => [t('Hooks never grant tool permissions.', 'Hook không cấp quyền dùng công cụ.')]}
          width={size.width}
          embedded={props.embedded}
          onClose={closeDialog}
        />
      }
    >
      <Show
        when={detailTarget()}
        keyed
        fallback={
          <Show
            when={effectiveTab() === 'events'}
            fallback={
              <OpenDialogSelect<HookSummaryView, LegacyHooksTab>
                title={t('Hooks', 'Hook')}
                placeholder={t(
                  'Search hooks by event, matcher, command, or scope…',
                  'Tìm hook theo sự kiện, quy tắc khớp, lệnh hoặc phạm vi…',
                )}
                options={hookOptions()}
                query={queries().handlers}
                onQueryChange={q => setTabQuery('handlers', q)}
                tabs={props.embedded ? undefined : tabs()}
                selectedTab={props.embedded ? undefined : effectiveTab()}
                onSelectTab={props.embedded ? undefined : next => setManualTab(next)}
                subheader={
                  props.embedded ? (
                    <OpenDialogTabs
                      tabs={tabs()}
                      selected={effectiveTab()}
                      onSelect={next => setManualTab(next)}
                      width={size.width}
                    />
                  ) : undefined
                }
                emptyText={t(
                  'No active hooks configured. Configure in ~/.cosmew/settings.json or switch to Events.',
                  'Chưa có hook đang hoạt động. Cấu hình trong ~/.cosmew/settings.json hoặc mở thẻ Sự kiện.',
                )}
                noMatchText={t(
                  'No matching hooks. Press Esc to clear search.',
                  'Không tìm thấy hook phù hợp. Nhấn Esc để xóa bộ lọc.',
                )}
                notice={statusNotice()}
                detailLines={active => {
                  const h = active?.value;
                  if (!h)
                    return [
                      t(
                        'Configure hooks in ~/.cosmew/settings.json or install a plugin.',
                        'Cấu hình hook trong ~/.cosmew/settings.json hoặc cài plugin.',
                      ),
                    ];
                  return [
                    `${formatHandlerTargetLabel(h.handlerType, t)}: ${safeText(h.command)}`,
                    t(
                      `Matcher: ${h.matcher ? safeText(h.matcher) : 'all'} · Source: ${formatHookSource(h)} · ${formatHookType(h)} · ${Math.max(1, Math.round(h.timeoutMs / 1000))}s`,
                      `Quy tắc khớp: ${h.matcher ? safeText(h.matcher) : 'tất cả'} · Nguồn: ${formatHookSource(h, t)} · ${formatHookType(h)} · ${Math.max(1, Math.round(h.timeoutMs / 1000))} giây`,
                    ),
                    ...(h.statusMessage
                      ? [t(`Status: ${safeText(h.statusMessage)}`, `Trạng thái: ${safeText(h.statusMessage)}`)]
                      : []),
                  ];
                }}
                selectLabel={active => (active ? t('details', 'chi tiết') : undefined)}
                onSelect={opt => setDetailTarget({kind: 'hook', hook: opt.value})}
                keybinds={sharedKeybinds() as readonly OpenDialogSelectKeybind<HookSummaryView>[]}
                width={size.width}
                embedded={props.embedded}
                onClose={closeDialog}
              />
            }
          >
            <OpenDialogSelect<HookEventName, LegacyHooksTab>
              title={t('Hook Events', 'Sự kiện của hook')}
              placeholder={t('Search 20 lifecycle hook events…', 'Tìm trong 20 sự kiện vòng đời của hook…')}
              options={eventOptions()}
              query={queries().events}
              onQueryChange={q => setTabQuery('events', q)}
              tabs={props.embedded ? undefined : tabs()}
              selectedTab={props.embedded ? undefined : effectiveTab()}
              onSelectTab={props.embedded ? undefined : next => setManualTab(next)}
              subheader={
                props.embedded ? (
                  <OpenDialogTabs
                    tabs={tabs()}
                    selected={effectiveTab()}
                    onSelect={next => setManualTab(next)}
                    width={size.width}
                  />
                ) : undefined
              }
              noMatchText={t(
                'No matching hook events. Press Esc to clear search.',
                'Không tìm thấy sự kiện phù hợp. Nhấn Esc để xóa bộ lọc.',
              )}
              notice={statusNotice()}
              detailLines={active => {
                const ev = active?.value;
                if (!ev)
                  return [
                    t(
                      'Select one of the 20 lifecycle events to inspect its guide and handlers.',
                      'Chọn một trong 20 sự kiện vòng đời để xem hướng dẫn và các bộ xử lý.',
                    ),
                  ];
                const act = activeCounts()[ev] ?? 0;
                const inst = installedCounts()[ev] ?? 0;
                return [
                  `${ev} — ${hookEventDescription(ev, t)}`,
                  t(
                    `Matcher: ${HOOK_MATCHER_EVENT_SET.has(ev) ? 'Supported' : 'None'} · ${HOOK_UNBLOCKABLE_EVENTS.has(ev) ? 'Observe-only' : 'Can block action'} · Active: ${act} · Installed: ${inst}`,
                    `Quy tắc khớp: ${HOOK_MATCHER_EVENT_SET.has(ev) ? 'có hỗ trợ' : 'không có'} · ${HOOK_UNBLOCKABLE_EVENTS.has(ev) ? 'Chỉ quan sát' : 'Có thể chặn thao tác'} · Hoạt động: ${act} · Đã cài: ${inst}`,
                  ),
                ];
              }}
              selectLabel={active => (active ? 'inspect' : undefined)}
              onSelect={opt => setDetailTarget({kind: 'event', event: opt.value})}
              keybinds={sharedKeybinds() as readonly OpenDialogSelectKeybind<HookEventName>[]}
              width={size.width}
              embedded={props.embedded}
              onClose={closeDialog}
            />
          </Show>
        }
      >
        {target => renderDetailView(target)}
      </Show>
    </Show>
  );
}
