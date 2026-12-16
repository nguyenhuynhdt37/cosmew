/** @jsxImportSource @opentui/solid */
import {createMemo} from 'solid-js';
import type {HooksManagerSnapshot, ManagedHookView} from '@cosmew/contracts';
import {useTranslateText} from '../../../contexts/ui-language';
import {OpenDialogSelect} from '../../../ui/dialog/open-dialog-select/main';
import {safeText} from '../../../ui/primitives/text-line';
import type {OpenDialogSelectOption} from '../../../ui/dialog/open-dialog-select/types';
import type {OpenDialogStatusNotice} from '../../../ui/dialog/open-dialog';
import {hookScopeLabel} from '../copy';
import type {HookActionId} from '../types';
import {buildHookDetailLines, formatHookScope, isHookReadOnly, isHookUntrusted} from '../configured-helpers';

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

/** Trình đơn hành động gọn toàn viewport mở ra khi nhấn Enter trên một hook đã cấu hình. */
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
