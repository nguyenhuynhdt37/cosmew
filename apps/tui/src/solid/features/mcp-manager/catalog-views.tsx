/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, Show} from 'solid-js';
import type {McpCatalogItem, McpCatalogRecipe, McpManagedServer, McpManagementAction} from '@cosmew/sdk';
import {setupNameError} from '../../../core/features/mcp-manager/setup';
import {
  OpenDialogPrompt,
  OpenDialogSelect,
  scoreOpenDialogOption,
  type OpenDialogSelectOption,
  type OpenDialogStatusNotice,
} from '../../ui';
import {catalogInstalledServer, suggestedServerName} from './presentation';

export type BrowseOptionValue =
  | {kind: 'entry'; entry: McpCatalogItem}
  | {kind: 'search'; query: string}
  | {kind: 'next-page'}
  | {kind: 'reset-popular'};

function recipeSummary(recipe: McpCatalogRecipe | undefined): string {
  if (!recipe) return '';
  if (recipe.kind === 'remote') return `Connects online: ${recipe.url}`;
  if (recipe.kind === 'npm') return `Runs locally via npm: ${recipe.packageName}@${recipe.version}`;
  return recipe.suggestedSnippet ? `Runs command: ${recipe.suggestedSnippet}` : recipe.reason;
}

function recipeTransportTag(recipe: McpCatalogRecipe | undefined): string {
  if (!recipe) return '';
  if (recipe.kind === 'remote') return 'HTTP';
  if (recipe.kind === 'npm') return 'npm';
  return 'stdio';
}

export function catalogDetailLines(
  entry: McpCatalogItem,
  installed: McpManagedServer | undefined,
  existingNames: readonly string[],
): string[] {
  const recipe = entry.recipes[0];
  const origin = entry.registryListed
    ? entry.version
      ? `Official Registry · v${entry.version}`
      : 'Official Registry'
    : 'Popular catalog';
  const line1 = [
    entry.name,
    origin,
    installed ? `Installed as '${installed.name}'` : `Install as '${suggestedServerName(entry.id, existingNames)}'`,
  ].join(' · ');
  const line2 = entry.description || recipeSummary(recipe);
  const line3 = [recipeSummary(recipe), entry.sourceUrl ? `Website: ${entry.sourceUrl}` : '']
    .filter(Boolean)
    .join(' · ');
  return [line1, line2, line3].filter(Boolean);
}

/** Build Browse tab options with instant local fuzzy filtering + explicit backend Registry search. */
export function buildBrowseOptions(opts: {
  entries: readonly McpCatalogItem[];
  servers: readonly McpManagedServer[];
  query: string;
  lastQuery: string;
  nextCursor: string | undefined;
  existingNames: readonly string[];
}): OpenDialogSelectOption<BrowseOptionValue>[] {
  const rawEntries: OpenDialogSelectOption<BrowseOptionValue>[] = opts.entries.map(entry => {
    const existing = catalogInstalledServer(entry, opts.servers);
    const primary = entry.recipes[0];
    const tag = recipeTransportTag(primary);
    const desc = [tag, entry.description].filter(Boolean).join(' · ');
    return {
      id: `catalog:${entry.id}`,
      value: {kind: 'entry', entry},
      title: entry.name,
      description: desc,
      current: Boolean(existing),
      category: opts.lastQuery ? `Results for "${opts.lastQuery}"` : 'Popular MCP servers',
      footer: existing ? 'Installed ✓' : entry.registryListed ? 'Registry' : 'Popular',
      footerTone: existing ? 'success' : 'dim',
      searchText: `${entry.id} ${entry.name} ${entry.description} ${tag} ${entry.sourceUrl ?? ''}`,
      detail: catalogDetailLines(entry, existing, opts.existingNames),
    };
  });

  const trimmed = opts.query.trim();
  const matched = trimmed
    ? rawEntries
        .map((option, order) => ({option, score: scoreOpenDialogOption(option, trimmed), order}))
        .filter(item => item.score > 0)
        .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.order - b.order))
        .map(item => item.option)
    : rawEntries;

  const result: OpenDialogSelectOption<BrowseOptionValue>[] = [...matched];

  if (trimmed && trimmed !== opts.lastQuery) {
    const searchOpt: OpenDialogSelectOption<BrowseOptionValue> = {
      id: `search-registry:${trimmed}`,
      value: {kind: 'search', query: trimmed},
      title: `Search MCP registry for "${trimmed}"`,
      description: 'Query official registry directory online',
      category: 'Registry search',
      footer: 'Search →',
      footerTone: 'accent',
      detail: [`Press Enter or Ctrl+S to search the MCP registry for "${trimmed}".`],
    };
    if (matched.length === 0) result.unshift(searchOpt);
    else result.push(searchOpt);
  }

  if (opts.nextCursor && !trimmed) {
    result.push({
      id: 'next-page',
      value: {kind: 'next-page'},
      title: 'Load more MCPs…',
      description: 'Fetch next page of registry results',
      category: 'Navigation',
      footer: 'More ↓',
      footerTone: 'accent',
      detail: ['Load additional results from the MCP registry.'],
    });
  }

  if (opts.lastQuery && !trimmed) {
    result.push({
      id: 'reset-popular',
      value: {kind: 'reset-popular'},
      title: 'Back to popular MCPs',
      description: 'Clear registry search and show recommended servers',
      category: 'Navigation',
      footer: 'Reset',
      footerTone: 'dim',
      detail: ['Return to the curated list of popular MCP servers.'],
    });
  }

  return result;
}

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
  const options = createMemo<readonly OpenDialogSelectOption<number>[]>(() =>
    props.catalog.recipes.map((recipe, index) => ({
      id: `recipe:${index}`,
      value: index,
      title:
        recipe.kind === 'npm'
          ? `Install local tool (${recipe.packageName}@${recipe.version})`
          : recipe.kind === 'remote'
            ? `Connect online (${recipe.url})`
            : `Set up manually (${recipe.reason})`,
      description: recipeSummary(recipe),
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
      subtitle="Choose setup method"
      closeLabel="esc back"
      options={options()}
      detailLines={() => catalogDetailLines(props.catalog, props.installedServer, props.existingNames())}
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
      title: `Add & Connect as '${props.name}'`,
      description: recipeSummary(props.recipe),
      footer: 'Install',
      footerTone: 'success',
      onSelect: () => props.onRun(installAction(props.name, true)),
    },
    ...(props.recipe.kind === 'remote'
      ? [
          {
            value: 'save-only',
            title: 'Save without connecting',
            description: 'Add configuration disabled until you enable it',
            footer: 'Off',
            footerTone: 'dim' as const,
            onSelect: () => props.onRun(installAction(props.name, false)),
          },
        ]
      : []),
    {
      value: 'rename',
      title: `Change display name (${props.name})…`,
      description: 'Customize how this MCP server is named in Cosmew',
      footer: 'Edit',
      footerTone: 'dim',
      onSelect: () => {
        setRenameError('');
        setRenaming(true);
      },
    },
    {
      value: 'cancel',
      title: 'Cancel',
      description: 'Go back without installing',
      onSelect: props.onClose,
    },
  ]);

  const detailLines = createMemo(() => {
    const lines = [recipeSummary(props.recipe)];
    if (props.catalog.description) lines.push(props.catalog.description);
    if (props.catalog.sourceUrl) lines.push(`Website: ${props.catalog.sourceUrl}`);
    return lines;
  });

  return (
    <Show
      when={!renaming()}
      fallback={
        <OpenDialogPrompt
          width={props.width}
          embedded={props.embedded}
          title="Display name"
          subtitle={props.catalog.name}
          description="Use 1–32 letters, digits, hyphens, or underscores."
          initialValue={props.name}
          submitLabel="Keep"
          error={renameError() || undefined}
          readClipboard={props.readClipboard}
          onChange={() => setRenameError('')}
          onConfirm={raw => {
            const trimmed = raw.trim();
            const err = setupNameError(trimmed, props.existingNames());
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
        title={`Add ${props.catalog.name}`}
        subtitle={props.catalog.registryListed ? 'Official Registry' : 'Popular catalog'}
        closeLabel="esc back"
        options={options()}
        notice={props.notice}
        detailLines={() => detailLines()}
        onClose={props.onClose}
      />
    </Show>
  );
}
