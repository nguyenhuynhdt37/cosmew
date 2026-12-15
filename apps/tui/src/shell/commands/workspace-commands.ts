import {callClient} from '../../platform/client-call';
import {batchCommand, goalCommand, runScheduledCommand} from './automation-commands';
import {modeCommand} from './mode-commands';
import {pluginsCommand, reloadPluginsCommand} from './plugin-commands';
import type {CommandAction} from './types';

export const workspaceHandlers = {
  login: async ({host, args}) => {
    if (args) {
      await callClient(host.client, 'useAccount', args);
      host.reset();
      host.open('models');
    } else host.open('connect');
  },
  accounts: ({host, args}) => {
    host.open('accounts', args);
  },
  logout: ({host, args}) => {
    host.open('logout', args || host.client.status().activeAccount?.id);
  },
  'add-dir': async ({host, args}) => {
    const {client} = host;
    if (!args) {
      const dirs = client.permissionSettings().additionalDirectories;
      host.notice(
        dirs.length
          ? `Additional working directories (${dirs.length}): ${dirs.join(', ')}`
          : 'No additional working directories configured. Usage: /add-dir [--save] <path>',
      );
      return;
    }
    const trimmed = args.trim();
    if (trimmed === '--save') {
      host.notice('Usage: /add-dir [--save] <path>');
      return;
    }
    const savePrefix = /^--save(?:\s+(.*))?$/.exec(trimmed);
    const saveSuffix = /^(.+?)\s+--save$/.exec(trimmed);
    const persist = Boolean(savePrefix || saveSuffix);
    const rawTarget = (savePrefix?.[1] ?? saveSuffix?.[1] ?? trimmed).trim().replace(/^["']|["']$/g, '');
    if (!rawTarget || rawTarget === '--save') {
      host.notice('Usage: /add-dir [--save] <path>');
      return;
    }
    const added = await callClient(client, 'addAdditionalDirectory', rawTarget, {persist});
    host.notice(
      persist
        ? `Added working directory (saved to local settings): ${added}`
        : `Added working directory for this session: ${added}`,
    );
  },
  'reload-skills': async ({host}) => {
    const report = await callClient(host.client, 'reloadSkills');
    const errSuffix = report.errors.length
      ? ` (${report.errors.length} error${report.errors.length === 1 ? '' : 's'})`
      : '';
    host.notice(`Reloaded ${report.skills.length} skill${report.skills.length === 1 ? '' : 's'}${errSuffix}.`);
  },
  plugins: pluginsCommand,
  'reload-plugins': reloadPluginsCommand,
  goal: goalCommand,
  loop: async ({host, def, args}) => runScheduledCommand(host, def.handler, args),
  schedule: async ({host, def, args}) => runScheduledCommand(host, def.handler, args),
  batch: batchCommand,
  'setup-cloud': ({host, def}) => {
    const provider = def.command === '/setup-bedrock' ? 'bedrock' : 'vertex';
    host.open('connect', provider);
  },
  mode: modeCommand,
  exit: ({host}) => {
    host.exit();
  },
  unavailable: ({host, def}) => {
    host.notice(`Not implemented: ${def.command}`);
  },
} satisfies Record<string, CommandAction>;
