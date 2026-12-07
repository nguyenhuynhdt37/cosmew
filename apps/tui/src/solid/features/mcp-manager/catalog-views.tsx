/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import type {McpCatalogItem, McpCatalogRecipe, McpManagedServer, McpManagementAction} from '@cosmew/sdk';
import {useTheme} from '../../contexts/theme';
import {Box, Text, TextLine, safeText} from '../../ui';

const clipText = (text: string, max: number) => (text.length <= max ? text : text.slice(0, Math.max(1, max - 1)) + '…');
import {catalogInstalledServer, suggestedServerName} from './presentation';
import type {McpChoice} from './server-detail';
import type {McpForm} from './server-form';

export function buildCatalogChoices(opts: {
  catalog: McpCatalogItem | undefined;
  entries: readonly McpCatalogItem[];
  servers: readonly McpManagedServer[];
  lastQuery: string;
  nextCursor: string | undefined;
  width: number;
  existingNames: () => string[];
  openForm: (
    labels: string[],
    finish: McpForm['finish'],
    secret?: boolean,
    initial?: string[],
    guidance?: Pick<McpForm, 'hints' | 'validate' | 'suggestName'>,
  ) => void;
  ask: (action: McpManagementAction, summary: string) => void;
  run: (action: McpManagementAction) => void;
  setCatalog: (item: McpCatalogItem | undefined) => void;
  setCursor: (index: number) => void;
  onOpenInstalled: (server: McpManagedServer) => void;
  onOpenSnippet: (snippet: string) => void;
  onResetPopular: () => void;
  onChooseRecipe: (item: McpCatalogItem, recipe: McpCatalogRecipe, defaultName: string) => void;
}): McpChoice[] {
  const chooseRecipe = (cat: McpCatalogItem, recipe: McpCatalogRecipe) => {
    if (recipe.kind === 'manual') {
      if (recipe.suggestedSnippet) opts.onOpenSnippet(recipe.suggestedSnippet);
      else opts.onOpenSnippet('');
      return;
    }
    const defaultName = suggestedServerName(cat.id, opts.existingNames());
    opts.onChooseRecipe(cat, recipe, defaultName);
  };

  const cat = opts.catalog;
  if (cat) {
    return cat.recipes.map((recipe, index) => ({
      id: `recipe:${index}`,
      label:
        recipe.kind === 'npm'
          ? `Install local tool (${recipe.packageName}@${recipe.version})`
          : recipe.kind === 'remote'
            ? `Connect online (${recipe.url})`
            : `Set up manually (${recipe.reason})`,
      choose: () => chooseRecipe(cat, recipe),
    }));
  }

  const maxLine = Math.max(24, (opts.width >= 84 ? Math.floor(opts.width * 0.44) : opts.width) - 8);
  return [
    ...opts.entries.map(entry => {
      const existing = catalogInstalledServer(entry, opts.servers);
      const glyph = existing ? '✔' : '+';
      const badge = existing ? 'Installed' : entry.registryListed ? 'Registry' : 'Popular';
      const plainLabel = `${glyph} ${entry.name} · ${badge}`;
      return {
        id: `catalog:${entry.id}`,
        label: clipText(plainLabel, maxLine),
        content: () => (
          <CatalogEntryLabel entry={entry} installed={Boolean(existing)} badge={badge} maxWidth={maxLine} />
        ),
        choose: () => {
          if (existing) {
            opts.onOpenInstalled(existing);
            return;
          }
          if (entry.recipes.length === 1) {
            chooseRecipe(entry, entry.recipes[0]!);
            return;
          }
          opts.setCatalog(entry);
          opts.setCursor(0);
        },
      };
    }),
    ...(opts.nextCursor
      ? [
          {
            id: 'next-page',
            label: '↓ Load more MCPs…',
            choose: () => opts.run({type: 'search', query: opts.lastQuery, cursor: opts.nextCursor}),
          },
        ]
      : []),
    ...(opts.lastQuery
      ? [
          {
            id: 'reset-popular',
            label: '← Back to popular MCPs',
            choose: opts.onResetPopular,
          },
        ]
      : []),
  ];
}

function CatalogEntryLabel(props: {entry: McpCatalogItem; installed: boolean; badge: string; maxWidth: number}) {
  const theme = useTheme();
  const glyph = () => (props.installed ? '✔' : '+');
  const title = () => safeText(props.entry.name);
  const tail = () => ` · ${props.badge}`;
  return (
    <Text wrap="truncate-end">
      <Text color={theme.color(props.installed ? 'success' : 'accent')}>{glyph()}</Text>
      <Text
        bold
        color={props.installed ? theme.color('success') : undefined}
      >{` ${clipText(title(), Math.max(12, props.maxWidth - tail().length - 2))}`}</Text>
      <Text color={props.installed ? theme.color('success') : theme.color('foregroundMuted')}>{tail()}</Text>
    </Text>
  );
}

export function McpCatalogDetails(props: {
  catalog: McpCatalogItem;
  installedServer?: McpManagedServer;
  previewName?: string;
}) {
  const theme = useTheme();
  const primaryRecipe = () => props.catalog.recipes[0];
  return (
    <Box flexDirection="column" minWidth={0}>
      <Text wrap="wrap">
        <Text bold color={theme.color('accent')}>
          {safeText(props.catalog.name)}
        </Text>
        <Text color={theme.color(props.installedServer ? 'success' : 'foregroundMuted')}>
          {props.installedServer
            ? ` · ✔ Already installed (${props.installedServer.name})`
            : props.catalog.registryListed
              ? ' · Official Registry'
              : ' · Popular'}
        </Text>
      </Text>
      <Show when={props.catalog.description}>{desc => <TextLine>{safeText(desc())}</TextLine>}</Show>
      <Show when={primaryRecipe()}>
        {recipe => {
          const item = recipe();
          const line =
            item.kind === 'remote'
              ? `Connects online: ${item.url}`
              : item.kind === 'npm'
                ? `Runs locally via npm: ${item.packageName}@${item.version}`
                : item.suggestedSnippet
                  ? `Runs command: ${item.suggestedSnippet}`
                  : item.reason;
          return <TextLine color={theme.color('foregroundMuted')}>{line}</TextLine>;
        }}
      </Show>
      <Show when={props.catalog.sourceUrl}>
        {src => <TextLine color={theme.color('foregroundMuted')}>{`Website: ${safeText(src())}`}</TextLine>}
      </Show>
      <Show when={!props.installedServer && props.previewName}>
        <TextLine color={theme.color('info')}>{`Press Enter to add & connect as '${props.previewName}'`}</TextLine>
      </Show>
      <Show when={props.installedServer}>
        <TextLine color={theme.color('success')}>Press Enter to view & manage this MCP in Installed</TextLine>
      </Show>
    </Box>
  );
}

export function buildCatalogRecipeChoices(opts: {
  catalog: McpCatalogItem;
  recipe: McpCatalogRecipe;
  defaultName: string;
  existingNames: () => string[];
  openForm: (
    labels: string[],
    finish: McpForm['finish'],
    secret?: boolean,
    initial?: string[],
    guidance?: Pick<McpForm, 'hints' | 'validate' | 'suggestName'>,
  ) => void;
  run: (action: McpManagementAction) => void;
  onCancel: () => void;
  onUpdateName: (name: string) => void;
}): McpChoice[] {
  const {catalog, recipe, defaultName} = opts;
  if (recipe.kind === 'manual') return [];
  const source = catalog.registryListed ? ('registry' as const) : ('recommended' as const);

  const installAction = (name: string, connect: boolean): McpManagementAction =>
    recipe.kind === 'remote'
      ? {
          type: 'add',
          name,
          config: {transport: 'http', url: recipe.url, enabled: connect},
          source,
          catalogId: catalog.id,
        }
      : {
          type: 'install',
          name,
          packageName: recipe.packageName,
          version: recipe.version,
          ...(recipe.integrity ? {integrity: recipe.integrity} : {}),
          ...(recipe.bin ? {bin: recipe.bin} : {}),
          catalogId: catalog.id,
        };

  return [
    {
      id: 'add-connect',
      label: `Add & Connect as '${defaultName}'`,
      choose: () => opts.run(installAction(defaultName, true)),
    },
    ...(recipe.kind === 'remote'
      ? [
          {
            id: 'save-only',
            label: 'Save without connecting',
            choose: () => opts.run(installAction(defaultName, false)),
          },
        ]
      : []),
    {
      id: 'rename',
      label: `Change display name (${defaultName})…`,
      choose: () =>
        opts.openForm(
          ['Display name'],
          values => {
            const trimmed = values[0]!.trim();
            opts.onUpdateName(trimmed);
          },
          false,
          [defaultName],
          {
            hints: ['Use 1–32 letters, digits, hyphens, or underscores.'],
            validate: values => {
              const name = (values[0] ?? '').trim();
              if (!/^[a-zA-Z0-9_-]{1,32}$/.test(name) || name.includes('__'))
                return 'Use 1–32 letters, digits, underscores or hyphens.';
              if (opts.existingNames().includes(name)) return 'This name is already used. Pick another.';
            },
          },
        ),
    },
    {id: 'cancel', label: 'Cancel', choose: opts.onCancel},
  ];
}
