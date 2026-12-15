/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, Show} from 'solid-js';
import type {McpManagedServer} from '@cosmew/sdk';
import {useTranslateText} from '../../../contexts/ui-language';
import {
  OpenDialogErrorDetails,
  type OpenDialogErrorAction,
  type OpenDialogErrorLine,
} from '../../../ui/dialog/open-dialog-error';
import {OpenDialogSelect} from '../../../ui/dialog/open-dialog-select/main';
import type {OpenDialogSelectOption} from '../../../ui/dialog/open-dialog-select/types';
import {buildServerErrorLines} from '../presentation-diagnostics';
import {shortPath} from '../types';

/** Full-viewport OpenDialogErrorDetails view for failed MCP servers with direct retry/env/auth shortcuts. */
export function McpServerErrorView(props: {
  server: McpManagedServer;
  configPath: string;
  width: number;
  embedded?: boolean;
  busy: boolean;
  progress?: string;
  notice?: string;
  noticeTone?: 'info' | 'success' | 'error';
  onRetry: () => void;
  onOpenEnv: (initialKey?: string) => void;
  onOpenAuth: () => void;
  onOpenActions: () => void;
  onClose: () => void;
}) {
  const tr = useTranslateText();
  const missingKey = createMemo(() => /^Missing value for (.+)$/i.exec(props.server.diagnostic ?? '')?.[1]);
  const formatted = createMemo(() =>
    buildServerErrorLines(
      props.server,
      props.configPath,
      {
        progress: props.progress,
        notice: props.notice,
        noticeTone: props.noticeTone,
      },
      tr,
    ),
  );

  const actions = createMemo<readonly OpenDialogErrorAction[]>(() => [
    {
      id: 'retry',
      title: tr('retry', 'thử lại'),
      keybind: 'ctrl+r',
      chord: 'ctrl+r',
      tone: 'accent',
      disabled: props.busy,
      onTrigger: props.onRetry,
    },
    {
      id: 'env',
      title: tr('env', 'biến môi trường'),
      keybind: 'ctrl+e',
      chord: 'ctrl+e',
      disabled: props.busy,
      onTrigger: () => props.onOpenEnv(missingKey()),
    },
    ...(props.server.transport === 'http'
      ? [
          {
            id: 'auth',
            title: tr('sign in', 'đăng nhập'),
            keybind: 'ctrl+l',
            chord: 'ctrl+l',
            tone: 'warning' as const,
            disabled: props.busy,
            onTrigger: props.onOpenAuth,
          },
        ]
      : []),
    {
      id: 'actions',
      title: tr('actions', 'thao tác'),
      keybind: 'ctrl+a',
      chord: 'ctrl+a',
      disabled: props.busy,
      onTrigger: props.onOpenActions,
    },
  ]);

  const subtitle = () =>
    [props.server.source === 'plugin' ? 'Plugin' : undefined, props.server.transport === 'http' ? 'HTTP' : 'stdio']
      .filter(Boolean)
      .join(' · ');

  return (
    <OpenDialogErrorDetails
      width={props.width}
      embedded={props.embedded}
      isActive={!props.busy}
      title={tr(`MCP server: ${props.server.name}`, `Máy chủ MCP: ${props.server.name}`)}
      subtitle={subtitle()}
      summary={formatted().summary}
      summaryTone="error"
      lines={formatted().lines}
      actions={actions()}
      onClose={props.onClose}
    />
  );
}

/** Full-viewport searchable tools list for an MCP server with full-description inspection via OpenDialogErrorDetails. */
export function McpServerToolsView(props: {
  server: McpManagedServer;
  width: number;
  embedded?: boolean;
  readClipboard?: () => Promise<string | undefined>;
  onClose: () => void;
}) {
  const tr = useTranslateText();
  const [inspected, setInspected] = createSignal<{name: string; description: string}>();

  const options = createMemo<readonly OpenDialogSelectOption<string>[]>(() =>
    props.server.tools.map(tool => ({
      id: `tool:${tool.name}`,
      value: tool.name,
      title: tool.name,
      description: tool.description || tr('No description provided.', 'Chưa có mô tả.'),
      searchText: `${tool.name} ${tool.description}`,
      detail: [tool.name, tool.description || tr('No description provided.', 'Chưa có mô tả.')],
      onSelect: () => setInspected(tool),
    })),
  );

  return (
    <Show
      when={!inspected()}
      fallback={
        <OpenDialogErrorDetails
          width={props.width}
          embedded={props.embedded}
          title={inspected()!.name}
          subtitle={tr(`${props.server.name} · Tool`, `${props.server.name} · Công cụ`)}
          summary={inspected()!.name}
          summaryTone="accent"
          lines={[inspected()!.description || tr('No description provided.', 'Chưa có mô tả.')]}
          onClose={() => setInspected(undefined)}
        />
      }
    >
      <OpenDialogSelect
        width={props.width}
        embedded={props.embedded}
        title={tr(`${props.server.name} · Tools`, `${props.server.name} · Công cụ`)}
        subtitle={tr(`${props.server.tools.length} tools`, `${props.server.tools.length} công cụ`)}
        placeholder={tr(`Search ${props.server.name} tools…`, `Tìm công cụ của ${props.server.name}…`)}
        closeLabel={tr('esc back', 'esc quay lại')}
        options={options()}
        emptyText={tr(
          'No tools loaded yet. Go back and connect or sign in first.',
          'Chưa nạp công cụ. Quay lại để kết nối hoặc đăng nhập.',
        )}
        selectLabel={tr('inspect', 'xem chi tiết')}
        readClipboard={props.readClipboard}
        onClose={props.onClose}
      />
    </Show>
  );
}

/** Full-viewport viewer for all MCP configuration problems without truncation. */
export function McpProblemsView(props: {
  problems: readonly string[];
  configPath: string;
  width: number;
  embedded?: boolean;
  busy: boolean;
  onRefresh: () => void;
  onClose: () => void;
}) {
  const tr = useTranslateText();
  const lines = createMemo<readonly OpenDialogErrorLine[]>(() => [
    ...props.problems.map((problem, index) => ({
      text: `${index + 1}. ${problem}`,
      tone: 'warning' as const,
    })),
    ...(props.configPath
      ? [{text: ''}, {text: tr(`Config: ${shortPath(props.configPath)}`, `Cấu hình: ${shortPath(props.configPath)}`)}]
      : []),
  ]);

  return (
    <OpenDialogErrorDetails
      width={props.width}
      embedded={props.embedded}
      isActive={!props.busy}
      title={tr('MCP configuration issues', 'Vấn đề cấu hình MCP')}
      subtitle={tr(
        `${props.problems.length} ${props.problems.length === 1 ? 'issue' : 'issues'}`,
        `${props.problems.length} vấn đề`,
      )}
      summary={tr(
        `Found ${props.problems.length} configuration ${props.problems.length === 1 ? 'issue' : 'issues'}`,
        `Phát hiện ${props.problems.length} vấn đề cấu hình`,
      )}
      summaryTone="warning"
      lines={lines()}
      actions={[
        {
          id: 'refresh',
          title: tr('refresh', 'làm mới'),
          keybind: 'ctrl+r',
          chord: 'ctrl+r',
          disabled: props.busy,
          onTrigger: props.onRefresh,
        },
      ]}
      onClose={props.onClose}
    />
  );
}
