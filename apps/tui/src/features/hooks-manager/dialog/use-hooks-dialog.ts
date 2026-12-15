import {createEffect, createMemo, createSignal} from 'solid-js';
import {HOOK_EVENTS, HOOK_EVENT_DESCRIPTIONS, type HookEventName, type HookSummaryView} from '@cosmew/contracts';
import {hookEventDescription} from '../copy';
import {useClient} from '../../../contexts/client';
import {useOverlay} from '../../../contexts/overlay';
import {useTranslateText} from '../../../contexts/ui-language';
import {safeText} from '../../../ui/primitives/text-line';
import type {OpenDialogErrorAction} from '../../../ui/dialog/open-dialog-error';
import type {OpenDialogSelectKeybind, OpenDialogSelectOption} from '../../../ui/dialog/open-dialog-select/types';
import type {OpenDialogStatusNotice, OpenDialogTabItem} from '../../../ui/dialog/open-dialog';
import type {UiThemeToken} from '../../../ui/tokens/ui-theme';
import {useDialogRefresh, useDialogSize} from '../../../ui/dialog/picker-dialog';
import {formatSnapshotPauseNotice, LEGACY_SCOPE_LABEL, LEGACY_SCOPE_ORDER} from './formatters';
import type {HooksDialogProps, LegacyDetailTarget, LegacyHooksTab} from './types';

export function useHooksDialog(props: HooksDialogProps) {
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

  const detailActions = (target: LegacyDetailTarget): OpenDialogErrorAction[] => {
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
    return actions;
  };

  const setTabQuery = (tab: LegacyHooksTab, value: string) => {
    setQueries(prev => (prev[tab] === value ? prev : {...prev, [tab]: value}));
  };

  return {
    t,
    size,
    closeDialog,
    snapshot,
    hooks,
    setManualTab,
    detailTarget,
    setDetailTarget,
    queries,
    setTabQuery,
    effectiveTab,
    activeCounts,
    installedCounts,
    tabs,
    hookOptions,
    eventOptions,
    statusNotice,
    sharedKeybinds,
    detailActions,
  };
}

export type HooksDialogController = ReturnType<typeof useHooksDialog>;
