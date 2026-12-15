/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, Show} from 'solid-js';
import type {McpCatalogItem, McpCatalogRecipe, McpManagedServer, McpManagementAction} from '@cosmew/sdk';
import {setupNameError} from '../setup';
import {useTranslateText} from '../../../contexts/ui-language';
import {OpenDialogPrompt} from '../../../ui/dialog/open-dialog-prompt';
import {OpenDialogSelect} from '../../../ui/dialog/open-dialog-select/main';
import type {OpenDialogSelectOption} from '../../../ui/dialog/open-dialog-select/types';
import type {OpenDialogStatusNotice} from '../../../ui/dialog/open-dialog';
import {catalogDetailLines, recipeSummary, recipeTransportTag} from './catalog-helpers';

/** Full-viewport picker when a catalog entry provides multiple installation recipes. */
export function McpCatalogRecipesView(props: {
  catalog: McpCatalogItem;
  installedServer?: McpManagedServer;
  existingNames: () => string[];
  width: number;
  embedded?: boolean;
  onChooseRecipe: (recipe: McpCatalogRecipe) => void;
  onClose: () => void;
}) {
  const tr = useTranslateText();
  const options = createMemo<readonly OpenDialogSelectOption<number>[]>(() =>
    props.catalog.recipes.map((recipe, index) => ({
      id: `recipe:${index}`,
      value: index,
      title:
        recipe.kind === 'npm'
          ? tr(
              `Install local tool (${recipe.packageName}@${recipe.version})`,
              `Cài công cụ cục bộ (${recipe.packageName}@${recipe.version})`,
            )
          : recipe.kind === 'remote'
            ? tr(`Connect online (${recipe.url})`, `Kết nối trực tuyến (${recipe.url})`)
            : tr(`Set up manually (${recipe.reason})`, `Thiết lập thủ công (${recipe.reason})`),
      description: recipeSummary(recipe, tr),
      footer: recipeTransportTag(recipe),
      footerTone: recipe.kind === 'manual' ? 'dim' : 'accent',
      onSelect: () => props.onChooseRecipe(recipe),
    })),
  );

  return (
    <OpenDialogSelect
      width={props.width}
      embedded={props.embedded}
      filterable={false}
      title={props.catalog.name}
      subtitle={tr('Choose setup method', 'Chọn cách thiết lập')}
      closeLabel={tr('esc back', 'esc quay lại')}
      options={options()}
      detailLines={() => catalogDetailLines(props.catalog, props.installedServer, props.existingNames(), tr)}
      onClose={props.onClose}
    />
  );
}

/** Full-viewport install confirmation with inline display-name customization via OpenDialogPrompt. */
export function McpCatalogInstallView(props: {
  catalog: McpCatalogItem;
  recipe: Exclude<McpCatalogRecipe, {kind: 'manual'}>;
  name: string;
  existingNames: () => string[];
  width: number;
  embedded?: boolean;
  busy: boolean;
  notice?: OpenDialogStatusNotice;
  readClipboard?: () => Promise<string | undefined>;
  onUpdateName: (name: string) => void;
  onRun: (action: McpManagementAction) => void;
  onClose: () => void;
}) {
  const tr = useTranslateText();
  const [renaming, setRenaming] = createSignal(false);
  const [renameError, setRenameError] = createSignal('');

  const source = () => (props.catalog.registryListed ? ('registry' as const) : ('recommended' as const));

  const installAction = (name: string, connect: boolean): McpManagementAction =>
    props.recipe.kind === 'remote'
      ? {
          type: 'add',
          name,
          config: {transport: 'http', url: props.recipe.url, enabled: connect},
          source: source(),
          catalogId: props.catalog.id,
        }
      : {
          type: 'install',
          name,
          packageName: props.recipe.packageName,
          version: props.recipe.version,
          ...(props.recipe.integrity ? {integrity: props.recipe.integrity} : {}),
          ...(props.recipe.bin ? {bin: props.recipe.bin} : {}),
          catalogId: props.catalog.id,
        };

  const options = createMemo<readonly OpenDialogSelectOption<string>[]>(() => [
    {
      value: 'add-connect',
      title: tr(`Add & Connect as '${props.name}'`, `Thêm và kết nối với tên '${props.name}'`),
      description: recipeSummary(props.recipe, tr),
      footer: tr('Install', 'Cài đặt'),
      footerTone: 'success',
      onSelect: () => props.onRun(installAction(props.name, true)),
    },
    ...(props.recipe.kind === 'remote'
      ? [
          {
            value: 'save-only',
            title: tr('Save without connecting', 'Lưu và kết nối sau'),
            description: tr('Add configuration disabled until you enable it', 'Lưu cấu hình ở trạng thái tắt'),
            footer: tr('Off', 'Tắt'),
            footerTone: 'dim' as const,
            onSelect: () => props.onRun(installAction(props.name, false)),
          },
        ]
      : []),
    {
      value: 'rename',
      title: tr(`Change display name (${props.name})…`, `Đổi tên hiển thị (${props.name})…`),
      description: tr('Customize how this MCP server is named in Cosmew', 'Đặt tên máy chủ MCP trong Cosmew'),
      footer: tr('Edit', 'Sửa'),
      footerTone: 'dim',
      onSelect: () => {
        setRenameError('');
        setRenaming(true);
      },
    },
    {
      value: 'cancel',
      title: tr('Cancel', 'Hủy'),
      description: tr('Go back without installing', 'Quay lại trước khi cài'),
      onSelect: props.onClose,
    },
  ]);

  const detailLines = createMemo(() => {
    const lines = [recipeSummary(props.recipe, tr)];
    if (props.catalog.description) lines.push(props.catalog.description);
    if (props.catalog.sourceUrl)
      lines.push(tr(`Website: ${props.catalog.sourceUrl}`, `Trang web: ${props.catalog.sourceUrl}`));
    return lines;
  });

  return (
    <Show
      when={!renaming()}
      fallback={
        <OpenDialogPrompt
          width={props.width}
          embedded={props.embedded}
          title={tr('Display name', 'Tên hiển thị')}
          subtitle={props.catalog.name}
          description={tr(
            'Use 1–32 letters, digits, hyphens, or underscores.',
            'Dùng 1–32 chữ cái, chữ số, dấu gạch ngang hoặc gạch dưới.',
          )}
          initialValue={props.name}
          submitLabel={tr('Keep', 'Giữ')}
          error={renameError() || undefined}
          readClipboard={props.readClipboard}
          onChange={() => setRenameError('')}
          onConfirm={raw => {
            const trimmed = raw.trim();
            const err = setupNameError(trimmed, props.existingNames(), tr);
            if (err) {
              setRenameError(err);
              return;
            }
            setRenameError('');
            setRenaming(false);
            props.onUpdateName(trimmed);
          }}
          onCancel={() => {
            setRenameError('');
            setRenaming(false);
          }}
        />
      }
    >
      <OpenDialogSelect
        width={props.width}
        embedded={props.embedded}
        filterable={false}
        isActive={!props.busy}
        title={tr(`Add ${props.catalog.name}`, `Thêm ${props.catalog.name}`)}
        subtitle={
          props.catalog.registryListed
            ? tr('Official Registry', 'Danh mục chính thức')
            : tr('Popular catalog', 'Danh mục phổ biến')
        }
        closeLabel={tr('esc back', 'esc quay lại')}
        options={options()}
        notice={props.notice}
        detailLines={() => detailLines()}
        onClose={props.onClose}
      />
    </Show>
  );
}
