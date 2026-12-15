import {homedir} from 'node:os';
import {resolve} from 'node:path';
import {SqliteSettings, openPrivateDatabase} from '@cosmew/persistence';
import {HookExecutor, type CommandRuntime} from '@cosmew/tools';
import {createCommandRuntime} from '../../permissions/commands';
import {FilePermissionSettings} from '../../permissions/main';
import {sandboxConfigFromSettings} from '../../permissions/sandbox-config';
import {PluginManager} from '../../plugins/manager/main';
import {defaultStateDirectory} from '../../shared/paths';
import {HooksManager, type PluginHooksEntry} from '../main';
import type {TextRedact} from './format';

export interface HooksCliOptions {
  stateDirectory?: string;
  workspace?: string;
  pluginHooks?: () => PluginHooksEntry[];
}

export function createHooksCliRuntime(cliOptions: HooksCliOptions, redact: TextRedact) {
  const stateDirectory = cliOptions.stateDirectory ?? defaultStateDirectory();
  const workspace = resolve(cliOptions.workspace ?? process.cwd());
  const db = openPrivateDatabase(stateDirectory);
  const permissionSettings = new FilePermissionSettings({workspace, stateDirectory, store: new SqliteSettings(db)});
  let runtime: CommandRuntime | undefined;
  const hookExecutor = new HookExecutor({
    workspace,
    stateDirectory,
    getSettings: () => permissionSettings.snapshot(),
    getPermissionMode: () => 'default',
    redact,
    commands: () => (runtime ??= createCommandRuntime(workspace, stateDirectory)),
    getSandboxConfig: () =>
      sandboxConfigFromSettings(permissionSettings.snapshot(), 'default', workspace, process.env.HOME ?? homedir()),
  });
  const pluginHooks =
    cliOptions.pluginHooks ??
    (() => new PluginManager({directory: stateDirectory, workspace, redact}).allPluginHooks());
  const manager = new HooksManager({
    permissionSettings,
    hookExecutor,
    workspace,
    getPermissionMode: () => 'default',
    pluginHooks,
    redact,
  });
  return {
    manager,
    dispose: async () => {
      await hookExecutor.shutdown().catch(() => undefined);
      await runtime?.shutdown?.().catch(() => undefined);
      db.close();
    },
  };
}
