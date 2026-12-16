/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import {useMcpManager} from './hooks/use-mcp-manager';
import type {McpManagerDialogProps} from './types';
import {DiscardForm} from './views/setup-ui';
import {McpStepRouter} from './views/step-router';

export type {McpManagerDialogProps} from './types';

/** Chỉ phục vụ hiển thị: mọi thao tác đều gọi qua SDK manager được tiêm vào, không tự chạy tiến trình. */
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
