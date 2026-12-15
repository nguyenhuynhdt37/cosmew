import type {AcpRuntime, AcpSession} from '../types';
import {requestPlanApproval, requestUserQuestion} from './plan-question';
import {requestToolPermission} from './tool-permission';
import {startWorkspaceConsent} from './workspace-consent';

export {startWorkspaceConsent};

export function attachObservers(runtime: AcpRuntime, opened: AcpSession): void {
  const {client} = opened;
  const seenPlans = new Set<string>();
  const trackTask = (task: Promise<void>) => {
    const turn = opened.turn;
    const tracked = task.finally(() => {
      runtime.permissionTasks.delete(tracked);
      turn?.approvals.delete(tracked);
    });
    runtime.permissionTasks.add(tracked);
    turn?.approvals.add(tracked);
  };

  opened.stopObserving = client.onInteractionEvent(event => {
    const turn = opened.turn;
    if (event.type === 'permission.requested') {
      turn?.updates.flush();
      trackTask(
        requestToolPermission(runtime, opened, event.request, turn?.controller.signal).catch(() => {
          try {
            client.dismissPermissionDialog(event.request.approvalId);
          } catch {}
        }),
      );
    } else if (event.type === 'question.asked') {
      turn?.updates.flush();
      trackTask(
        requestUserQuestion(runtime, opened, event.request, turn?.controller.signal).catch(() => {
          try {
            client.dismissQuestion(event.request.questionId);
          } catch {}
        }),
      );
    }
  });

  opened.stopPlanObserving = client.onPlanProposed(proposal => {
    if (proposal.status !== 'proposed') return;
    const key = `${proposal.id}:${proposal.revision ?? 1}`;
    if (seenPlans.has(key)) return;
    seenPlans.add(key);
    const turn = opened.turn;
    turn?.updates.flush();
    trackTask(
      requestPlanApproval(runtime, opened, proposal, turn?.controller.signal).catch(() => {
        try {
          if (client.pendingPlanApproval()?.id === proposal.id) {
            client.resolvePlanApproval({feedback: 'Plan review could not be completed.'});
          }
        } catch {}
      }),
    );
  });
}
