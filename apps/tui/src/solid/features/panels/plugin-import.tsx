/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createSignal, onCleanup, type Accessor} from 'solid-js';
import type {PluginImportCandidate, PluginImportMarketplaceCandidate, PluginImportSource} from '@cosmew/contracts';
import {useClient} from '../../contexts/client';
import {safeText, type OpenDialogSelectOption} from '../../ui';

/** Keep scanned paths legible on narrow terminals while preserving the tail segments. */
export function shortImportPath(path: string): string {
  const clean = safeText(path);
  if (clean.length <= 44) return clean;
  const parts = clean.split('/');
  return '…/' + parts.slice(-3).join('/');
}

export function candidateKey(source: PluginImportSource, candidate: PluginImportCandidate): string {
  return `${source.id}:${candidate.id}:${candidate.sourcePath}`;
}

export function marketplaceCandidateKey(source: PluginImportSource, mkt: PluginImportMarketplaceCandidate): string {
  return `mkt:${source.id}:${mkt.name}`;
}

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

export type PluginImportEntry =
  | {kind: 'candidate'; key: string; source: PluginImportSource; candidate: PluginImportCandidate}
  | {kind: 'marketplace'; key: string; source: PluginImportSource; marketplace: PluginImportMarketplaceCandidate};

export function buildImportDetailLines(entry: PluginImportEntry): readonly string[] {
  if (entry.kind === 'candidate') {
    const c = entry.candidate;
    const desc = safeText(c.description || c.origin || c.name);
    const metaParts = [
      `From ${safeText(entry.source.label)}`,
      shortImportPath(c.sourcePath),
      c.version ? `v${safeText(c.version)}` : '',
      c.format ? `[${c.format}]` : '',
    ].filter(Boolean);
    const securityLine = c.alreadyInstalled
      ? 'Already installed in Cosmew · Press Enter to open Plugin Actions.'
      : c.hasExecutables
        ? 'SHA-256 security: imported executables stay paused (untrusted) until you explicitly approve.'
        : 'Press Enter to import 1-click into Cosmew (executables always require SHA-256 approval).';
    return [desc, metaParts.join(' · '), securityLine];
  }
  const m = entry.marketplace;
  return [
    `Marketplace catalog discovered in ${safeText(entry.source.label)}`,
    `Source: ${safeText(m.source)}`,
    m.alreadyRegistered
      ? 'Already registered · Press Enter to browse its catalog.'
      : 'Press Enter to register this marketplace in Cosmew.',
  ];
}

export function buildPluginImportOptions(opts: {
  sources: readonly PluginImportSource[];
  importingKey?: string | null;
}): {
  options: OpenDialogSelectOption<string>[];
  byKey: Map<string, PluginImportEntry>;
} {
  const byKey = new Map<string, PluginImportEntry>();
  const options: OpenDialogSelectOption<string>[] = [];

  for (const source of opts.sources) {
    const category = safeText(source.label);

    for (const candidate of source.candidates) {
      const key = candidateKey(source, candidate);
      const entry: PluginImportEntry = {kind: 'candidate', key, source, candidate};
      byKey.set(key, entry);
      const importing = opts.importingKey === key;
      const versionPrefix = candidate.version ? `v${safeText(candidate.version)} · ` : '';
      const descBody = safeText(candidate.description || candidate.origin || shortImportPath(candidate.sourcePath));
      const footer = importing
        ? 'Importing …'
        : candidate.alreadyInstalled
          ? 'Already installed'
          : candidate.hasExecutables
            ? 'Available · SHA-256'
            : 'Available';
      const footerTone = importing
        ? 'accent'
        : candidate.alreadyInstalled
          ? 'success'
          : candidate.hasExecutables
            ? 'warning'
            : undefined;

      options.push({
        id: `import:cand:${key}`,
        value: key,
        title: candidate.name,
        description: `${versionPrefix}${descBody}`,
        category,
        footer,
        footerTone,
        current: candidate.alreadyInstalled,
        searchText: [
          candidate.id,
          candidate.name,
          candidate.description,
          candidate.origin,
          candidate.marketplace ?? '',
          source.label,
          source.id,
        ]
          .filter(Boolean)
          .join(' '),
        detail: buildImportDetailLines(entry),
      });
    }

    for (const marketplace of source.marketplaces ?? []) {
      const key = marketplaceCandidateKey(source, marketplace);
      const entry: PluginImportEntry = {kind: 'marketplace', key, source, marketplace};
      byKey.set(key, entry);
      const importing = opts.importingKey === key;
      options.push({
        id: `import:mkt:${key}`,
        value: key,
        title: `Marketplace: ${marketplace.name}`,
        description: safeText(marketplace.source),
        category,
        footer: importing ? 'Registering …' : marketplace.alreadyRegistered ? 'Already installed' : 'Available',
        footerTone: importing ? 'accent' : marketplace.alreadyRegistered ? 'success' : undefined,
        current: marketplace.alreadyRegistered,
        searchText: `${marketplace.name} ${marketplace.source} marketplace ${source.label}`,
        detail: buildImportDetailLines(entry),
      });
    }
  }

  return {options, byKey};
}
