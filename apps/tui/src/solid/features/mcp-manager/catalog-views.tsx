/** @jsxImportSource @opentui/solid */
import type {McpCatalogItem, McpManagementAction} from '@cosmew/sdk';
import {TextLine} from '../../ui';
import type {McpChoice} from './server-detail';
import type {McpForm} from './server-form';

export function buildCatalogChoices(opts: {
  view: 'Discover' | 'Recommended';
  catalog: McpCatalogItem | undefined;
  entries: readonly McpCatalogItem[];
  hasServers: boolean;
  lastQuery: string;
  nextCursor: string | undefined;
  openForm: (
    labels: string[],
    finish: McpForm['finish'],
    secret?: boolean,
    initial?: string[],
    guidance?: Pick<McpForm, 'hints' | 'validate' | 'suggestName'>,
  ) => void;
  ask: (action: McpManagementAction, summary: string) => void;
  run: (action: McpManagementAction) => void;
  switchView: (next: 'Configured' | 'Discover' | 'Recommended') => void;
  setCatalog: (item: McpCatalogItem) => void;
  setCursor: (index: number) => void;
  setMessage: (msg: string) => void;
}): McpChoice[] {
  const cat = opts.catalog;
  if (cat) {
    return cat.recipes.map((recipe, index) => ({
      id: String(index),
      label:
        recipe.kind === 'npm'
          ? `Install ${recipe.packageName}@${recipe.version}`
          : recipe.kind === 'remote'
            ? `Add remote ${recipe.url}`
            : `Manual setup: ${recipe.reason}`,
      choose: () => {
        if (recipe.kind === 'manual') {
          opts.setMessage('Open MCP servers and choose Set up manually.');
          return;
        }
        opts.openForm(
          ['Server name'],
          values => {
            const name = values[0]!;
            if (!/^[a-zA-Z0-9_-]{1,32}$/.test(name)) {
              opts.setMessage('Invalid server name. Use 1–32 letters, digits, underscores or hyphens.');
              return;
            }
            if (recipe.kind === 'remote') {
              opts.ask(
                {
                  type: 'add',
                  name,
                  config: {transport: 'http', url: recipe.url},
                  source: opts.view === 'Recommended' ? 'recommended' : 'registry',
                  catalogId: cat.id,
                },
                `Add ${name} at ${recipe.url}? No download.`,
              );
            } else {
              opts.ask(
                {
                  type: 'install',
                  name,
                  packageName: recipe.packageName,
                  version: recipe.version,
                  ...(recipe.integrity ? {integrity: recipe.integrity} : {}),
                  ...(recipe.bin ? {bin: recipe.bin} : {}),
                  catalogId: cat.id,
                },
                `Install ${recipe.packageName}@${recipe.version} as ${name} in the private managed area? Integrity: ${recipe.integrity ?? 'host must resolve and verify'}. This downloads and may start the local server.`,
              );
            }
          },
          false,
          undefined,
          {
            validate: values =>
              !/^[a-zA-Z0-9_-]{1,32}$/.test(values[0]!)
                ? 'Invalid server name. Use 1–32 letters, digits, underscores or hyphens.'
                : undefined,
          },
        );
      },
    }));
  }

  return [
    ...(opts.view === 'Discover'
      ? [
          {
            id: 'search',
            label: 'Search registry',
            choose: () =>
              opts.openForm(['Search official registry'], values => opts.run({type: 'search', query: values[0]!})),
          },
        ]
      : []),
    ...opts.entries.map(entry => ({
      id: entry.id,
      label: `${entry.name} · ${entry.tested ? 'Cosmew-tested' : 'Not compatibility tested'}`,
      choose: () => {
        opts.setCatalog(entry);
        opts.setCursor(0);
      },
    })),
    ...(opts.view === 'Recommended' && !opts.hasServers
      ? [{id: 'registry', label: 'Browse MCP registry…', choose: () => opts.switchView('Discover')}]
      : []),
    ...(opts.view === 'Discover' && opts.nextCursor
      ? [
          {
            id: 'next-page',
            label: 'Next page',
            choose: () => opts.run({type: 'search', query: opts.lastQuery, cursor: opts.nextCursor}),
          },
        ]
      : []),
  ];
}

export function McpCatalogDetails(props: {catalog: McpCatalogItem}) {
  return (
    <>
      <TextLine>{props.catalog.description}</TextLine>
      <TextLine>
        {`Source: ${props.catalog.sourceUrl ?? props.catalog.id} · Registry-listed: ${props.catalog.registryListed} · Cosmew-tested: ${props.catalog.tested}`}
      </TextLine>
      <TextLine>Registry publication is not a security or compatibility certificate.</TextLine>
    </>
  );
}
