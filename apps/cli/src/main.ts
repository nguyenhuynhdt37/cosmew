import {BYPASS_PERMISSIONS_WARNING, CONTRACT_VERSION, FutrynError} from '@cosmew/contracts';
import {version as COSMEW_VERSION} from '../package.json';
import {withApplication} from './app/app-lifecycle';
import {resolvePermissionFlags} from './bootstrap/permission-flags';
import {chooseGatewayModel} from './cli/commands/auth-wizard';
import {runChatRepl} from './cli/commands/chat-repl';
import {handleAccountsCommand, handleAuthCommand, login, loginGatewayUrl} from './cli/commands/login-command';
import {
  fail,
  isActiveEpipeBroken,
  output,
  parseMainArgs,
  setActiveEpipeGuard,
  str,
  writeStdout,
} from './cli/commands/main-options';
import {handleModelDoctorCommand, handleModelsCommand} from './cli/commands/models-cli';
import {handleProvidersCommand} from './cli/commands/providers-cli';
import {handleStatusCommand} from './cli/commands/status-cli';
import {routeStandaloneSubcommand} from './cli/commands/subcommand-router';
import {handleThemesCli} from './cli/commands/themes-cli';
import {runTuiWithBackendProcess, runTuiWithBackgroundMcp} from './cli/commands/tui-launcher';
import {resolveDisplayModeFlag} from './cli/interactive/options';
import {CLI_HELP} from './help-text';
import {installStdoutEpipeGuard, isBrokenPipeError, reportCliFailure} from './shared/startup-error';

// Suppress third-party raw warning output; diagnostics are normalized by Cosmew.
(globalThis as typeof globalThis & {AI_SDK_LOG_WARNINGS: boolean}).AI_SDK_LOG_WARNINGS = false;

const TUI_COMMAND_GROUPS = new Set(['login', 'connect', 'model', 'config', 'permissions', 'resume', 'clear']);

async function main() {
  const mainController = new AbortController();
  const epipe = installStdoutEpipeGuard(mainController);
  setActiveEpipeGuard(epipe);
  try {
    const argv = process.argv.slice(2);
    if (await routeStandaloneSubcommand(argv, mainController)) return;

    const parsed = parseMainArgs(argv);
    if (!parsed.ok) return reportCliFailure(parsed.error, parsed.exitCode);
    const {options, positionals} = parsed;
    const [group, action, argument] =
      str(options, 'resume') && (positionals.length === 0 || positionals[0] === 'tui')
        ? ['resume', str(options, 'resume'), undefined]
        : positionals;
    if (options.help || group === 'help') return writeStdout(CLI_HELP);
    if (options.version || options.V || group === 'version')
      return writeStdout(
        options.json
          ? JSON.stringify({name: 'cosmew', version: COSMEW_VERSION, contractVersion: CONTRACT_VERSION}) + '\n'
          : `cosmew ${COSMEW_VERSION}\n`,
      );
    const display = resolveDisplayModeFlag(options);
    if (display.invalid) return reportCliFailure(new FutrynError('INVALID_INPUT'), 64);
    const launchPermissions = resolvePermissionFlags(options);
    if (launchPermissions.mode === 'bypassPermissions') process.stderr.write(`${BYPASS_PERMISSIONS_WARNING}\n`);
    const isTty = Boolean(process.stdin.isTTY && process.stdout.isTTY);
    const useBackendProcess =
      isTty &&
      (options.standalone === true ||
        options['backend-process'] === true ||
        process.env.COSMEW_STANDALONE === '1' ||
        process.env.COSMEW_BACKEND_PROCESS !== '0');
    const isLoginGateway = group === 'login' && Boolean(action && /^https?:\/\//i.test(action.trim()));
    const isTuiCommandGroup =
      TUI_COMMAND_GROUPS.has(group ?? '') &&
      !(group === 'model' && action === 'doctor') &&
      !(group === 'login' && (Boolean(str(options, 'provider')) || isLoginGateway));
    const isBareTui = !group && (options.continue === true || isTty);
    const isExplicitTui = group === 'tui' || options.tui === true;
    const isTuiLaunch = isTuiCommandGroup || isBareTui || isExplicitTui;
    const groupCmd = group ? `/${group}${action ? ` ${action}` : ''}` : undefined;
    const tuiCmd = action ? `/${action}` : undefined;
    const baseTui = {
      account: str(options, 'account'),
      model: str(options, 'model'),
      continueLatest: options.continue === true && !str(options, 'resume'),
    };
    if (useBackendProcess && isTuiLaunch)
      return runTuiWithBackendProcess(options, {
        ...baseTui,
        initialCommand: isExplicitTui ? tuiCmd : isTuiCommandGroup ? groupCmd : undefined,
        ...(display.mode ? {displayMode: display.mode} : {}),
      });

    await withApplication(
      {controller: mainController, services: {permissions: launchPermissions}, destroyStdinOnInterrupt: !isTuiLaunch},
      async (app, signal) => {
        const account = () => app.resolveAccount(str(options, 'account'));
        if (await handleStatusCommand(app, group, action, options, signal)) return;
        if (group === 'plugin' || group === 'plugins' || group === 'compact') throw new FutrynError('UNSUPPORTED');
        if (group === 'exit') return;
        if (group === 'logout') {
          await app.accounts.logout(account().id, true);
          return output(app, 'Logged out locally; remote keys require provider-console revocation.');
        }
        if (isLoginGateway) return loginGatewayUrl(app, action!, options, signal, chooseGatewayModel);
        if (group === 'login' && str(options, 'provider')) return login(app, options, signal);
        if (isTuiCommandGroup || isBareTui)
          return await runTuiWithBackgroundMcp(app, signal, {
            ...baseTui,
            initialCommand: groupCmd,
            ...(display.mode ? {displayMode: display.mode} : {}),
          });
        if (group === 'providers') return handleProvidersCommand(app, action, argument, options, signal, account);
        if (group === 'auth') return handleAuthCommand(app, action, options, signal, account);
        if (group === 'accounts') return handleAccountsCommand(app, action, argument, options);
        if (group === 'models') return handleModelsCommand(app, action, argument, options, signal, account);
        if (group === 'model' && action === 'doctor') return handleModelDoctorCommand(app, options, signal, account);
        if (group === 'themes' || group === 'theme') return handleThemesCli(app, action, argument, options, output);
        if (isExplicitTui)
          return await runTuiWithBackgroundMcp(app, signal, {
            ...baseTui,
            initialCommand: tuiCmd,
            ...(display.mode ? {displayMode: display.mode} : {}),
          });
        if (!group || group === 'chat' || group === 'run') return runChatRepl(app, options, signal, group === 'run');
        fail();
      },
    );
  } finally {
    setActiveEpipeGuard(undefined);
    epipe.dispose();
  }
}

main().catch(error => {
  if (isActiveEpipeBroken() || isBrokenPipeError(error)) process.exitCode = 0;
  else return reportCliFailure(error);
});
