import {createEffect, createMemo, createSignal, onCleanup, type Accessor} from 'solid-js';
import type {PluginImportSource} from '@cosmew/contracts';
import {useClient} from '../../../contexts/client';

export function usePluginImportSources(options: {
  supported: Accessor<boolean>;
  installedIds: Accessor<ReadonlySet<string>>;
  registeredMarketplaces: Accessor<ReadonlySet<string>>;
}) {
  const client = useClient();
  const [scanned, setScanned] = createSignal<PluginImportSource[]>([]);
  const [scanning, setScanning] = createSignal(false);
  const [scannedOnce, setScannedOnce] = createSignal(false);
  let controller: AbortController | undefined;
  let initialTriggered = false;

  const rescan = () => {
    if (!options.supported()) return;
    controller?.abort();
    const current = new AbortController();
    controller = current;
    setScanning(true);
    void client
      .managePlugin({type: 'import-scan'}, current.signal)
      .then(result => {
        if (current.signal.aborted) return;
        setScanned(result.importSources ?? []);
        setScannedOnce(true);
      })
      .catch(() => {
        if (current.signal.aborted) return;
        setScannedOnce(true);
      })
      .finally(() => {
        if (!current.signal.aborted) setScanning(false);
      });
  };

  createEffect(() => {
    if (options.supported() && !initialTriggered) {
      initialTriggered = true;
      rescan();
    }
  });

  onCleanup(() => controller?.abort());

  const sources = createMemo<PluginImportSource[]>(() => {
    const installed = options.installedIds();
    const markets = options.registeredMarketplaces();
    return scanned().map(source => ({
      ...source,
      candidates: source.candidates.map(candidate => {
        const qualified = candidate.marketplace ? `${candidate.name}@${candidate.marketplace}` : '';
        const isInstalled =
          candidate.alreadyInstalled ||
          installed.has(candidate.id) ||
          (candidate.installSpec ? installed.has(candidate.installSpec) : false) ||
          (qualified ? installed.has(qualified) : false) ||
          installed.has(candidate.name);
        return isInstalled === candidate.alreadyInstalled ? candidate : {...candidate, alreadyInstalled: isInstalled};
      }),
      marketplaces: source.marketplaces?.map(mkt => {
        const isRegistered = mkt.alreadyRegistered || markets.has(mkt.name);
        return isRegistered === mkt.alreadyRegistered ? mkt : {...mkt, alreadyRegistered: isRegistered};
      }),
    }));
  });

  const visibleSources = createMemo(() =>
    sources().filter(s => s.candidates.length > 0 || (s.marketplaces?.length ?? 0) > 0 || s.problems.length > 0),
  );

  const newPluginCount = createMemo(() =>
    sources().reduce((sum, src) => sum + src.candidates.filter(c => !c.alreadyInstalled).length, 0),
  );

  const newMarketplaceCount = createMemo(() =>
    sources().reduce((sum, src) => sum + (src.marketplaces ?? []).filter(m => !m.alreadyRegistered).length, 0),
  );

  return {
    sources: visibleSources,
    allSources: sources,
    scanning,
    scannedOnce,
    newPluginCount,
    newMarketplaceCount,
    rescan,
  };
}
