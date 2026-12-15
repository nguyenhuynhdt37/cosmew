import type {PluginMarketplaceView} from '@cosmew/contracts';
import {englishPluginText, type PluginTranslate} from '../presentation';
import {safeText} from '../../../ui/primitives/text-layout';
import type {OpenDialogSelectOption} from '../../../ui/dialog/open-dialog-select/types';
import {OFFICIAL_CLAUDE_MARKETPLACE, type MarketplaceListEntry} from '../types';

export function countInstalledInMarketplace(mkt: PluginMarketplaceView, installedIds?: ReadonlySet<string>): number {
  if (!installedIds) return 0;
  let installed = 0;
  for (const entry of mkt.plugins) {
    if (installedIds.has(`${entry.name}@${mkt.name}`) || installedIds.has(entry.name)) {
      installed++;
    }
  }
  return installed;
}

export function buildMarketplaceDetailLines(
  mkt: PluginMarketplaceView,
  installedIds?: ReadonlySet<string>,
  translate: PluginTranslate = englishPluginText,
): readonly string[] {
  const installed = countInstalledInMarketplace(mkt, installedIds);
  const lines: string[] = [];
  if (mkt.description) lines.push(safeText(mkt.description));
  const metaParts = [
    translate(`Source: ${safeText(mkt.source)}`, `Nguồn: ${safeText(mkt.source)}`),
    `[${mkt.format}]`,
    translate(`${installed} installed / ${mkt.plugins.length} total`, `${installed}/${mkt.plugins.length} đã cài`),
    mkt.updatedAt ? translate(`updated ${safeText(mkt.updatedAt)}`, `cập nhật ${safeText(mkt.updatedAt)}`) : '',
  ].filter(Boolean);
  lines.push(metaParts.join(' · '));
  if (mkt.plugins.length > 0) {
    const preview = mkt.plugins
      .slice(0, 6)
      .map(p => safeText(p.name))
      .join(', ');
    const more =
      mkt.plugins.length > 6
        ? translate(`, +${mkt.plugins.length - 6} more`, `, thêm ${mkt.plugins.length - 6} plugin`)
        : '';
    lines.push(translate(`Catalog: ${preview}${more}`, `Danh mục: ${preview}${more}`));
  } else {
    lines.push(
      translate(
        'Empty catalog · Press Enter to refresh or remove this marketplace.',
        'Kho trống. Nhấn Enter để làm mới hoặc bỏ đăng ký kho plugin.',
      ),
    );
  }
  return lines;
}

export function buildMarketplaceSelectOptions(
  marketplaces: readonly PluginMarketplaceView[],
  installedIds: ReadonlySet<string>,
  translate: PluginTranslate = englishPluginText,
): {
  options: OpenDialogSelectOption<string>[];
  byValue: Map<string, MarketplaceListEntry>;
} {
  const byValue = new Map<string, MarketplaceListEntry>();
  const options: OpenDialogSelectOption<string>[] = [];

  for (const mkt of marketplaces) {
    const value = `mkt:${mkt.name}`;
    byValue.set(value, {kind: 'marketplace', marketplace: mkt});
    const count = mkt.plugins.length;
    options.push({
      id: value,
      value,
      title: mkt.name,
      description: `${safeText(mkt.description || mkt.source)} · [${mkt.format}]`,
      footer: translate(`${count} ${count === 1 ? 'plugin' : 'plugins'}`, `${count} plugin`),
      footerTone: count > 0 ? 'path' : 'warning',
      searchText: `${mkt.name} ${mkt.source} ${mkt.description} ${mkt.format}`,
      detail: buildMarketplaceDetailLines(mkt, installedIds, translate),
    });
  }

  if (marketplaces.length === 0) {
    const officialKey = 'starter:add-official';
    byValue.set(officialKey, {kind: 'add-official'});
    options.push({
      id: officialKey,
      value: officialKey,
      title: translate('Add official Claude marketplace', 'Thêm kho plugin chính thức của Claude'),
      description: OFFICIAL_CLAUDE_MARKETPLACE,
      footer: translate('Recommended', 'Đề xuất'),
      footerTone: 'accent',
      detail: [
        translate(
          'Registers anthropics/claude-plugins-official so you can browse and install verified plugin packs.',
          'Đăng ký anthropics/claude-plugins-official để duyệt và cài các gói plugin đã xác minh.',
        ),
        translate(
          'Adding a marketplace only indexes catalog metadata; executables still require SHA-256 trust approval.',
          'Thêm kho chỉ lập chỉ mục siêu dữ liệu. Mã có thể thực thi vẫn cần phê duyệt SHA-256.',
        ),
      ],
    });

    const customKey = 'starter:add-custom';
    byValue.set(customKey, {kind: 'add-custom'});
    options.push({
      id: customKey,
      value: customKey,
      title: translate('Add custom marketplace…', 'Thêm kho plugin tùy chỉnh…'),
      description: translate(
        'GitHub owner/repo, HTTPS Git URL, or local directory',
        'GitHub owner/repo, URL Git HTTPS hoặc thư mục cục bộ',
      ),
      footer: translate('Add', 'Thêm'),
      detail: [
        translate(
          'Connect any marketplace containing marketplace.json via GitHub (owner/repo), HTTPS Git URL, or local path.',
          'Kết nối kho có marketplace.json qua GitHub (owner/repo), URL Git HTTPS hoặc đường dẫn cục bộ.',
        ),
      ],
    });
  }

  return {options, byValue};
}
