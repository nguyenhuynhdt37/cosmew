/** @jsxImportSource @opentui/solid */
import {createMemo} from 'solid-js';
import type {HooksManagerSnapshot, ManagedHookView} from '@cosmew/contracts';
import {useTranslateText} from '../../../contexts/ui-language';
import {OpenDialogSelect} from '../../../ui/dialog/open-dialog-select/main';
import {OpenDialogTabs, type OpenDialogStatusNotice, type OpenDialogTabItem} from '../../../ui/dialog/open-dialog';
import {safeText} from '../../../ui/primitives/text-line';
import type {OpenDialogSelectKeybind, OpenDialogSelectOption} from '../../../ui/dialog/open-dialog-select/types';
import {
  buildHookDetailLines,
  formatHookBadge,
  HOOK_SCOPE_CATEGORY,
  HOOK_SCOPE_ORDER,
  isHookReadOnly,
} from './configured-helpers';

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
  const t = useTranslateText();
  const sortedHooks = createMemo(() => {
    const copy = props.snapshot.hooks.map((hook, idx) => ({hook, idx}));
    copy.sort((a, b) => {
      const scopeDiff = HOOK_SCOPE_ORDER[a.hook.scope] - HOOK_SCOPE_ORDER[b.hook.scope];
      return scopeDiff !== 0 ? scopeDiff : a.idx - b.idx;
    });
    return copy.map(entry => entry.hook);
  });

  const options = createMemo<OpenDialogSelectOption<ManagedHookView>[]>(() =>
    sortedHooks().map(hook => {
      const badge = formatHookBadge(hook, t);
      const title = hook.matcher ? `${hook.event} · ${safeText(hook.matcher)}` : hook.event;
      const cleanCmd = safeText(hook.command).replace(/\s+/g, ' ').trim();
      const description = hook.handlerType === 'command' ? cleanCmd : `[${hook.handlerType}] ${cleanCmd}`;
      return {
        id: hook.id,
        value: hook,
        title,
        description,
        category: HOOK_SCOPE_CATEGORY[hook.scope],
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
        text:
          props.snapshot.disabledReason ??
          t('Hooks are paused in plan mode (read-only).', 'Hook tạm dừng trong chế độ lập kế hoạch (chỉ đọc).'),
        tone: 'warning',
      };
    }
    return undefined;
  });

  const keybinds = createMemo<readonly OpenDialogSelectKeybind<ManagedHookView>[]>(() => [
    {
      id: 'add',
      chord: 'ctrl+a',
      title: t('add', 'thêm'),
      disabled: props.busy,
      onTrigger: () => props.onOpenAdd(),
    },
    {
      id: 'test',
      chord: 'ctrl+t',
      title: t('test', 'chạy thử'),
      disabled: active => props.busy || !active,
      onTrigger: active => {
        if (active) props.onQuickTest(active.value);
      },
    },
    {
      id: 'refresh',
      chord: 'ctrl+r',
      title: t('refresh', 'làm mới'),
      disabled: props.busy,
      onTrigger: () => props.onRefresh(),
    },
  ]);

  const currentHook = createMemo(() =>
    props.currentHookId ? sortedHooks().find(h => h.id === props.currentHookId) : undefined,
  );

  return (
    <OpenDialogSelect<ManagedHookView, TTab>
      title={t('Hooks', 'Hook')}
      placeholder={t(
        'Search hooks by event, matcher, command, or scope…',
        'Tìm hook theo sự kiện, quy tắc khớp, lệnh hoặc phạm vi…',
      )}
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
      emptyText={t(
        'No hooks configured yet. Press Ctrl+A to add one, or switch to Templates to install in 1 click.',
        'Chưa có hook nào được cấu hình. Nhấn Ctrl+A để thêm hoặc mở thẻ Mẫu để cài một mẫu có sẵn.',
      )}
      noMatchText={t(
        'No matching hooks. Press Esc to clear search.',
        'Không tìm thấy hook phù hợp. Nhấn Esc để xóa bộ lọc.',
      )}
      notice={effectiveNotice()}
      detailLines={active => buildHookDetailLines(active?.value, props.snapshot, t)}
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
      selectLabel={active => (active ? t('actions', 'thao tác') : undefined)}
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
