import type {JSX} from '@opentui/solid';
import type {
  McpCatalogItem,
  McpCatalogRecipe,
  McpImportCandidate,
  McpImportSource,
  McpManagedServer,
  McpManagementAction,
  McpManagerSnapshot,
} from '@cosmew/sdk';
import type {DialogProps} from '../../ui/dialog/picker-dialog';
import type {McpOpenTab, McpStudioTab} from './views/mcp-studio-tabs';

export interface McpManagerDialogProps extends DialogProps {
  fallback?: JSX.Element;
  initialTab?: McpStudioTab;
  initialAdd?: boolean;
  embedded?: boolean;
  onClose?: () => void;
  onSubflowChange?: (locked: boolean) => void;
  onFullscreenChange?: (fullscreen: boolean) => void;
  readClipboard?: () => Promise<string | undefined>;
}

export type ServerStatusKind = 'disabled' | 'connected' | 'failed' | 'auth' | 'connecting' | 'stopped';

export interface SetupProps {
  width: number;
  embedded?: boolean;
  snapshot: McpManagerSnapshot | undefined;
  readClipboard?: () => Promise<string | undefined>;
  onSnapshot: (snapshot: McpManagerSnapshot) => void;
  onAdded: (server: McpManagedServer, options?: {connectAttempted?: boolean}) => void;
  onBack: () => void;
}

export type McpForm = {
  title?: string;
  labels: string[];
  values: string[];
  cursors?: number[];
  cursorSnapshots?: string[];
  at: number;
  secret?: boolean;
  finish: (values: string[]) => void;
  hints?: string[];
  validate?: (values: string[], at: number) => string | undefined;
  suggestName?: boolean;
  initial?: string[];
};

export interface McpFormCallbacks {
  openForm: (
    labels: string[],
    finish: McpForm['finish'],
    secret?: boolean,
    initial?: string[],
    guidance?: Pick<McpForm, 'title' | 'hints' | 'validate' | 'suggestName'>,
  ) => void;
  ask: (action: McpManagementAction, summary: string, opts?: {title?: string; confirmLabel?: string}) => void;
  existingNames: () => string[];
  setMessage: (msg: string) => void;
  setNoticeTone?: (tone: 'info' | 'success' | 'error') => void;
}

export interface ReviewGroup {
  label?: string;
  items: {candidate: McpImportCandidate; alreadyConfigured: boolean}[];
  problems?: string[];
}

export interface McpConfirmRequest {
  title: string;
  message: string;
  details?: string[];
  confirmLabel: string;
  confirmTone?: 'accent' | 'warning' | 'error';
  defaultFocus?: 'confirm' | 'cancel';
  action: McpManagementAction;
}

export type InstalledOptionValue =
  | {kind: 'problems'}
  | {kind: 'server'; name: string}
  | {kind: 'browse'}
  | {kind: 'paste'}
  | {kind: 'add-manual'}
  | {kind: 'import'}
  | {kind: 'recommended-entry'; entry: McpCatalogItem}
  | {kind: 'refresh'};

export type ImportOptionValue =
  | {kind: 'review-all'}
  | {kind: 'source'; sourceId: McpImportSource['id']}
  | {kind: 'rescan'}
  | {kind: 'browse'}
  | {kind: 'paste'}
  | {kind: 'add-manual'};

export type AddMethodOptionValue = 'paste' | 'http' | 'stdio' | 'browse' | 'import';

export type BrowseOptionValue =
  | {kind: 'entry'; entry: McpCatalogItem}
  | {kind: 'search'; query: string}
  | {kind: 'next-page'}
  | {kind: 'reset-popular'};

export type McpStep =
  | {kind: 'root'}
  | {kind: 'server-actions'; serverName: string}
  | {kind: 'server-error'; serverName: string}
  | {kind: 'server-tools'; serverName: string}
  | {kind: 'server-env'; serverName: string; initialKey?: string}
  | {kind: 'server-auth'; serverName: string; autoTriggered?: boolean}
  | {kind: 'server-form'; form: McpForm}
  | {kind: 'add-method'}
  | {kind: 'paste'; initialSnippet?: string; autoParse?: boolean}
  | {kind: 'review'; mode: 'paste' | 'import'; groups: ReviewGroup[]; problems?: string[]}
  | {kind: 'catalog-recipes'; catalog: McpCatalogItem}
  | {
      kind: 'catalog-install';
      catalog: McpCatalogItem;
      recipe: Exclude<McpCatalogRecipe, {kind: 'manual'}>;
      name: string;
    }
  | {kind: 'problems'}
  | {kind: 'confirm'; request: McpConfirmRequest; returnForm?: McpForm};

/** Keep the file recognisable on narrow terminals: `~/…` stays, long absolute paths keep their tail. */
export function shortPath(path: string): string {
  if (path.length <= 48) return path;
  const parts = path.split('/');
  return '…/' + parts.slice(-3).join('/');
}

export function initialRootTab(initialTab?: McpStudioTab): McpOpenTab {
  if (initialTab === 'Browse') return 'Browse';
  if (initialTab === 'Import') return 'Import';
  return 'Installed';
}
