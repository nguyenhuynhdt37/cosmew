import {FutrynError} from '@cosmew/contracts';
import {PLUGIN_HELP} from '../../help-text';
import {defaultStateDirectory} from '../../shared/paths';
import {PluginManager} from '../manager/main';
import * as installActions from './actions-install';
import * as manageActions from './actions-manage';
import {createPluginRedactor, invalidPluginInput, parsePluginCliArgs} from './format';

export {PLUGIN_HELP};

type GeneralHandler = (ctx: installActions.PluginCliContext) => Promise<void> | void;
type TargetHandler = (ctx: installActions.PluginCliContext, target: string) => Promise<void> | void;

const GENERAL_HANDLERS: Record<string, GeneralHandler> = {
  list: manageActions.runPluginList,
  status: manageActions.runPluginList,
  recommended: installActions.runPluginRecommended,
  popular: installActions.runPluginRecommended,
  search: installActions.runPluginSearch,
  browse: installActions.runPluginSearch,
  doctor: manageActions.runPluginDoctor,
  import: installActions.runPluginImport,
  reload: manageActions.runPluginReload,
  update: manageActions.runPluginUpdate,
  marketplace: installActions.runPluginMarketplace,
  marketplaces: installActions.runPluginMarketplace,
};

const TARGET_HANDLERS: Record<string, TargetHandler> = {
  info: manageActions.runPluginInfo,
  get: manageActions.runPluginInfo,
  rollback: manageActions.runPluginRollback,
  install: installActions.runPluginInstall,
  add: installActions.runPluginInstall,
  uninstall: manageActions.makePluginToggleAction('uninstall'),
  remove: manageActions.makePluginToggleAction('uninstall'),
  rm: manageActions.makePluginToggleAction('uninstall'),
  enable: manageActions.makePluginToggleAction('enable'),
  disable: manageActions.makePluginToggleAction('disable'),
  revoke: manageActions.makePluginToggleAction('revoke'),
  untrust: manageActions.makePluginToggleAction('revoke'),
  trust: manageActions.runPluginTrust,
};

export async function pluginCli(argv: string[], stateDirectory?: string): Promise<void> {
  const redact = createPluginRedactor();
  try {
    const {values, positionals} = parsePluginCliArgs(argv);
    const command = positionals[0] ?? 'list';
    if (values.help || command === 'help') {
      process.stdout.write(`Usage: cosmew plugin <command>\n\n${PLUGIN_HELP}`);
      return;
    }
    const ctx: installActions.PluginCliContext = {
      manager: new PluginManager({
        directory: stateDirectory ?? defaultStateDirectory(),
        workspace: process.cwd(),
        redact,
      }),
      values,
      positionals,
      asJson: Boolean(values.json),
      ref: (values.ref ?? values.branch)?.trim() || undefined,
      subpath: (values.subpath ?? values.path)?.trim() || undefined,
      redact,
    };
    const generalHandler = GENERAL_HANDLERS[command];
    if (generalHandler) return await generalHandler(ctx);
    const target = positionals[1];
    if (!target || positionals.length !== 2) invalidPluginInput();
    const targetHandler = TARGET_HANDLERS[command];
    if (!targetHandler) invalidPluginInput(`Unknown plugin subcommand "${command}".`);
    await targetHandler(ctx, target);
  } catch (error) {
    if (error instanceof FutrynError) {
      error.message = redact(error.message);
      throw error;
    }
    const err = new FutrynError('INVALID_INPUT');
    err.message = redact(error instanceof Error ? error.message : 'Plugin command failed.');
    throw err;
  }
}
