import {createMemo, createSignal, onCleanup, onMount} from 'solid-js';
import type {McpImportSource, McpManagedServer} from '@cosmew/sdk';
import {visibleImportSources} from '../../../core/features/mcp-manager/setup';
import {useClient} from '../../contexts/client';

/** Discovery only reads user files and must never lock the manager while it runs. */
export function useMcpImportSources(configured: () => McpManagedServer[] | undefined) {
  const client = useClient();
  const [scanned, setScanned] = createSignal<McpImportSource[]>([]);
  let controller: AbortController | undefined;

  const rescan = () => {
    controller?.abort();
    const current = new AbortController();
    controller = current;
    void client
      .manageMcp({type: 'import-scan'}, current.signal)
      .then(result => {
        if (!current.signal.aborted) setScanned(visibleImportSources(result.importSources ?? []));
      })
      .catch(() => undefined);
  };

  onMount(rescan);
  onCleanup(() => controller?.abort());

  const sources = createMemo(() => {
    const names = new Set(configured()?.map(server => server.name));
    return scanned().map(source => ({
      ...source,
      candidates: source.candidates.map(candidate =>
        names.has(candidate.name) ? {...candidate, alreadyConfigured: true} : candidate,
      ),
    }));
  });

  return {sources, rescan};
}
