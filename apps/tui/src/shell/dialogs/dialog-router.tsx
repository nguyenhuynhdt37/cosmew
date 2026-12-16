/** @jsxImportSource @opentui/solid */
import {createEffect, createSignal, onCleanup} from 'solid-js';
import type {JSX} from '@opentui/solid';
import type {PermissionPromptRequest} from '@cosmew/contracts';
import {useClientEvents, useClientState} from '../../contexts/client';
import {useOverlay} from '../../contexts/overlay';
import {PermissionRequestDialog} from '../../features/permissions/main';
import {QuestionRequestDialog} from '../../features/question/main';
import {PlanApprovalDialog} from '../../features/plan-approval/main';
import type {SettingsSection} from '../../features/settings/logic';
import {callClient} from '../../platform/client-call';
import {createFeatureDialogOpener, type FeatureDialogsOptions} from './dialog-routes';

export type {FeatureDialogsOptions} from './dialog-routes';

/** Chỉ là adapter ghép nối: mọi thao tác thay đổi trạng thái vẫn nằm ở SDK client. */
export function useFeatureDialogs(options: FeatureDialogsOptions) {
  const state = useClientState();
  const client = state.client;
  const overlay = useOverlay();
  const [interaction, refresh] = createSignal(0);
  useClientEvents({interaction: () => refresh(value => value + 1), plan: () => refresh(value => value + 1)});
  const [section, setSection] = createSignal<SettingsSection>('General');
  let skillOverrides: Parameters<typeof client.saveSkillOverrides>[0] = {};
  const flushSkillOverrides = async (): Promise<boolean> => {
    if (!Object.keys(skillOverrides).length) return true;
    try {
      await callClient(client, 'saveSkillOverrides', skillOverrides);
      skillOverrides = {};
      return true;
    } catch {
      options.notice('Could not save skill visibility.');
      return false;
    }
  };

  const open = createFeatureDialogOpener({
    client,
    overlay,
    options,
    section,
    setSection,
    resetSkillOverrides: () => {
      skillOverrides = {};
    },
    setSkillOverrides: changes => {
      skillOverrides = changes;
    },
    flushSkillOverrides,
  });

  const modal = (id: string | undefined) => !!id && /^(permission|question|plan):/.test(id);
  let pinnedApprovalId: string | undefined;
  const nextWaitingPermission = (waiting: readonly PermissionPromptRequest[]) => {
    // Chọn prompt đang chờ cũ nhất (FIFO): SDK sắp xếp mới nhất trước khi timestamp khác nhau,
    // và giữ thứ tự chèn (`waiting[0]` cũ nhất) khi timestamp trùng trong cùng mili-giây.
    let oldest = waiting[0];
    if (!oldest) return undefined;
    let oldestAt = Date.parse(oldest.createdAt);
    for (let i = 1; i < waiting.length; i++) {
      const candidate = waiting[i]!;
      const candidateAt = Date.parse(candidate.createdAt);
      if (Number.isFinite(candidateAt) && (!Number.isFinite(oldestAt) || candidateAt < oldestAt)) {
        oldest = candidate;
        oldestAt = candidateAt;
      }
    }
    return oldest;
  };
  const reconcile = () => {
    if (!options.ready()) return;
    const active = overlay.active;
    const waiting = client.listPendingPermissions();
    const activePermission = waiting.find(request => active?.id === `permission:${request.approvalId}`);
    const pinnedPermission = pinnedApprovalId
      ? waiting.find(request => request.approvalId === pinnedApprovalId)
      : undefined;
    const permission = activePermission ?? pinnedPermission ?? nextWaitingPermission(waiting);
    pinnedApprovalId = permission?.approvalId;
    const pendingQuestions = client.listPendingQuestions();
    const question = pendingQuestions[0];
    const proposal = client.pendingPlanApproval();
    const present = (id: string, content: () => JSX.Element) => {
      if (active?.id === id) return;
      if (!active) overlay.open(id, content);
      else if (!modal(active.id)) overlay.push(id, content);
      else overlay.replace(id, content);
    };
    if (permission)
      present(`permission:${permission.approvalId}`, () => (
        <PermissionRequestDialog
          width={options.width()}
          request={permission}
          pendingCount={waiting.length}
          dismissOnUnmount={!options.detachOnExit}
          onDenied={async reason => {
            if (!reason.trim()) return;
            try {
              const result = await callClient(client, 'submitWhileBusy', `Permission denied. User feedback: ${reason}`);
              options.notice(
                result.disposition === 'rejected'
                  ? 'Denial feedback was not accepted; resend after the turn.'
                  : 'Denial feedback accepted.',
              );
            } catch {
              options.notice('Denial feedback could not be delivered.');
            }
          }}
        />
      ));
    else if (question)
      present(`question:${question.questionId}`, () => (
        <QuestionRequestDialog
          width={options.width()}
          request={question}
          pendingCount={pendingQuestions.length}
          dismissOnUnmount={!options.detachOnExit}
        />
      ));
    else if (proposal)
      present(`plan:${proposal.id}`, () => (
        <PlanApprovalDialog
          width={options.width()}
          onCancel={options.cancelTurn}
          onEdit={options.edit}
          editorLabel={options.editorLabel}
        />
      ));
    else if (modal(active?.id)) overlay.close();
  };
  // Sự kiện SDK phát đồng bộ. Đối soát lại sau khi handler trả lời hiện tại đã
  // đóng view của nó, để lần đóng thứ hai không nuốt mất panel vừa khôi phục.
  let scheduled = false;
  let mounted = true;
  onCleanup(() => {
    mounted = false;
  });
  createEffect(() => {
    interaction();
    state.revision();
    overlay.active;
    options.ready();
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (mounted) reconcile();
    });
  });
  const close = async () => {
    const id = overlay.active?.id;
    if ((id === 'skills' || id === 'extensions') && !(await flushSkillOverrides())) {
      return;
    }
    if (id?.startsWith('plan:')) options.cancelTurn();
    if (id?.startsWith('permission:')) {
      const closingId = id.slice('permission:'.length);
      if (pinnedApprovalId === closingId) pinnedApprovalId = undefined;
      if (options.detachOnExit) await callClient(client, 'dismissPermissionDialog', closingId).catch(() => {});
    }
    if (options.detachOnExit && id?.startsWith('question:'))
      await callClient(client, 'dismissQuestion', id.slice('question:'.length)).catch(() => {});
    if (overlay.active?.id !== id) return;
    overlay.close();
  };
  return {open, close};
}
