import type {Dispatch, RefObject, SetStateAction} from 'react';
import {toast} from 'sonner';
import type {Locale} from '@/lib/site-config';
import {
  buildMcpDoctorReport,
  createSubagentTask,
  sendSubagentFollowUp,
  type McpServerItem,
  type TuiRuntimeState,
} from '@/lib/tui/main';
import type {FollowUpNotice, ShowcaseStateSnapshot} from './types';

export interface McpTasksActionsDeps {
  locale: Locale;
  runtime: TuiRuntimeState;
  taskInstructInput: string;
  stateRef: RefObject<ShowcaseStateSnapshot>;
  setRuntime: Dispatch<SetStateAction<TuiRuntimeState>>;
  setSelectedTaskId: Dispatch<SetStateAction<string>>;
  setTaskInstructInput: Dispatch<SetStateAction<string>>;
  setFollowUpNotice: Dispatch<SetStateAction<FollowUpNotice | null>>;
}

export function createMcpTasksActions(deps: McpTasksActionsDeps) {
  const {
    locale,
    runtime,
    taskInstructInput,
    stateRef,
    setRuntime,
    setSelectedTaskId,
    setTaskInstructInput,
    setFollowUpNotice,
  } = deps;
  const isVi = locale === 'vi';

  const handleToggleMcpServer = (serverId: string) =>
    setRuntime(prev => ({
      ...prev,
      mcpServers: prev.mcpServers.map(srv => (srv.id === serverId ? {...srv, enabled: !srv.enabled} : srv)),
    }));

  const handleDoctorMcpServer = (srv: McpServerItem) =>
    setRuntime(prev => ({
      ...prev,
      mcpDoctorReport: buildMcpDoctorReport(prev.mcpServers, srv.name, locale),
    }));

  const handleMcpOAuthRefresh = (server: McpServerItem) => {
    const line = isVi
      ? `${server.name}: Đã làm mới OAuth PKCE token & lưu vào OS Keyring (hết hạn sau 3600s)`
      : `${server.name}: Refreshed OAuth PKCE token in OS Keyring (expires in 3600s)`;
    setRuntime(prev => ({
      ...prev,
      mcpServers: prev.mcpServers.map(srv => (srv.id === server.id ? {...srv, enabled: true} : srv)),
      mcpDoctorReport: {server: server.name, ok: true, line},
    }));
    toast.success(isVi ? `Đã làm mới OAuth: ${server.name}` : `OAuth refreshed: ${server.name}`);
  };

  const handleInstallRegistryMcp = (candidate: McpServerItem) => {
    setRuntime(prev => {
      if (prev.mcpServers.some(s => s.id === candidate.id)) return prev;
      return {
        ...prev,
        mcpServers: [...prev.mcpServers, candidate],
        mcpDoctorReport: {
          server: candidate.name,
          ok: true,
          line: isVi
            ? `Đã cài '${candidate.name}' từ MCP Registry vào ~/.cosmew/mcp.json (${candidate.toolsCount} công cụ)`
            : `Installed '${candidate.name}' from MCP Registry into ~/.cosmew/mcp.json (${candidate.toolsCount} tools)`,
        },
      };
    });
    toast.success(`+ ${candidate.name}`);
  };

  const handleRemoveRegistryMcp = (serverId: string) =>
    setRuntime(prev => ({...prev, mcpServers: prev.mcpServers.filter(s => s.id !== serverId)}));

  const handleSpawnSubagentTask = () => {
    const newTask = createSubagentTask(runtime.tasks, {
      target: isVi ? 'code-auditor (chế độ plan)' : 'code-auditor (plan)',
      status: 'inspecting',
      elapsedSec: 0.4,
      parentTurn: runtime.turnCount,
      logs: id =>
        isVi
          ? [
              `[subagent:${id}] khởi chạy trong ngữ cảnh /plan chỉ đọc cô lập`,
              '[read] packages/core/src/tool-dispatcher.ts (dòng 1-64)',
              'Đang chờ chỉ thị tiếp [i] hoặc hoàn tất kiểm tra...',
            ]
          : [
              `[subagent:${id}] started in isolated /plan read-only context`,
              '[read] packages/core/src/tool-dispatcher.ts (lines 1-64)',
              'Awaiting follow-up instruction [i] or completing audit...',
            ],
    });
    setRuntime(prev => ({...prev, tasks: [...prev.tasks, newTask]}));
    setSelectedTaskId(newTask.id);
    setFollowUpNotice(null);
    toast.success(isVi ? `Đã phái ${newTask.id}` : `${newTask.id} spawned`);
  };

  const handleStopTask = (taskId: string) => {
    setRuntime(prev => ({
      ...prev,
      tasks: prev.tasks.map(task =>
        task.id === taskId
          ? {
              ...task,
              status: 'stopped',
              logs: [...task.logs, isVi ? '[x] Đã dừng theo lệnh người dùng.' : '[x] Stopped by user command.'],
            }
          : task,
      ),
    }));
  };

  const handleInstructTask = (taskId: string) => {
    const res = sendSubagentFollowUp(stateRef.current.runtime.tasks, taskId, taskInstructInput, locale);
    if (!res.accepted) {
      setFollowUpNotice({taskId, tone: 'warn', text: res.notice});
      toast.warning(res.notice);
      return;
    }
    setTaskInstructInput('');
    setRuntime(prev => ({...prev, tasks: res.tasks}));
    setFollowUpNotice({taskId, tone: 'success', text: res.notice});
  };

  return {
    handleToggleMcpServer,
    handleDoctorMcpServer,
    handleMcpOAuthRefresh,
    handleInstallRegistryMcp,
    handleRemoveRegistryMcp,
    handleSpawnSubagentTask,
    handleStopTask,
    handleInstructTask,
  };
}
