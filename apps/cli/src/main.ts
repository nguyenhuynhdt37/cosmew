import {BYPASS_PERMISSIONS_WARNING, CONTRACT_VERSION, FutrynError} from '@cosmew/contracts';
import {version as COSMEW_VERSION} from '../package.json';
import {withApplication} from './app/app-lifecycle';
import {resolvePermissionFlags} from './bootstrap/permission-flags';
import {chooseGatewayModel} from './commands/auth/custom-gateway';
import {loginGatewayUrl} from './commands/auth/gateway';
import {handleAccountsCommand, handleAuthCommand, login} from './commands/auth/login';
import {runChatRepl} from './commands/chat/repl';
import {resolveDisplayModeFlag, resolveMainLaunchPlan} from './commands/launch-options';
import {
  fail,
  isActiveEpipeBroken,
  output,
  parseMainArgs,
  setActiveEpipeGuard,
  str,
  writeStdout,
} from './commands/main-options';
import {handleModelDoctorCommand, handleModelsCommand} from './commands/models';
import {handleProvidersCommand} from './commands/providers';
import {routeStandaloneSubcommand} from './commands/router';
import {handleStatusCommand} from './commands/status';
import {handleThemesCli} from './commands/themes';
import {runTuiWithBackendProcess, runTuiWithBackgroundMcp} from './commands/tui-launcher';
import {CLI_HELP} from './help-text';
import {installStdoutEpipeGuard, isBrokenPipeError, reportCliFailure} from './shared/startup-error';

// Ẩn cảnh báo thô từ thư viện bên thứ ba; thông điệp chẩn đoán được Cosmew chuẩn hóa.
(globalThis as typeof globalThis & {AI_SDK_LOG_WARNINGS: boolean}).AI_SDK_LOG_WARNINGS = false;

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
    const plan = resolveMainLaunchPlan(options, positionals);
    const {group, action, argument} = plan;
    if (options.help || group === 'help') return writeStdout(CLI_HELP);
    if (options.version || options.V || group === 'version') {
      return writeStdout(
        options.json
          ? JSON.stringify({name: 'cosmew', version: COSMEW_VERSION, contractVersion: CONTRACT_VERSION}) + '\n'
          : `cosmew ${COSMEW_VERSION}\n`,
      );
    }
    const display = resolveDisplayModeFlag(options);
    if (display.invalid) return reportCliFailure(new FutrynError('INVALID_INPUT'), 64);
    const launchPermissions = resolvePermissionFlags(options);
    if (launchPermissions.mode === 'bypassPermissions') process.stderr.write(`${BYPASS_PERMISSIONS_WARNING}\n`);
    if (plan.useBackendProcess && plan.isTuiLaunch) {
      return runTuiWithBackendProcess(options, {
        ...plan.baseTui,
        initialCommand: plan.isExplicitTui ? plan.tuiCmd : plan.isTuiCommandGroup ? plan.groupCmd : undefined,
        ...(display.mode ? {displayMode: display.mode} : {}),
      });
    }
    await withApplication(
      {
        controller: mainController,
        services: {permissions: launchPermissions},
        destroyStdinOnInterrupt: !plan.isTuiLaunch,
      },
      async (app, signal) => {
        const account = () => app.resolveAccount(str(options, 'account'));
        if (await handleStatusCommand(app, group, action, options, signal)) return;
        if (group === 'plugins' || group === 'compact') throw new FutrynError('UNSUPPORTED');
        if (group === 'exit') return;
        if (group === 'logout') {
          await app.accounts.logout(account().id, true);
          return output(app, 'Logged out locally; remote keys require provider-console revocation.');
        }
        if (plan.isLoginGateway) return loginGatewayUrl(app, action!, options, signal, chooseGatewayModel);
        if (group === 'login' && str(options, 'provider')) return login(app, options, signal);
        if (plan.isTuiCommandGroup || plan.isBareTui)
          return await runTuiWithBackgroundMcp(app, signal, {
            ...plan.baseTui,
            initialCommand: plan.groupCmd,
            ...(display.mode ? {displayMode: display.mode} : {}),
          });
        if (group === 'providers') return handleProvidersCommand(app, action, argument, options, signal, account);
        if (group === 'auth') return handleAuthCommand(app, action, options, signal, account);
        if (group === 'accounts') return handleAccountsCommand(app, action, argument, options);
        if (group === 'models')
          return handleModelsCommand(app, action, argument, options, signal, account, positionals.slice(3));
        if (group === 'model' && action === 'doctor') return handleModelDoctorCommand(app, options, signal, account);
        if (group === 'themes' || group === 'theme') return handleThemesCli(app, action, argument, options, output);
        if (plan.isExplicitTui)
          return await runTuiWithBackgroundMcp(app, signal, {
            ...plan.baseTui,
            initialCommand: plan.tuiCmd,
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
