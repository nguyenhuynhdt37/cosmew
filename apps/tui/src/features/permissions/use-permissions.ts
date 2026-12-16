import {createComponent, createMemo} from 'solid-js';
import {callClient} from '../../platform/client-call';
import {useClient, useClientState} from '../../contexts/client';
import {useOverlay, type OverlayContent} from '../../contexts/overlay';
import {PermissionsDialog} from './main';
import type {PermissionsDialogProps} from './types';

export function usePermissions() {
  const client = useClient();
  const state = useClientState();
  const rules = createMemo(() => {
    state.revision();
    return client.permissionRules();
  });
  const router = useOverlay();
  return {
    open: (id: string, content: OverlayContent) => router.open(id, content),
    close: () => router.close(),
    get pending() {
      state.revision();
      return client.listPendingPermissions();
    },
    get rules() {
      return rules();
    },
    get mode() {
      state.revision();
      return client.permissionMode();
    },
    /** Shift+Tab: default -> acceptEdits -> plan (-> bypassPermissions khi khởi chạy ở chế độ này). */
    cycleMode: () => callClient(client, 'cyclePermissionMode'),
    openPermissions: (props: PermissionsDialogProps = {}) =>
      router.open('permissions', () => createComponent(PermissionsDialog, props)),
  };
}
