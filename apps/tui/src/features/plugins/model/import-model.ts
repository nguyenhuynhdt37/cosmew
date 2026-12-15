import type {PluginImportCandidate, PluginImportMarketplaceCandidate, PluginImportSource} from '@cosmew/contracts';
import {englishPluginText, type PluginTranslate} from '../presentation';
import {safeText} from '../../../ui/primitives/text-line';
import type {OpenDialogSelectOption} from '../../../ui/dialog/open-dialog-select/types';
import type {PluginImportEntry} from '../types';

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

export function buildImportDetailLines(
  entry: PluginImportEntry,
  translate: PluginTranslate = englishPluginText,
): readonly string[] {
  if (entry.kind === 'candidate') {
    const c = entry.candidate;
    const desc = safeText(c.description || c.origin || c.name);
    const metaParts = [
      translate(`From ${safeText(entry.source.label)}`, `Từ ${safeText(entry.source.label)}`),
      shortImportPath(c.sourcePath),
      c.version ? `v${safeText(c.version)}` : '',
      c.format ? `[${c.format}]` : '',
    ].filter(Boolean);
    const securityLine = c.alreadyInstalled
      ? translate(
          'Already installed in Cosmew · Press Enter to open Plugin Actions.',
          'Đã cài trong Cosmew. Nhấn Enter để mở thao tác plugin.',
        )
      : c.hasExecutables
        ? translate(
            'SHA-256 security: imported executables stay paused (untrusted) until you explicitly approve.',
            'Mã nhập vào có thể thực thi vẫn tạm dừng cho đến khi bạn phê duyệt mã SHA-256.',
          )
        : translate(
            'Press Enter to import 1-click into Cosmew (executables always require SHA-256 approval).',
            'Nhấn Enter để nhập vào Cosmew. Mã có thể thực thi luôn cần phê duyệt SHA-256.',
          );
    return [desc, metaParts.join(' · '), securityLine];
  }
  const m = entry.marketplace;
  return [
    translate(
      `Marketplace catalog discovered in ${safeText(entry.source.label)}`,
      `Tìm thấy kho plugin trong ${safeText(entry.source.label)}`,
    ),
    translate(`Source: ${safeText(m.source)}`, `Nguồn: ${safeText(m.source)}`),
    m.alreadyRegistered
      ? translate(
          'Already registered · Press Enter to browse its catalog.',
          'Đã đăng ký. Nhấn Enter để duyệt danh mục.',
        )
      : translate(
          'Press Enter to register this marketplace in Cosmew.',
          'Nhấn Enter để đăng ký kho plugin này trong Cosmew.',
        ),
  ];
}

export function buildPluginImportOptions(opts: {
  sources: readonly PluginImportSource[];
  importingKey?: string | null;
  translate?: PluginTranslate;
}): {
  options: OpenDialogSelectOption<string>[];
  byKey: Map<string, PluginImportEntry>;
} {
  const translate = opts.translate ?? englishPluginText;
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
        ? translate('Importing …', 'Đang nhập…')
        : candidate.alreadyInstalled
          ? translate('Already installed', 'Đã cài')
          : candidate.hasExecutables
            ? translate('Available · SHA-256', 'Có thể nhập · SHA-256')
            : translate('Available', 'Có thể nhập');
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
        detail: buildImportDetailLines(entry, translate),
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
        title: translate(`Marketplace: ${marketplace.name}`, `Kho plugin: ${marketplace.name}`),
        description: safeText(marketplace.source),
        category,
        footer: importing
          ? translate('Registering …', 'Đang đăng ký…')
          : marketplace.alreadyRegistered
            ? translate('Already installed', 'Đã cài')
            : translate('Available', 'Có thể nhập'),
        footerTone: importing ? 'accent' : marketplace.alreadyRegistered ? 'success' : undefined,
        current: marketplace.alreadyRegistered,
        searchText: `${marketplace.name} ${marketplace.source} marketplace ${source.label}`,
        detail: buildImportDetailLines(entry, translate),
      });
    }
  }

  return {options, byKey};
}
