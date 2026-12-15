/** @jsxImportSource @opentui/solid */
import {createMemo} from 'solid-js';
import type {PluginCatalogItem} from '@cosmew/contracts';
import {useTranslateText} from '../../../contexts/ui-language';
import {OpenDialogSelect} from '../../../ui/dialog/open-dialog-select/main';
import {safeText} from '../../../ui/primitives/text-line';
import type {OpenDialogSelectKeybind} from '../../../ui/dialog/open-dialog-select/types';
import type {OpenDialogStatusNotice} from '../../../ui/dialog/open-dialog';
import {buildBrowseSelectOptions} from '../model/browse-catalog';
import {isCatalogItemInstalled} from '../model/browse-starters';

export function PluginGitHubSearchView(props: {
  query: string;
  entries: readonly PluginCatalogItem[];
  installedIds: ReadonlySet<string>;
  installingSpec?: string | null;
  notice?: OpenDialogStatusNotice;
  busy?: boolean;
  width: number;
  embedded?: boolean;
  isActive?: boolean;
  onSelectItem: (item: PluginCatalogItem) => void;
  onSearchAgain: () => void;
  onClose: () => void;
}) {
  const translate = useTranslateText();
  const built = createMemo(() =>
    buildBrowseSelectOptions({
      items: props.entries,
      installedIds: props.installedIds,
      installingSpec: props.installingSpec,
      groupByCategory: false,
      translate,
    }),
  );

  const keybinds = createMemo<readonly OpenDialogSelectKeybind<string>[]>(() => [
    {
      id: 'github-again',
      chord: 'ctrl+g',
      title: translate('search github', 'tìm GitHub'),
      disabled: Boolean(props.busy),
      onTrigger: props.onSearchAgain,
    },
  ]);

  return (
    <OpenDialogSelect
      title={`GitHub · "${safeText(props.query)}"`}
      placeholder={
        props.entries.length > 0
          ? translate(
              `Filter ${props.entries.length} GitHub results for "${safeText(props.query)}"…`,
              `Lọc ${props.entries.length} kết quả GitHub cho “${safeText(props.query)}”…`,
            )
          : translate(
              `No GitHub plugins found for "${safeText(props.query)}"`,
              `Không tìm thấy plugin GitHub cho “${safeText(props.query)}”`,
            )
      }
      options={built().options}
      emptyText={translate(
        `No GitHub plugins matched "${safeText(props.query)}". Press Ctrl+G to try another query or Esc to go back.`,
        `Không có plugin GitHub khớp với “${safeText(props.query)}”. Nhấn Ctrl+G để tìm lại hoặc Esc để quay lại.`,
      )}
      notice={props.notice}
      selectLabel={active => {
        if (!active) return translate('install', 'cài');
        const item = built().byValue.get(active.value);
        if (!item) return translate('select', 'chọn');
        return isCatalogItemInstalled(item, props.installedIds)
          ? translate('actions', 'thao tác')
          : translate('install', 'cài');
      }}
      keybinds={keybinds()}
      closeLabel={translate('esc back', 'esc quay lại')}
      width={props.width}
      embedded={props.embedded}
      isActive={props.isActive !== false && !props.busy}
      onSelect={opt => {
        const item = built().byValue.get(opt.value);
        if (item) props.onSelectItem(item);
      }}
      onClose={props.onClose}
    />
  );
}
