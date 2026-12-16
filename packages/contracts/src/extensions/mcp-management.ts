import type {Attachment} from '../core/primitives';

/** Các thao tác cấu hình MCP do host quản lý. Đây là hành động của người dùng, không bao giờ là cấp quyền tool cho model. */
export type McpConnectionState =
  'stopped' | 'connecting' | 'connected' | 'reconnecting' | 'needs-auth' | 'failed' | 'disabled';
export type McpServerConfiguration =
  | {transport: 'http'; url: string; headers?: Record<string, string>; enabled?: boolean}
  | {transport: 'stdio'; command: string; args?: string[]; env?: Record<string, string>; enabled?: boolean};
export interface McpImportCandidate {
  name: string;
  config: McpServerConfiguration;
  needsValue: string[];
  secretKeys: string[];
  origin?: string;
}
export type McpImportSourceId =
  'claude-code' | 'claude-desktop' | 'cursor' | 'codex' | 'vscode' | 'gemini' | 'opencode';
export interface McpImportSource {
  id: McpImportSourceId;
  label: string;
  path: string;
  candidates: (McpImportCandidate & {alreadyConfigured: boolean})[];
  problems: string[];
}
export interface McpManagedValue {
  key: string;
  kind: 'plain' | 'keyring' | 'host-env' | 'missing';
  value?: string;
}
export type McpCatalogRecipe =
  | {kind: 'remote'; url: string}
  | {kind: 'npm'; packageName: string; version: string; integrity?: string; bin?: string}
  | {kind: 'manual'; reason: string; suggestedSnippet?: string};
export interface McpCatalogItem {
  id: string;
  name: string;
  description: string;
  version?: string;
  sourceUrl?: string;
  registryListed: boolean;
  tested: boolean;
  recipes: McpCatalogRecipe[];
}
export const MCP_OAUTH_ISSUES = {
  'metadata-unavailable': 'OAuth metadata is missing or unreachable.',
  'metadata-invalid': 'OAuth metadata failed issuer or resource validation.',
  'client-registration-required': 'This server requires a registered OAuth client.',
  'unsupported-flow': 'This server does not offer a compatible OAuth authorization-code flow.',
  'registration-failed': 'The OAuth server rejected or could not complete client registration.',
  'authorization-failed': 'Browser authorization did not complete. Retry sign-in.',
  'token-exchange-failed': 'The OAuth token exchange failed. Retry sign-in.',
} as const;
export type McpOAuthIssue = keyof typeof MCP_OAUTH_ISSUES;

export interface McpPromptArgumentView {
  name: string;
  description?: string;
  required?: boolean;
}

export interface McpPromptView {
  /** Tên đầy đủ không có dấu gạch chéo đầu: `mcp__<server>__<prompt>`. */
  qualifiedName: string;
  server: string;
  name: string;
  description?: string;
  arguments: readonly McpPromptArgumentView[];
}

export interface McpPromptResolution {
  qualifiedName: string;
  server: string;
  prompt: string;
  description?: string;
  text: string;
  attachments?: Attachment[];
}

export interface McpManagedServer {
  name: string;
  transport: 'stdio' | 'http';
  source: 'manual' | 'registry' | 'recommended' | 'plugin';
  enabled: boolean;
  connection: McpConnectionState;
  auth: {
    state: 'not-required' | 'unknown' | 'needs-login' | 'authorized' | 'expired';
    scopes?: string[];
    method?: 'github-pat';
    issue?: McpOAuthIssue;
  };
  installation: {
    state: 'unmanaged' | 'ready' | 'missing' | 'not-applicable';
    id?: string;
    packageName?: string;
    version?: string;
    integrity?: string;
    previousVersion?: string;
    rollbackCount?: number;
  };
  toolCount: number;
  promptCount?: number;
  tools: {name: string; description: string}[];
  endpoint?: string;
  diagnostic?: string;
  catalogId?: string;
  env?: McpManagedValue[];
  headers?: McpManagedValue[];
}
export interface McpManagerSnapshot {
  supported: boolean;
  configPath: string;
  servers: McpManagedServer[];
  problems: string[];
}
export type McpManagementAction =
  | {type: 'parse'; text: string}
  | {type: 'import-scan'}
  | {type: 'set-env'; name: string; env: Record<string, string | null>; secrets?: Record<string, string>}
  | {type: 'set-headers'; name: string; headers: Record<string, string | null>; secrets?: Record<string, string>}
  | {type: 'secure-env'; name: string}
  | {
      type: 'add';
      name: string;
      config: McpServerConfiguration;
      secrets?: Record<string, string>;
      previewOriginName?: string;
      source?: 'manual' | 'registry' | 'recommended';
      catalogId?: string;
    }
  | {type: 'edit'; name: string; config: McpServerConfiguration; secrets?: Record<string, string>}
  | {type: 'remove'; name: string}
  | {type: 'enable' | 'disable' | 'logout' | 'reconnect' | 'doctor'; name: string}
  /** PAT cung cấp chỉ được chấp nhận cho endpoint GitHub MCP chính thức. */
  | {type: 'login'; name: string; bearer?: string}
  | {type: 'credentials'; name: string; bearer: string | null; expectedEndpoint?: string}
  | {type: 'search'; query: string; cursor?: string}
  | {type: 'recommended'}
  | {
      type: 'install';
      name: string;
      packageName: string;
      version: string;
      integrity?: string;
      lockfile?: unknown;
      bin?: string;
      catalogId?: string;
    }
  | {
      type: 'update';
      name: string;
      version: string;
      integrity?: string;
      lockfile?: unknown;
      bin?: string;
    }
  | {type: 'rollback'; name: string};
export interface McpManagementResult {
  snapshot: McpManagerSnapshot;
  message?: string;
  candidates?: McpImportCandidate[];
  problems?: string[];
  importSources?: McpImportSource[];
  entries?: McpCatalogItem[];
  nextCursor?: string;
  logout?: {
    localCleared: boolean;
    remoteRevoked: boolean;
    remoteStatus: 'revoked' | 'unsupported' | 'failed' | 'not-needed';
  };
}

export interface McpServersSnapshot {
  servers: {
    name: string;
    status: McpConnectionState;
    toolCount: number;
    source: string;
  }[];
  supported: {stdioManagement: boolean; oauthManagement: boolean};
}
