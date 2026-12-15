import {createComponent, createMemo} from 'solid-js';
import {callClient} from '../../platform/client-call';
import {useClient as useFutrynClient, useClientState} from '../../contexts/client';
import {usePicker} from '../../ui/dialog/use-picker';
import {PermissionsDialog} from './main';
import type {PermissionsDialogProps} from './types';

export function usePermissions() {
  const client = useFutrynClient();
  const state = useClientState();
  const rules = createMemo(() => {
    state.revision();
    return client.permissionRules();
  });
  const router = usePicker();
  return {
    ...router,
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
    /** Shift+Tab: default -> acceptEdits -> plan (-> bypassPermissions when launched in it). */
    cycleMode: () => callClient(client, 'cyclePermissionMode'),
    openPermissions: (props: PermissionsDialogProps = {}) =>
      router.open('permissions', () => createComponent(PermissionsDialog, props)),
  };
}
