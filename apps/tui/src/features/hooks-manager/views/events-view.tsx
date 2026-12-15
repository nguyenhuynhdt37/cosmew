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
import {useTranslateText} from '../../../contexts/ui-language';
import {OpenDialogSelect} from '../../../ui/dialog/open-dialog-select/main';
import {OpenDialogTabs, type OpenDialogStatusNotice, type OpenDialogTabItem} from '../../../ui/dialog/open-dialog';
import {safeText} from '../../../ui/primitives/text-line';
import type {OpenDialogSelectKeybind, OpenDialogSelectOption} from '../../../ui/dialog/open-dialog-select/types';
import type {UiThemeToken} from '../../../ui/tokens/ui-theme';
import {hookEventDescription} from '../copy';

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
  const t = useTranslateText();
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
        footer = t(`${active}/${total} hooks`, `${active}/${total} hook`);
        footerTone = 'success';
      } else if (active > 0) {
        footer = t(`${active} ${active === 1 ? 'hook' : 'hooks'}`, `${active} hook`);
        footerTone = 'success';
      } else if (total > 0) {
        footer = t(`${total} pending ⚠`, `${total} đang chờ ⚠`);
        footerTone = 'warning';
      } else {
        footer = t('0 hooks', '0 hook');
        footerTone = 'dim';
      }
      return {
        id: ev,
        value: ev,
        title: ev,
        description: hookEventDescription(ev, t),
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
    if (!ev)
      return [
        t(
          'Select any of the 20 lifecycle events and press Enter to add a hook for it.',
          'Chọn một trong 20 sự kiện vòng đời rồi nhấn Enter để thêm hook.',
        ),
      ];
    const {attached, active: activeCount, total} = statsFor(ev);
    const lines: string[] = [
      `${ev} — ${hookEventDescription(ev, t)}`,
      [
        t(
          `Matcher: ${MATCHER_EVENT_SET.has(ev) ? 'Supported' : 'None'}`,
          `Quy tắc khớp: ${MATCHER_EVENT_SET.has(ev) ? 'có hỗ trợ' : 'không có'}`,
        ),
        HOOK_UNBLOCKABLE_EVENTS.has(ev)
          ? t('Observe-only', 'Chỉ quan sát')
          : t('Can block action', 'Có thể chặn thao tác'),
        t(`Active: ${activeCount}`, `Đang hoạt động: ${activeCount}`),
        t(`Total: ${total}`, `Tổng: ${total}`),
      ].join(' · '),
    ];
    if (attached.length > 0) {
      const first = attached[0]!;
      const scopeLabel = first.scope === 'plugin' && first.pluginId ? `plugin:${first.pluginId}` : first.scope;
      const more =
        attached.length > 1 ? t(` (+${attached.length - 1} more)`, ` (+${attached.length - 1} hook nữa)`) : '';
      lines.push(
        t(
          `Attached: [${scopeLabel}] ${safeText(first.command)}${more}`,
          `Đã gắn: [${scopeLabel}] ${safeText(first.command)}${more}`,
        ),
      );
    } else {
      lines.push(t(`Press Enter to create a new ${ev} hook.`, `Nhấn Enter để tạo hook ${ev} mới.`));
    }
    return lines.slice(0, 3);
  };

  const keybinds = createMemo<readonly OpenDialogSelectKeybind<HookEventName>[]>(() => [
    {
      id: 'add',
      chord: 'ctrl+a',
      title: t('add', 'thêm'),
      disabled: props.busy,
      onTrigger: () => props.onOpenAdd(),
    },
    {
      id: 'refresh',
      chord: 'ctrl+r',
      title: t('refresh', 'làm mới'),
      disabled: props.busy,
      onTrigger: () => props.onRefresh(),
    },
  ]);

  return (
    <OpenDialogSelect<HookEventName, TTab>
      title={t('Events', 'Sự kiện')}
      placeholder={t('Search 20 lifecycle hook events…', 'Tìm trong 20 sự kiện vòng đời của hook…')}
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
      noMatchText={t(
        'No matching lifecycle events. Press Esc to clear search.',
        'Không tìm thấy sự kiện phù hợp. Nhấn Esc để xóa bộ lọc.',
      )}
      notice={props.notice}
      detailLines={detailLinesFor}
      selectLabel={active => (active ? t('add hook', 'thêm hook') : undefined)}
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
