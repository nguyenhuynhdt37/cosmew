/** @jsxImportSource @opentui/solid */
import {englishHookText, type HookText, hookScopeLabel} from './copy';
import {useTranslateText} from '../../contexts/ui-language';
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

export function formatHookTargetLabel(handlerType: HookHandlerType, t: HookText = englishHookText): string {
  switch (handlerType) {
    case 'http':
      return 'URL';
    case 'prompt':
      return t('Prompt', 'Lời nhắc');
    case 'agent':
      return t('Agent prompt', 'Lời nhắc cho agent');
    case 'mcp_tool':
      return t('MCP tool', 'Công cụ MCP');
    case 'command':
      return t('Command', 'Lệnh');
  }
}

export function formatHookScope(hook: ManagedHookView, t: HookText = englishHookText): string {
  if (hook.scope === 'plugin') {
    const base = hook.pluginId ? `plugin:${safeText(hook.pluginId)}` : 'plugin';
    return hook.filePath ? `${base} (${shortHookPath(hook.filePath)})` : base;
  }
  if (hook.filePath) {
    return `${hookScopeLabel(hook.scope, t)} (${shortHookPath(hook.filePath)})`;
  }
  const path =
    hook.scope === 'user'
      ? '~/.cosmew/settings.json'
      : hook.scope === 'project'
        ? '.cosmew/settings.json'
        : '.cosmew/settings.local.json';
  return `${hookScopeLabel(hook.scope, t)} (${path})`;
}

export function formatHookFlags(hook: ManagedHookView): string {
  const flags = new Set<string>(hook.flags);
  if (hook.async) flags.add('async');
  if (hook.onFailure === 'block') flags.add('onFailure: block');
  if (!hook.enabled) flags.add('disabled');
  return [...flags].join(' · ');
}

export function formatHookBadge(
  hook: ManagedHookView,
  t: HookText = englishHookText,
): {label: string; tone: UiThemeToken} {
  switch (hook.status) {
    case 'untrusted':
      return {label: t('Untrusted repo ⚠', 'Kho mã chưa được tin cậy ⚠'), tone: 'warning'};
    case 'plugin-untrusted':
      return {label: t('Plugin · Untrusted ⚠', 'Plugin · Chưa được tin cậy ⚠'), tone: 'warning'};
    case 'plugin-active':
      return {label: 'Plugin', tone: 'accent'};
    case 'plugin-disabled':
      return {label: t('Plugin · Disabled ○', 'Plugin · Đã tắt ○'), tone: 'dim'};
    case 'disabled':
      return {label: t('Disabled ○', 'Đã tắt ○'), tone: 'dim'};
    case 'active':
      return {label: t('Enabled ✓', 'Đã bật ✓'), tone: 'success'};
  }
}

export function buildHookDetailLines(
  hook: ManagedHookView | undefined,
  snapshot: HooksManagerSnapshot,
  t: HookText = englishHookText,
): readonly string[] {
  if (!hook) {
    const lines: string[] = [];
    if (!snapshot.enabled) {
      lines.push(
        snapshot.disabledReason ??
          t('Hooks are paused in plan mode (read-only).', 'Hook tạm dừng trong chế độ lập kế hoạch (chỉ đọc).'),
      );
    }
    if (snapshot.untrustedRepoCount > 0) {
      lines.push(
        t(
          `${snapshot.untrustedRepoCount} untrusted repository hook${snapshot.untrustedRepoCount === 1 ? '' : 's'} — review in /permissions.`,
          `${snapshot.untrustedRepoCount} hook từ kho mã chưa được tin cậy. Xem trong /permissions.`,
        ),
      );
    }
    if (snapshot.untrustedPluginCount > 0) {
      lines.push(
        t(
          `${snapshot.untrustedPluginCount} untrusted plugin hook${snapshot.untrustedPluginCount === 1 ? '' : 's'} — review in /plugin.`,
          `${snapshot.untrustedPluginCount} hook từ plugin chưa được tin cậy. Xem trong /plugin.`,
        ),
      );
    }
    if (lines.length === 0) {
      lines.push(
        t(
          'Press Ctrl+A to add a hook or paste JSON, or switch to Templates for 14 ready-to-use hooks.',
          'Nhấn Ctrl+A để thêm hook hoặc dán JSON. Thẻ Mẫu có 14 hook dùng ngay.',
        ),
      );
    }
    return lines.slice(0, 3);
  }

  const lines: string[] = [];
  const targetLabel = formatHookTargetLabel(hook.handlerType, t);
  lines.push(`${targetLabel}: ${safeText(hook.command)}`);

  const flags = formatHookFlags(hook);
  const readOnlyTag =
    hook.status === 'untrusted'
      ? t('Untrusted repo hook (read-only)', 'Hook từ kho mã chưa được tin cậy (chỉ đọc)')
      : hook.status === 'plugin-untrusted'
        ? t('Untrusted plugin hook (read-only)', 'Hook từ plugin chưa được tin cậy (chỉ đọc)')
        : hook.scope === 'plugin'
          ? t('Plugin hook (read-only)', 'Hook từ plugin (chỉ đọc)')
          : '';
  const metaParts = [
    t(
      `Matcher: ${hook.matcher ? safeText(hook.matcher) : 'all'}`,
      `Quy tắc khớp: ${hook.matcher ? safeText(hook.matcher) : 'tất cả'}`,
    ),
    t(`Scope: ${formatHookScope(hook, t)}`, `Phạm vi: ${formatHookScope(hook, t)}`),
    `${Math.max(1, Math.round(hook.timeoutMs / 1000))}s`,
    ...(readOnlyTag ? [readOnlyTag] : []),
    ...(flags ? [flags] : []),
    ...(hook.statusMessage ? [`"${safeText(hook.statusMessage)}"`] : []),
  ];
  lines.push(metaParts.join(' · '));

  if (hook.diagnostic) {
    lines.push(`⚠ ${safeText(hook.diagnostic)}`);
  } else if (hook.status === 'untrusted') {
    lines.push(
      t(
        '⚠ Untrusted repo hook (read-only) — approve SHA-256 hash in /permissions to activate.',
        '⚠ Hook từ kho mã chưa được tin cậy (chỉ đọc). Duyệt mã băm SHA-256 trong /permissions để kích hoạt.',
      ),
    );
  } else if (hook.status === 'plugin-untrusted') {
    lines.push(
      t(
        '⚠ Untrusted plugin hook (read-only) — approve SHA-256 trust in /plugin.',
        '⚠ Hook từ plugin chưa được tin cậy (chỉ đọc). Xác nhận mã băm SHA-256 trong /plugin.',
      ),
    );
  } else if (hook.scope === 'plugin') {
    lines.push(
      t(
        'Plugin hook (read-only) — manage enablement and trust in /plugin.',
        'Hook từ plugin (chỉ đọc). Quản lý việc bật và cấp độ tin cậy trong /plugin.',
      ),
    );
  } else if (!snapshot.enabled) {
    lines.push(
      `⚠ ${safeText(snapshot.disabledReason ?? t('Hooks are paused in plan mode (read-only).', 'Hook tạm dừng trong chế độ lập kế hoạch (chỉ đọc).'))}`,
    );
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
  const t = useTranslateText();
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
      const badge = formatHookBadge(hook, t);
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
  const t = useTranslateText();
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
        title: t('Dry-run Test', 'Chạy thử mô phỏng'),
        category: t('Test & Verify', 'Chạy thử và kiểm tra'),
        description: t(
          'Validate definition & matcher safely without running commands',
          'Kiểm tra cấu hình và quy tắc khớp mà không thực thi lệnh',
        ),
        footer: t('Safe', 'An toàn'),
        footerTone: 'success',
        disabled: props.busy,
      },
      {
        id: 'live-test',
        value: 'live-test',
        title: t('Live Test (Sandboxed)', 'Chạy thử trong sandbox'),
        category: t('Test & Verify', 'Chạy thử và kiểm tra'),
        description: planPaused()
          ? t('Disabled while hooks are paused in plan mode', 'Hook tạm dừng trong chế độ lập kế hoạch')
          : untrusted()
            ? t('Approve SHA-256 trust before executing live test', 'Duyệt mã băm SHA-256 trước khi chạy thử')
            : t(
                'Run in OS sandbox and inspect exit code, decision & redacted output',
                'Chạy trong sandbox của hệ điều hành để xem mã thoát, quyết định và đầu ra đã che dữ liệu nhạy cảm',
              ),
        footer: planPaused()
          ? t('Plan mode', 'Chế độ lập kế hoạch')
          : untrusted()
            ? t('Untrusted ⚠', 'Chưa được tin cậy ⚠')
            : t('Sandboxed', 'Trong sandbox'),
        footerTone: 'warning',
        disabled: liveDisabled(),
      },
      {
        id: 'validate',
        value: 'validate',
        title: t('Validate Hook', 'Kiểm tra hook'),
        category: t('Test & Verify', 'Chạy thử và kiểm tra'),
        description: t('Run host schema & policy checks on this hook', 'Kiểm tra cấu trúc và quy tắc áp dụng cho hook'),
        footer: t('Check', 'Kiểm tra'),
        footerTone: 'path',
        disabled: props.busy,
      },
    ];

    if (!readOnly()) {
      items.push(
        {
          id: 'edit',
          value: 'edit',
          title: t('Edit Hook', 'Sửa hook'),
          category: t('Manage', 'Quản lý'),
          description: t(
            'Modify event, matcher, handler, timeout, or scope',
            'Đổi sự kiện, quy tắc khớp, bộ xử lý, thời hạn hoặc phạm vi',
          ),
          footer: t('Builder →', 'Trình tạo →'),
          footerTone: 'accent',
          disabled: props.busy,
        },
        {
          id: 'toggle',
          value: 'toggle',
          title: hook.enabled ? t('Disable Hook', 'Tắt hook') : t('Enable Hook', 'Bật hook'),
          category: t('Manage', 'Quản lý'),
          description: hook.enabled
            ? t('Keep hook in settings without executing it', 'Giữ hook trong cấu hình ở trạng thái tắt')
            : t('Re-enable this hook for matching events', 'Bật lại hook cho các sự kiện phù hợp'),
          footer: hook.enabled ? t('Disable', 'Tắt') : t('Enable', 'Bật'),
          footerTone: hook.enabled ? 'warning' : 'success',
          disabled: props.busy,
        },
        {
          id: 'remove',
          value: 'remove',
          title: t('Remove Hook', 'Xóa hook'),
          category: t('Manage', 'Quản lý'),
          description: t(
            `Delete from ${hook.scope} settings (asks confirmation)`,
            `Xóa khỏi cài đặt ${hookScopeLabel(hook.scope, t)} (cần xác nhận)`,
          ),
          footer: t('Delete', 'Xóa'),
          footerTone: 'error',
          disabled: props.busy,
        },
      );
    }

    if (hook.status === 'untrusted') {
      items.push({
        id: 'open-permissions',
        value: 'open-permissions',
        title: t('Open /permissions', 'Mở /permissions'),
        category: t('Trust & Security', 'Tin cậy và bảo mật'),
        description: t(
          'Review and approve repository settings SHA-256 trust',
          'Xem và duyệt mã băm SHA-256 của cài đặt kho mã',
        ),
        footer: t('Untrusted ⚠', 'Chưa được tin cậy ⚠'),
        footerTone: 'warning',
        disabled: props.busy,
      });
    }

    if (hook.scope === 'plugin') {
      items.push({
        id: 'open-plugins',
        value: 'open-plugins',
        title: t('Open /plugin', 'Mở /plugin'),
        category: t('Trust & Security', 'Tin cậy và bảo mật'),
        description: t(
          'Manage plugin enablement and SHA-256 trust in /plugin',
          'Quản lý việc bật plugin và duyệt mã băm SHA-256 trong /plugin',
        ),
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
      title={t(`Hook Actions · ${title()}`, `Thao tác với hook · ${title()}`)}
      subtitle={formatHookScope(props.hook, t)}
      filterable={false}
      options={options()}
      notice={props.notice}
      detailLines={() => buildHookDetailLines(props.hook, props.snapshot, t)}
      selectLabel={t('run', 'chạy')}
      closeLabel={t('esc back', 'esc quay lại')}
      onSelect={handleSelect}
      width={props.width}
      embedded={props.embedded}
      isActive={props.isActive}
      onClose={props.onBack}
    />
  );
}
