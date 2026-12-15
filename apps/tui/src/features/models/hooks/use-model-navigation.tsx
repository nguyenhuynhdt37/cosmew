/** @jsxImportSource @opentui/solid */
import type {JSX} from 'solid-js';
import type {Selection} from '@cosmew/contracts';
import {useOverlay} from '../../../contexts/overlay';
import {ConnectDialog} from '../../connect/main';
import {MODEL_QUERY_RESTORE_FLAG, MODEL_QUERY_STATE_KEY} from '../list-model';
import type {ModelsNavigationHooks} from '../model-actions';
import type {ModelsDialogProps} from '../types';

export function useModelNavigation(
  props: ModelsDialogProps,
  renderModelsDialog: (overrides: Partial<ModelsDialogProps>) => JSX.Element,
): ModelsNavigationHooks {
  const router = useOverlay();

  const openAfterLogin = (selection?: Partial<Selection> & {accountId: string}) =>
    router.open('models', () => renderModelsDialog({afterLogin: selection}));

  return {
    openConnectForNew: () => {
      router.push('connect', () => (
        <ConnectDialog
          {...props}
          onChanged={props.onChanged}
          onOpenModels={id => {
            router.selections.delete(MODEL_QUERY_STATE_KEY);
            router.selections.delete(MODEL_QUERY_RESTORE_FLAG);
            router.open('models', () => renderModelsDialog({accountId: id, onChanged: props.onChanged}));
          }}
          onCancel={() => {
            router.selections.set(MODEL_QUERY_RESTORE_FLAG, '1');
            router.close();
          }}
          onConnected={(connectedAccountId, modelId) => {
            router.selections.delete(MODEL_QUERY_STATE_KEY);
            router.selections.delete(MODEL_QUERY_RESTORE_FLAG);
            openAfterLogin({accountId: connectedAccountId, modelId});
          }}
        />
      ));
    },
    openConnectForDisconnected: (providerId, modelId) => {
      router.open('connect', () => (
        <ConnectDialog
          {...props}
          initialProviderId={providerId}
          pendingModelId={modelId}
          onChanged={props.onChanged}
          onOpenModels={id =>
            router.open('models', () => renderModelsDialog({accountId: id, onChanged: props.onChanged}))
          }
          onCancel={() => openAfterLogin()}
          onConnected={(connectedAccountId, connectedModelId) =>
            openAfterLogin({accountId: connectedAccountId, modelId: connectedModelId})
          }
        />
      ));
    },
  };
}
