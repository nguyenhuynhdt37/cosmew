import {motion} from 'motion/react';
import type {PermissionModeSpec} from '@/lib/cosmew-theme';
import type {Locale} from '@/lib/site-config';
import {formatAlwaysRule, type ApprovalDecision, type PendingApproval} from '@/lib/tui/main';

interface PermissionPromptBoxProps {
  locale: Locale;
  approval: PendingApproval;
  activeMode: PermissionModeSpec;
  sandboxEnabled: boolean;
  onApproval: (action: ApprovalDecision) => void;
}

/**
 * Hộp thoại hỏi quyền theo đúng bố cục danh sách dọc của Cosmew TUI
 * (tham chiếu docs/delivery/tui-v4/ux-audit/frames/u3/permission-bash-120x40.txt).
 */
export function PermissionPromptBox({
  locale,
  approval,
  activeMode,
  sandboxEnabled,
  onApproval,
}: PermissionPromptBoxProps) {
  const isVi = locale === 'vi';
  const allowRule = formatAlwaysRule(approval);
  const title =
    approval.capability === 'bash'
      ? isVi
        ? 'Lệnh Bash'
        : 'Bash command'
      : isVi
        ? 'Áp dụng bản vá & lệnh Bash'
        : 'Apply patch & Bash command';

  const choices: Array<{action: ApprovalDecision; num: string; testId: string; label: string}> = [
    {action: 'once', num: '1', testId: 'tui-approve-once', label: isVi ? 'Có (chỉ lần này)' : 'Yes'},
    {
      action: 'session',
      num: '2',
      testId: 'tui-approve-session',
      label: isVi
        ? 'Có, và không hỏi lại cho phạm vi này trong phiên'
        : "Yes, and don't ask again for this scope during this session",
    },
    ...(approval.allowAlways !== false
      ? [
          {
            action: 'always' as const,
            num: '3',
            testId: 'tui-approve-always',
            label: isVi
              ? 'Có, và lưu quy tắc vào settings.local.json của dự án'
              : 'Yes, and save this rule in project settings.local.json',
          },
        ]
      : []),
    {action: 'deny', num: '4', testId: 'tui-approve-deny', label: isVi ? 'Không' : 'No'},
  ];

  return (
    <motion.div
      initial={{opacity: 0, y: 6}}
      animate={{opacity: 1, y: 0}}
      transition={{duration: 0.16}}
      data-testid="tui-approval-gate"
      className="border-t border-(--tui-mode)/65 bg-(--tui-panel) px-4 py-3 text-xs"
    >
      <div className="space-y-0.5 leading-relaxed">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold text-(--tui-fg)">{title}</span>
          <span className="text-[11px] text-(--tui-muted)">
            {sandboxEnabled
              ? isVi
                ? 'OS Sandbox đang bật (Seatbelt / bwrap)'
                : 'OS Sandbox active (Seatbelt / bwrap)'
              : isVi
                ? 'Sandbox đang tắt · /sandbox để bật'
                : 'Sandbox off · /sandbox to enable'}
          </span>
        </div>
        <div className="text-(--tui-accent)">{approval.command}</div>
        <div className="flex flex-wrap gap-x-4 text-[11px] text-(--tui-muted)">
          <span>Cwd: ~/workspace/api-service</span>
          <span className="truncate">Allow: {allowRule}</span>
        </div>
        <div className="text-[11px] text-(--tui-muted)">{approval.summary[locale]}</div>
      </div>

      <div className="mt-2.5 space-y-1">
        {choices.map((choice, idx) => (
          <button
            key={choice.action}
            type="button"
            data-testid={choice.testId}
            onClick={() => onApproval(choice.action)}
            className={`flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1 text-left transition-colors ${
              idx === 0
                ? 'bg-(--tui-elevated) font-medium text-(--tui-fg) hover:bg-(--tui-accent)/20'
                : choice.action === 'deny'
                  ? 'text-(--tui-muted) hover:bg-(--tui-diff-remove)/12 hover:text-(--tui-diff-remove)'
                  : 'text-(--tui-fg)/90 hover:bg-(--tui-elevated)'
            }`}
          >
            <span className={idx === 0 ? 'text-(--tui-mode)' : 'text-transparent'} aria-hidden="true">
              ❯
            </span>
            <span className="text-(--tui-muted)">{choice.num}.</span>
            <span>{choice.label}</span>
          </button>
        ))}
      </div>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-(--tui-muted)">
        <span>
          {isVi
            ? 'Phím 1–4 để chọn · Esc để huỷ · Shift+Tab đổi chế độ'
            : 'Press 1–4 to choose · Esc to cancel · Shift+Tab switch mode'}
        </span>
        <span className="text-(--tui-mode)">mode: {activeMode.label}</span>
      </div>
    </motion.div>
  );
}
