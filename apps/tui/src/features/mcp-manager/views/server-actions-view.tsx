/** @jsxImportSource @opentui/solid */
import {createMemo} from 'solid-js';
import type {McpManagedServer, McpManagementAction} from '@cosmew/sdk';
import {useTerminalSize} from '../../../contexts/terminal-size';
import {useTranslateText} from '../../../contexts/ui-language';
import {OpenDialogSelect} from '../../../ui/dialog/open-dialog-select/main';
import type {OpenDialogStatusNotice} from '../../../ui/dialog/open-dialog';
import {buildServerActionOptions, buildServerActionsSubtitle} from '../logic/server-actions';
import {mcpServerDetailLines} from '../presentation';
import type {McpConfirmRequest} from '../types';

export interface McpServerActionsViewProps {
  server: McpManagedServer;
  configPath: string;
  staged: boolean;
  pending: boolean;
  width: number;
  embedded?: boolean;
  busy: boolean;
  notice?: OpenDialogStatusNotice;
  onRun: (action: McpManagementAction) => void;
  onConfirm: (request: McpConfirmRequest) => void;
  onOpenTools: () => void;
  onOpenEnv: (initialKey?: string) => void;
  onOpenAuth: () => void;
  onEdit: () => void;
  onClose: () => void;
}

/** Menu Server Actions kiểu OpenCode toàn viewport (được đẩy lên stack hộp thoại khi nhấn Enter). */
export function McpServerActionsView(props: McpServerActionsViewProps) {
  const tr = useTranslateText();
  const terminal = useTerminalSize();

  const options = createMemo(() =>
    buildServerActionOptions(
      {
        server: props.server,
        staged: props.staged,
        handlers: {
          onRun: props.onRun,
          onConfirm: props.onConfirm,
          onOpenTools: props.onOpenTools,
          onOpenEnv: props.onOpenEnv,
          onOpenAuth: props.onOpenAuth,
          onEdit: props.onEdit,
        },
      },
      tr,
    ),
  );

  const subtitle = () => buildServerActionsSubtitle(props.server, props.pending, tr);

  return (
    <OpenDialogSelect
      width={props.width}
      embedded={props.embedded}
      filterable={false}
      isActive={!props.busy}
      title={props.server.name}
      subtitle={subtitle()}
      closeLabel={tr('esc back', 'esc quay lại')}
      options={options()}
      notice={props.notice}
      detailLines={() =>
        mcpServerDetailLines(
          props.server,
          props.configPath,
          {
            staged: props.staged,
            compactHeight: (terminal().rows ?? 24) <= 16,
          },
          tr,
        )
      }
      onClose={props.onClose}
    />
  );
}
