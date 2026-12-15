/** @jsxImportSource @opentui/solid */
import {Show, createEffect, createMemo} from 'solid-js';
import {useClient as useFutrynClient, useClientState} from '../../contexts/client';
import {useOverlay} from '../../contexts/overlay';
import {PermissionRequestDialog} from './request/main';
import {PermissionRulesDialog} from './studio/main';
import type {PermissionsDialogProps} from './types';

export function PermissionsDialog(props: PermissionsDialogProps) {
  const client = useFutrynClient();
  const state = useClientState();
  const router = useOverlay();
  const pending = createMemo(() => {
    state.revision();
    return client.listPendingPermissions();
  });
  const request = createMemo(() => pending().find(r => !props.approvalId || r.approvalId === props.approvalId));
  createEffect(() => {
    if (router.active?.id === 'permissions') {
      router.setFullScreen('permissions', !request()?.approvalId);
    }
  });
  return (
    <Show when={request()?.approvalId} keyed fallback={<PermissionRulesDialog {...props} />}>
      {_id => (
        <PermissionRequestDialog
          {...props}
          pendingCount={props.pendingCount ?? pending().length}
          request={request()!}
        />
      )}
    </Show>
  );
}

export {PermissionRequestDialog} from './request/main';
export {PermissionRulesDialog} from './studio/main';
export type {PermissionRequestDialogProps, PermissionRulesDialogProps, PermissionsDialogProps} from './types';
