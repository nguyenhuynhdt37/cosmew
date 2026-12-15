/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import type {JSX} from '@opentui/solid';
import type {DialogProps} from '../../ui/dialog/picker-dialog';
import type {McpStudioTab} from './mcp-studio-tabs';
import {DiscardForm} from './setup-ui';
import {useMcpManager} from './use-mcp-manager';
import {McpStepRouter} from './views/step-router';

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

/** Presentation only: all operations use the injected SDK manager, never a process launcher. */
export function McpManagerDialog(props: McpManagerDialogProps) {
  const manager = useMcpManager(props);

  return (
    <Show when={!manager.isFallback()} fallback={props.fallback}>
      <Show
        when={!manager.discardFormOpen()}
        fallback={
          <DiscardForm
            width={manager.size.width}
            embedded={props.embedded}
            title={manager.tr('Discard this draft?', 'Bỏ bản nháp này?')}
            keep={() => manager.setDiscardFormOpen(false)}
            discard={() => {
              manager.setDiscardFormOpen(false);
              manager.setMessage('');
              if (manager.stack.current().kind === 'server-form') manager.stack.pop();
            }}
          />
        }
      >
        <McpStepRouter manager={manager} embedded={props.embedded} readClipboard={props.readClipboard} />
      </Show>
    </Show>
  );
}
