/** @jsxImportSource @opentui/solid */
import {Match, Show, Switch} from 'solid-js';
import {AuthWizard} from '../form/auth-wizard-view';
import {EnvEditor} from '../form/env-editor-view';
import {buildEditServerForm} from '../form/server-form-builders';
import type {McpStep} from '../types';
import type {McpManagerState} from '../hooks/use-mcp-manager';
import {McpRootViews} from './root-views';
import {McpServerActionsView} from './server-actions-view';
import {McpServerErrorView, McpServerToolsView} from './server-info-views';
import {McpSetupSteps} from './setup-steps';

export interface McpStepRouterProps {
  manager: McpManagerState;
  embedded?: boolean;
  readClipboard?: () => Promise<string | undefined>;
}

export function McpStepRouter(props: McpStepRouterProps) {
  return (
    <Switch
      fallback={<McpSetupSteps manager={props.manager} embedded={props.embedded} readClipboard={props.readClipboard} />}
    >
      <Match when={props.manager.stack.current().kind === 'root'}>
        <McpRootViews manager={props.manager} embedded={props.embedded} readClipboard={props.readClipboard} />
      </Match>

      <Match when={props.manager.stack.current().kind === 'server-actions' ? props.manager.stack.current() : undefined}>
        {step => {
          const stepData = () => step() as Extract<McpStep, {kind: 'server-actions'}>;
          const srv = () => props.manager.serverByName(stepData().serverName);
          return (
            <Show when={srv()}>
              {server => (
                <McpServerActionsView
                  server={server()}
                  configPath={props.manager.snapshot()?.configPath ?? ''}
                  staged={props.manager.justAdded().includes(server().name) && !server().enabled}
                  pending={props.manager.actions.pendingServers().has(server().name)}
                  width={props.manager.size.width}
                  embedded={props.embedded}
                  busy={props.manager.task.busy()}
                  notice={props.manager.rootNotice()}
                  onRun={action => props.manager.actions.run(action)}
                  onConfirm={request => props.manager.openConfirm(request)}
                  onOpenTools={() => props.manager.stack.push({kind: 'server-tools', serverName: server().name})}
                  onOpenEnv={initialKey => props.manager.openEnvFor(server().name, initialKey)}
                  onOpenAuth={() => props.manager.openAuthFor(server().name, false)}
                  onEdit={() => buildEditServerForm(server(), props.manager.formCallbacks, props.manager.tr)}
                  onClose={() => {
                    props.manager.setMessage('');
                    props.manager.stack.pop();
                  }}
                />
              )}
            </Show>
          );
        }}
      </Match>

      <Match when={props.manager.stack.current().kind === 'server-error' ? props.manager.stack.current() : undefined}>
        {step => {
          const stepData = () => step() as Extract<McpStep, {kind: 'server-error'}>;
          const srv = () => props.manager.serverByName(stepData().serverName);
          return (
            <Show when={srv()}>
              {server => (
                <McpServerErrorView
                  server={server()}
                  configPath={props.manager.snapshot()?.configPath ?? ''}
                  width={props.manager.size.width}
                  embedded={props.embedded}
                  busy={props.manager.task.busy()}
                  progress={props.manager.actions.progress() || undefined}
                  notice={props.manager.message() || undefined}
                  noticeTone={props.manager.noticeTone()}
                  onRetry={() => props.manager.actions.run({type: 'reconnect', name: server().name})}
                  onOpenEnv={initialKey => props.manager.openEnvFor(server().name, initialKey)}
                  onOpenAuth={() => props.manager.openAuthFor(server().name, false)}
                  onOpenActions={() => props.manager.stack.push({kind: 'server-actions', serverName: server().name})}
                  onClose={() => {
                    props.manager.setMessage('');
                    props.manager.stack.pop();
                  }}
                />
              )}
            </Show>
          );
        }}
      </Match>

      <Match when={props.manager.stack.current().kind === 'server-tools' ? props.manager.stack.current() : undefined}>
        {step => {
          const stepData = () => step() as Extract<McpStep, {kind: 'server-tools'}>;
          const srv = () => props.manager.serverByName(stepData().serverName);
          return (
            <Show when={srv()}>
              {server => (
                <McpServerToolsView
                  server={server()}
                  width={props.manager.size.width}
                  embedded={props.embedded}
                  readClipboard={props.readClipboard}
                  onClose={() => props.manager.stack.pop()}
                />
              )}
            </Show>
          );
        }}
      </Match>

      <Match when={props.manager.stack.current().kind === 'server-env' ? props.manager.stack.current() : undefined}>
        {step => {
          const stepData = () => step() as Extract<McpStep, {kind: 'server-env'}>;
          const srv = () => props.manager.serverByName(stepData().serverName);
          return (
            <Show when={srv()}>
              {server => (
                <EnvEditor
                  width={props.manager.size.width}
                  embedded={props.embedded}
                  server={server()}
                  initialKey={stepData().initialKey}
                  readClipboard={props.readClipboard}
                  onSnapshot={props.manager.acceptSnapshot}
                  onBack={() => {
                    const name = server().name;
                    props.manager.stack.pop();
                    const latest = props.manager.serverByName(name);
                    if (
                      latest &&
                      latest.transport === 'http' &&
                      (latest.connection === 'needs-auth' || ['needs-login', 'expired'].includes(latest.auth.state))
                    ) {
                      props.manager.openAuthFor(latest.name, false);
                    }
                  }}
                />
              )}
            </Show>
          );
        }}
      </Match>

      <Match when={props.manager.stack.current().kind === 'server-auth' ? props.manager.stack.current() : undefined}>
        {step => {
          const stepData = () => step() as Extract<McpStep, {kind: 'server-auth'}>;
          const srv = () => props.manager.serverByName(stepData().serverName);
          return (
            <Show when={srv()}>
              {server => (
                <AuthWizard
                  width={props.manager.size.width}
                  embedded={props.embedded}
                  server={server()}
                  autoTriggered={stepData().autoTriggered}
                  readClipboard={props.readClipboard}
                  onSnapshot={props.manager.acceptSnapshot}
                  onDone={msg => {
                    props.manager.setReturnServerName(server().name);
                    props.manager.stack.pop();
                    if (msg) {
                      props.manager.setNoticeTone('success');
                      props.manager.setMessage(msg);
                    }
                  }}
                  onBack={() => {
                    props.manager.setReturnServerName(server().name);
                    props.manager.stack.pop();
                  }}
                />
              )}
            </Show>
          );
        }}
      </Match>
    </Switch>
  );
}
