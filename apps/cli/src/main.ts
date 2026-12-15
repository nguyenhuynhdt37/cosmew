import {resolve} from 'node:path';
import {
  BYPASS_PERMISSIONS_WARNING,
  CONTRACT_VERSION,
  FutrynError,
  isCodingModel,
  type ModelInfo,
} from '@cosmew/contracts';
import {fetchModelsDev} from '@cosmew/security';
import {version as COSMEW_VERSION} from '../package.json';
import {runBackendHost} from './backend/main';
import {withApplication} from './app/app-lifecycle';
import {resolvePermissionFlags} from './bootstrap/permission-flags';
import {chooseGatewayModel} from './cli/commands/auth-wizard';
import {runChatRepl} from './cli/commands/chat-repl';
import {hooksCli} from './cli/commands/hooks-cli';
import {handleAccountsCommand, handleAuthCommand, login, loginGatewayUrl} from './cli/commands/login-command';
import {
  check,
  connectUserMcp,
  fail,
  isActiveEpipeBroken,
  mcpReportView,
  output,
  parseMainArgs,
  progress,
  setActiveEpipeGuard,
  str,
  writeStdout,
} from './cli/commands/main-options';
import {mcpCli} from './cli/commands/mcp-cli';
import {pluginCli} from './cli/commands/plugin-cli';
import {handleProvidersCommand} from './cli/commands/providers-cli';
import {handleThemesCli} from './cli/commands/themes-cli';
import {runTuiWithBackendProcess, runTuiWithBackgroundMcp} from './cli/commands/tui-launcher';
import {execCli} from './cli/exec/cli';
import {extractSubcommand, resolveDisplayModeFlag} from './cli/interactive/options';
import {CLI_HELP} from './help-text';
import {ask} from './shared/input';
import {installStdoutEpipeGuard, isBrokenPipeError, reportCliFailure} from './shared/startup-error';

// Suppress third-party raw warning output; diagnostics are normalized by Cosmew.
(globalThis as typeof globalThis & {AI_SDK_LOG_WARNINGS: boolean}).AI_SDK_LOG_WARNINGS = false;

const HELP = CLI_HELP;

async function main() {
  const mainController = new AbortController();
  const epipe = installStdoutEpipeGuard(mainController);
  setActiveEpipeGuard(epipe);
  try {
    if (process.argv[2] === '__backend') {
      await runBackendHost(process.argv.slice(3));
      return;
    }
    const sub = extractSubcommand(process.argv.slice(2));
    if (sub?.name === 'mcp') {
      await mcpCli(sub.args, mainController);
      return;
    }
    if (sub?.name === 'plugin') {
      await pluginCli(sub.args);
      return;
    }
    if (sub?.name === 'hooks' || sub?.name === 'hook') {
      await hooksCli(sub.args);
      return;
    }
    if (sub?.name === 'acp') {
      const {acpCli} = await import('./acp/cli');
      process.exitCode = await acpCli(sub.args);
      return;
    }
    if (sub?.name === 'web') {
      const {webCli} = await import('./web-companion/cli');
      process.exitCode = await webCli(sub.args);
      return;
    }
    if (sub?.name === 'exec') {
      process.exitCode = await execCli(sub.args);
      return;
    }
    if (sub?.name === 'update' || sub?.name === 'upgrade') {
      const {updateCli} = await import('./updater/cli');
      process.exitCode = await updateCli(sub.args);
      return;
    }
    const parsed = parseMainArgs(process.argv.slice(2));
    if (!parsed.ok) return reportCliFailure(parsed.error, parsed.exitCode);
    const {options, positionals} = parsed;
    const [group, action, argument] =
      str(options, 'resume') && (positionals.length === 0 || positionals[0] === 'tui')
        ? ['resume', str(options, 'resume'), undefined]
        : positionals;
    if (options.help || group === 'help') {
      writeStdout(HELP);
      return;
    }
    if (options.version || options.V || group === 'version') {
      writeStdout(
        options.json
          ? JSON.stringify({name: 'cosmew', version: COSMEW_VERSION, contractVersion: CONTRACT_VERSION}) + '\n'
          : `cosmew ${COSMEW_VERSION}\n`,
      );
      return;
    }
    const display = resolveDisplayModeFlag(options);
    if (display.invalid) return reportCliFailure(new FutrynError('INVALID_INPUT'), 64);
    const launchPermissions = resolvePermissionFlags(options);
    if (launchPermissions.mode === 'bypassPermissions') process.stderr.write(`${BYPASS_PERMISSIONS_WARNING}\n`);
    const useBackendProcess =
      process.stdin.isTTY &&
      process.stdout.isTTY &&
      (options.standalone === true ||
        process.env.COSMEW_STANDALONE === '1' ||
        options['backend-process'] === true ||
        process.env.COSMEW_BACKEND_PROCESS !== '0');
    const isTuiCommandGroup =
      ['login', 'connect', 'model', 'config', 'permissions', 'resume', 'clear'].includes(group ?? '') &&
      !(group === 'model' && action === 'doctor') &&
      !(group === 'login' && (str(options, 'provider') || (action && /^https?:\/\//i.test(action.trim()))));
    const isBareTui = !group && (options.continue === true || (process.stdin.isTTY && process.stdout.isTTY));
    const isExplicitTui = group === 'tui' || options.tui === true;
    if (useBackendProcess && (isTuiCommandGroup || isBareTui || isExplicitTui)) {
      const initialCommand = isExplicitTui
        ? action
          ? `/${action}`
          : undefined
        : isTuiCommandGroup && group
          ? `/${group}${action ? ' ' + action : ''}`
          : undefined;
      await runTuiWithBackendProcess(options, {
        initialCommand,
        account: str(options, 'account'),
        model: str(options, 'model'),
        ...(display.mode ? {displayMode: display.mode} : {}),
        continueLatest: options.continue === true && !str(options, 'resume'),
      });
      return;
    }
    await withApplication(
      {
        controller: mainController,
        services: {permissions: launchPermissions},
        destroyStdinOnInterrupt: !(isTuiCommandGroup || isBareTui || isExplicitTui),
      },
      async (app, signal) => {
        const account = () => app.resolveAccount(str(options, 'account'));
        if (group === 'usage' || group === 'cost' || group === 'context') {
          const {reportRows} = await import('@cosmew/tui');
          const client = app.createFutrynClient(resolve('.'));
          if (action) client.resumeSession(action);
          output(
            app,
            reportRows(client, group === 'context' ? 'context' : 'usage', '', true).join('\n'),
            !!options.json,
          );
        } else if (group === 'status') {
          const client = app.createFutrynClient(resolve('.'));
          if (action) client.resumeSession(action);
          const status = client.status();
          output(
            app,
            {
              usage: client.usage(),
              context: client.context(),
              reasoningEffort: status.reasoningEffort,
              sessionId: status.activeSessionId,
              account: status.activeAccount?.alias ?? null,
              provider: status.activeProvider?.id ?? null,
              model: status.selection?.modelId ?? null,
              permissionMode: status.permissionMode,
              sandbox: status.sandbox,
              validatedAt: status.activeAccount?.validatedAt ?? null,
              connectivity: 'Historical validation only; run doctor for a live check.',
              capabilities: status.capabilities,
            },
            !!options.json,
          );
        } else if (group === 'doctor') {
          output(app, await app.createFutrynClient(resolve('.')).diagnose(signal), !!options.json);
        } else if (group === 'mcp') {
          if (action && action !== 'list') throw new FutrynError('INVALID_INPUT');
          const report = await connectUserMcp(app, signal, true);
          if (report) output(app, mcpReportView(report), !!options.json);
        } else if (['plugin', 'plugins', 'compact'].includes(group ?? '')) {
          throw new FutrynError('UNSUPPORTED');
        } else if (group === 'logout') {
          await app.accounts.logout(account().id, true);
          output(app, 'Logged out locally; remote keys require provider-console revocation.');
        } else if (group === 'login' && action && /^https?:\/\//i.test(action.trim())) {
          await loginGatewayUrl(app, action, options, signal, chooseGatewayModel);
        } else if (group === 'login' && str(options, 'provider')) {
          await login(app, options, signal);
        } else if (
          (['login', 'connect', 'model', 'config', 'permissions', 'resume', 'clear'].includes(group ?? '') &&
            !(group === 'model' && action === 'doctor')) ||
          (!group && (options.continue === true || (process.stdin.isTTY && process.stdout.isTTY)))
        ) {
          await runTuiWithBackgroundMcp(app, signal, {
            initialCommand: group ? `/${group}${action ? ' ' + action : ''}` : undefined,
            account: str(options, 'account'),
            model: str(options, 'model'),
            ...(display.mode ? {displayMode: display.mode} : {}),
            continueLatest: options.continue === true && !str(options, 'resume'),
          });
        } else if (group === 'exit') {
          return;
        } else if (group === 'providers') {
          await handleProvidersCommand(app, action, argument, options, signal, account);
        } else if (group === 'auth') {
          await handleAuthCommand(app, action, options, signal, account);
        } else if (group === 'accounts') {
          await handleAccountsCommand(app, action, argument, options);
        } else if (group === 'models') {
          const a = account();
          const catalog = app.catalog(a);
          if (action === 'add')
            output(app, catalog.manual(argument ?? str(options, 'model') ?? fail()), !!options.json);
          else if (action === 'sync-metadata') {
            if (options.offline) throw new FutrynError('INVALID_INPUT');
            const metadata = await progress('Fetching advisory metadata', () => fetchModelsDev(signal));
            catalog.enrichModelsDev(metadata);
            output(app, 'Advisory metadata updated; model capabilities remain unverified.');
          } else {
            const result = options.offline
              ? {models: catalog.cached(), stale: true, warning: 'Offline cache; availability unverified.'}
              : await progress('Discovering models', () => app.discoverModels(a, signal));
            let models = action === 'search' ? catalog.search(argument ?? '', result.models) : result.models;
            if (!options.all && action !== 'info') {
              const state = app.settings.read();
              const selected = (options.project ? state.projects[resolve('.')] : undefined) ?? state.selection;
              models = models.filter(m =>
                isCodingModel(m, selected?.accountId === a.id ? selected.modelId : undefined),
              );
            }
            const capability = str(options, 'capability');
            if (capability) {
              if (!['text', 'tools', 'streaming', 'vision', 'reasoning'].includes(capability)) fail();
              models = models.filter(
                m => m.capabilities[capability as keyof ModelInfo['capabilities']] === 'supported',
              );
            }
            if (action === 'list' || action === 'search') output(app, {...result, models}, !!options.json);
            else if (action === 'info' || action === 'select') {
              const id = argument ?? str(options, 'model') ?? (process.stdin.isTTY ? await ask('Model ID') : fail());
              const model = models.find(m => m.id === id);
              if (!model) throw new FutrynError('NOT_FOUND');
              output(
                app,
                action === 'select' ? app.router.select(a, model, options.project ? resolve('.') : undefined) : model,
                !!options.json,
              );
            } else {
              fail();
            }
          }
        } else if (group === 'model' && action === 'doctor') {
          const a = account();
          const selected = app.settings.read().selection;
          output(
            app,
            {
              selected,
              account: a.alias,
              protocol: app.registry.get(a.providerId).protocol,
              check: await progress('Diagnosing connection', () => check(app, a, signal, !!options.generate)),
              fallback: 'disabled',
              tools: 'disabled',
              subscriptionAuth: app.registry.get(a.providerId).auth === 'oauth' ? 'oauth' : 'api-key',
            },
            !!options.json,
          );
        } else if (group === 'themes' || group === 'theme') {
          await handleThemesCli(app, action, argument, options, output);
        } else if (group === 'tui' || options.tui) {
          await runTuiWithBackgroundMcp(app, signal, {
            initialCommand: action ? `/${action}` : undefined,
            account: str(options, 'account'),
            model: str(options, 'model'),
            ...(display.mode ? {displayMode: display.mode} : {}),
            continueLatest: options.continue === true && !str(options, 'resume'),
          });
        } else if (!group || group === 'chat' || group === 'run') {
          await runChatRepl(app, options, signal, group === 'run');
        } else {
          fail();
        }
      },
    );
  } finally {
    setActiveEpipeGuard(undefined);
    epipe.dispose();
  }
}

main().catch(error => {
  if (isActiveEpipeBroken() || isBrokenPipeError(error)) {
    process.exitCode = 0;
    return;
  }
  return reportCliFailure(error);
});
