import {createMemo, createSignal, onCleanup, onMount} from 'solid-js';
import type {McpImportSource, McpManagedServer} from '@cosmew/sdk';
import {visibleImportSources} from '../../../core/features/mcp-manager/setup';
import {useClient} from '../../contexts/client';

/** Discovery only reads user files and must never lock the manager while it runs. */
export function useMcpImportSources(configured: () => McpManagedServer[] | undefined) {
  const client = useClient();
  const [scanned, setScanned] = createSignal<McpImportSource[]>([]);
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  onMount(() => {
    void client
      .manageMcp({type: 'import-scan'}, controller.signal)
      .then(result => {
        if (!controller.signal.aborted) setScanned(visibleImportSources(result.importSources ?? []));
      })
      .catch(() => undefined);
  });
  return createMemo(() => {
    const names = new Set(configured()?.map(server => server.name));
    return scanned().map(source => ({
      ...source,
      candidates: source.candidates.map(candidate =>
        names.has(candidate.name) ? {...candidate, alreadyConfigured: true} : candidate,
      ),
    }));
  });
}
