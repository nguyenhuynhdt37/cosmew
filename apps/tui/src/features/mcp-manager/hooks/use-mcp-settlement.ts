import type {Setter} from 'solid-js';
import type {McpManagedServer, McpManagementAction, McpManagerSnapshot} from '@cosmew/sdk';
import type {McpTranslate} from '../copy';
import {describeMcpProblem} from '../diagnose';
import type {McpOpenTab} from '../views/mcp-studio-tabs';
import type {McpStep} from '../types';

export interface McpSettlementDeps {
  tr: McpTranslate;
  stack: {
    current: () => McpStep;
    pop: () => void;
    reset: (step: McpStep) => void;
  };
  setRootTab: Setter<McpOpenTab>;
  setReturnServerName: Setter<string | undefined>;
  setRecommendedLoaded: Setter<boolean>;
  setJustAdded: Setter<string[]>;
  setMessage: Setter<string>;
  setNoticeTone: Setter<'info' | 'success' | 'error'>;
  openEnvFor: (serverName: string, initialKey?: string) => void;
  openAuthFor: (serverName: string, autoTriggered?: boolean, replace?: boolean) => void;
}

export function createMcpSettlement(deps: McpSettlementDeps) {
  const {tr} = deps;

  const handlePostConnect = (
    server: McpManagedServer | undefined,
    opts?: {fromRoot?: boolean; fallbackMsg?: string},
  ) => {
    if (!server) {
      deps.stack.reset({kind: 'root'});
      deps.setRootTab('Installed');
      return;
    }
    deps.setReturnServerName(server.name);
    const problem = describeMcpProblem(server, tr);
    if (problem?.fixAction === 'values') {
      const missingKey = /^Missing value for (.+)$/i.exec(server.diagnostic ?? '')?.[1];
      if (!opts?.fromRoot) {
        deps.stack.reset({kind: 'root'});
        deps.setRootTab('Installed');
      }
      deps.openEnvFor(server.name, missingKey);
      return;
    }
    if (
      server.transport === 'http' &&
      (server.connection === 'needs-auth' ||
        ['needs-login', 'expired'].includes(server.auth.state) ||
        problem?.fixAction === 'sign-in')
    ) {
      if (!opts?.fromRoot) {
        deps.stack.reset({kind: 'root'});
        deps.setRootTab('Installed');
      }
      deps.openAuthFor(server.name, !opts?.fromRoot);
      return;
    }

    if (!opts?.fromRoot) {
      deps.stack.reset({kind: 'root'});
      deps.setRootTab('Installed');
    }
    if (server.connection === 'connected') {
      deps.setNoticeTone('success');
      deps.setMessage(
        tr(
          `✔ ${server.name} is connected (${server.toolCount} tools ready).`,
          `✔ ${server.name} đã kết nối (${server.toolCount} công cụ sẵn sàng).`,
        ),
      );
    } else if (opts?.fallbackMsg) {
      deps.setNoticeTone('info');
      deps.setMessage(opts.fallbackMsg);
    }
  };

  const onActionSettled = (action: McpManagementAction, latest: McpManagerSnapshot, server?: McpManagedServer) => {
    if (action.type === 'recommended') deps.setRecommendedLoaded(true);

    const currentStep = deps.stack.current();

    if (action.type === 'add' || action.type === 'install') {
      const added = latest.servers.find(item => item.name === action.name);
      if (added) {
        if (!added.enabled) {
          deps.setJustAdded(prev => (prev.includes(added.name) ? prev : [...prev, added.name]));
        }
        const connectAttempted = action.type === 'install' || action.config.enabled !== false;
        if (connectAttempted) {
          handlePostConnect(added);
        } else {
          deps.stack.reset({kind: 'root'});
          deps.setRootTab('Installed');
          deps.setReturnServerName(added.name);
          deps.setNoticeTone('info');
          deps.setMessage(
            tr(
              `Saved ${added.name}. Press Space to connect or Enter for actions.`,
              `Đã lưu ${added.name}. Nhấn Space để kết nối hoặc Enter để xem thao tác.`,
            ),
          );
        }
      } else {
        deps.stack.reset({kind: 'root'});
        deps.setRootTab('Installed');
      }
      return;
    }

    if (action.type === 'remove') {
      deps.stack.reset({kind: 'root'});
      deps.setRootTab('Installed');
      return;
    }

    if (action.type === 'edit' || action.type === 'credentials') {
      if (currentStep.kind === 'confirm') deps.stack.pop();
      return;
    }

    if ((action.type === 'enable' || action.type === 'reconnect') && server) {
      if (server.enabled) {
        deps.setJustAdded(prev => prev.filter(name => name !== server.name));
      }
      if (currentStep.kind === 'server-error') {
        const problem = describeMcpProblem(server, tr);
        if (server.connection === 'connected') {
          deps.stack.reset({kind: 'root'});
          deps.setRootTab('Installed');
          deps.setReturnServerName(server.name);
          deps.setNoticeTone('success');
          deps.setMessage(
            tr(
              `✔ ${server.name} is connected (${server.toolCount} tools ready).`,
              `✔ ${server.name} đã kết nối (${server.toolCount} công cụ sẵn sàng).`,
            ),
          );
        } else if (problem?.fixAction === 'values') {
          const missingKey = /^Missing value for (.+)$/i.exec(server.diagnostic ?? '')?.[1];
          deps.openEnvFor(server.name, missingKey);
        } else if (
          server.transport === 'http' &&
          (server.connection === 'needs-auth' ||
            ['needs-login', 'expired'].includes(server.auth.state) ||
            problem?.fixAction === 'sign-in')
        ) {
          deps.openAuthFor(server.name, false, true);
        }
        return;
      }
      if (currentStep.kind === 'root') {
        handlePostConnect(server, {fromRoot: true});
        return;
      }
      if (currentStep.kind === 'server-actions') {
        const problem = describeMcpProblem(server, tr);
        if (problem?.fixAction === 'values') {
          const missingKey = /^Missing value for (.+)$/i.exec(server.diagnostic ?? '')?.[1];
          deps.openEnvFor(server.name, missingKey);
        } else if (
          server.transport === 'http' &&
          (server.connection === 'needs-auth' ||
            ['needs-login', 'expired'].includes(server.auth.state) ||
            problem?.fixAction === 'sign-in')
        ) {
          deps.openAuthFor(server.name, false);
        } else if (server.connection === 'connected') {
          deps.setNoticeTone('success');
          deps.setMessage(
            tr(
              `✔ ${server.name} is connected (${server.toolCount} tools ready).`,
              `✔ ${server.name} đã kết nối (${server.toolCount} công cụ sẵn sàng).`,
            ),
          );
        }
      }
    }
  };

  return {handlePostConnect, onActionSettled};
}
