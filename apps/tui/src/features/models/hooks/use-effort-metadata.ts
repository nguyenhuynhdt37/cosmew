import {createEffect, createMemo, createSignal, onCleanup, type Accessor} from 'solid-js';
import type {ModelInfo} from '@cosmew/contracts';
import {useClient} from '../../../contexts/client';

export function useEffortMetadata(
  accountId: Accessor<string | undefined>,
  modelId: Accessor<string | undefined>,
  model: Accessor<ModelInfo | undefined>,
) {
  const client = useClient();
  const [loading, setLoading] = createSignal(false);
  const targetAccount = createMemo(accountId);
  const targetModelId = createMemo(modelId);
  const needsMetadata = createMemo(() => {
    const target = model();
    return !!target && !target.reasoningEfforts?.length && target.capabilities.reasoning !== 'unsupported';
  });
  createEffect(() => {
    const account = targetAccount();
    const id = targetModelId();
    setLoading(false);
    if (!account || !id || !needsMetadata()) return;

    let active = true;
    const timer = setTimeout(() => {
      const pending = client.refreshModelMetadata({accountId: account, modelId: id});
      setLoading(!!pending);
      void pending
        ?.catch(() => {})
        .finally(() => {
          if (active) setLoading(false);
        });
    }, 120);
    onCleanup(() => {
      active = false;
      clearTimeout(timer);
    });
  });
  return loading;
}
