import type {McpManagedServer, McpManagerSnapshot} from '@cosmew/sdk';

export interface SetupProps {
  width: number;
  embedded?: boolean;
  snapshot: McpManagerSnapshot | undefined;
  readClipboard?: () => Promise<string | undefined>;
  onSnapshot: (snapshot: McpManagerSnapshot) => void;
  onAdded: (server: McpManagedServer, options?: {connectAttempted?: boolean}) => void;
  onBack: () => void;
}
