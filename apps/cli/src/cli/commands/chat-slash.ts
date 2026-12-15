import {resolve} from 'node:path';
import {FutrynError, parseGoalCommand} from '@cosmew/contracts';
import {isSlashCommandInput, SLASH_COMMANDS, type ParsedSlashCommand} from '@cosmew/sdk';
import type {Application} from '../../bootstrap/startup';
import type {ChatInput} from '../../shared/input';
import {loginWizard} from './auth-wizard';
import {accountView, login} from './login-command';
import {check, connectUserMcp, fail, mcpReportView, output, printGoal, type CliOptions} from './main-options';

export interface ChatSlashContext {
  app: Application;
  options: CliOptions;
  project: string | undefined;
  signal: AbortSignal;
  input: ChatInput;
  telemetryClient: () => ReturnType<Application['createFutrynClient']>;
  getConversation: () => ReturnType<Application['conversation']> | undefined;
  getConversationAccountId: () => string | undefined;
  setConversation: (
    conversation: ReturnType<Application['conversation']> | undefined,
    accountId: string | undefined,
  ) => void;
  getFastMode: () => boolean;
  setFastMode: (enabled: boolean) => void;
  clearConversation: () => void;
  resetConversation: (resumeTarget?: string) => void;
}

/** Handles slash commands in the line-based chat REPL. Returns true if handled, false to send as chat text. */
export async function handleChatSlashCommand(
  ctx: ChatSlashContext,
  line: string,
  text: string,
  parsedCommand: ParsedSlashCommand | null,
): Promise<boolean> {
  const {app, options, project, signal, input, telemetryClient, clearConversation, resetConversation} = ctx;
  if (parsedCommand?.definition?.unavailable) {
    output(app, parsedCommand.definition.unavailable);
  } else if (parsedCommand?.definition?.command === '/usage' || parsedCommand?.definition?.command === '/context') {
    const {reportRows} = await import('@cosmew/tui');
    output(
      app,
      reportRows(
        telemetryClient(),
        parsedCommand.definition.command.slice(1) as 'usage' | 'context',
        parsedCommand.args,
        true,
      ).join('\n'),
    );
  } else if (text === '/effort' || text.startsWith('/effort ')) {
    const client = telemetryClient();
    if (parsedCommand?.args && parsedCommand.args !== 'status')
      client.setReasoningEffort(parsedCommand.args === 'auto' ? 'default' : parsedCommand.args);
    output(app, {
      effort: client.status().reasoningEffort,
      available: client.status().activeModel?.reasoningEfforts ?? [],
    });
  } else if (parsedCommand?.definition?.handler === 'fast') {
    const args = parsedCommand.args.toLowerCase();
    const {fastModeSupported: supported} = telemetryClient().status();
    if (args !== 'status') {
      if (args && args !== 'on' && args !== 'off') throw new FutrynError('INVALID_INPUT');
      const enabled: boolean = args ? args === 'on' : !ctx.getFastMode();
      if (enabled && !supported) throw new FutrynError('UNSUPPORTED');
      ctx.setFastMode(enabled);
    }
    output(app, {fastMode: ctx.getFastMode() && supported, supported});
  } else if (parsedCommand?.definition?.handler === 'goal') {
    const command = parseGoalCommand(parsedCommand.args);
    if (command.action === 'error') {
      output(app, command.message);
      return true;
    }
    const client = telemetryClient();
    if (command.action === 'status') printGoal(app, client.goal());
    else if (command.action === 'pause') printGoal(app, client.pauseGoal());
    else if (command.action === 'clear') {
      output(app, client.clearGoal() ? 'Goal cleared.' : 'No active goal.');
    } else {
      client.setPromptsAvailable(false);
      if (client.workspaceTrusted()) client.setToolsEnabled(true);
      const stopProgress = client.observeGoal(event => {
        if (event.type === 'goal.turn.started') output(app, `Goal turn ${event.turn}/${event.goal.maxTurns}`);
        else if (event.type === 'goal.evaluated') {
          const verdict = event.goal.lastVerdict;
          if (verdict?.decision === 'continue') output(app, verdict.summary);
        }
      });
      try {
        const goal = command.action === 'start' ? client.startGoal(command.spec) : client.resumeGoal();
        printGoal(app, await client.waitForGoal(signal));
        ctx.setConversation(
          app.resumeConversation(goal.sessionId),
          app.conversations.get(goal.sessionId)?.selection.accountId,
        );
      } finally {
        stopProgress();
      }
    }
  } else if (text.startsWith('/resume ')) {
    const resumed = app.resumeConversation(parsedCommand!.args);
    ctx.setConversation(resumed, app.conversations.get(resumed.id)?.selection.accountId);
    ctx.setFastMode(false);
    output(app, 'Session resumed.');
  } else if (text === '/login' || text.startsWith('/login ') || text === '/connect') {
    clearConversation();
    await loginWizard(
      app,
      input,
      signal,
      a => check(app, a, signal),
      project,
      text.startsWith('/login ') ? text.slice(7) : undefined,
    );
    resetConversation();
  } else if (text === '/logout' || text.startsWith('/logout ')) {
    const target = text.startsWith('/logout ')
      ? text.slice(8)
      : (ctx.getConversationAccountId() ?? app.settings.read().activeAccountId);
    if (!target) output(app, 'Bạn đã đăng xuất. Gõ /login để đăng nhập lại.');
    else {
      const account = app.accounts.get(target);
      if (
        process.stdin.isTTY &&
        (await input.ask(`Sign out of ${account.alias}? Deletes the local credential. [y/N]`)).toLowerCase() !== 'y'
      ) {
        output(app, 'Cancelled.');
        return true;
      }
      if (account.id === ctx.getConversationAccountId() || account.id === app.settings.read().activeAccountId) {
        clearConversation();
      }
      await app.accounts.logout(account.id, true);
      output(app, `Đã đăng xuất ${account.alias} trên máy này. Gõ /login để đăng nhập lại.`);
    }
  } else if (text === '/status') {
    let selection = null;
    try {
      selection = app.router.resolve(project);
    } catch (e) {
      if (!(e instanceof FutrynError) || !['AUTH', 'POLICY'].includes(e.code)) throw e;
    }
    const {reportRows} = await import('@cosmew/tui');
    output(app, {
      accounts: accountView(app),
      selection,
      conversationId: ctx.getConversation()?.id ?? null,
      details: reportRows(telemetryClient(), 'status', '', true),
    });
  } else if (line.trim() === '/models') {
    output(app, await app.discoverModels(app.resolveAccount(), signal));
  } else if (text === '/accounts' || text.startsWith('/accounts ')) {
    output(app, accountView(app));
    const selected = text.startsWith('/accounts ')
      ? text.slice(10)
      : process.stdin.isTTY
        ? await input.ask('Account ID/alias (empty to keep current)')
        : '';
    if (selected) {
      clearConversation();
      app.accounts.use(selected);
      if (options.project)
        app.settings.update(s => {
          delete s.projects[resolve('.')];
        });
      resetConversation();
      output(
        app,
        ctx.getConversation()
          ? 'Account switched; started a fresh conversation.'
          : 'Tài khoản chưa có model. Gõ /login để chọn.',
      );
    }
  } else if (text.startsWith('/model ')) {
    const account = app.resolveAccount();
    const model = app
      .catalog(account)
      .cached()
      .find(m => m.id === text.slice(7));
    if (!model) throw new FutrynError('NOT_FOUND');
    app.router.select(account, model, project);
    resetConversation();
    output(app, 'Model switched; started a fresh conversation.');
  } else if (text === '/model') {
    output(app, 'Use /model in the Cosmew TUI to choose, or /model <model-id>.');
  } else if (text === '/theme') {
    const {ThemeEngine} = await import('@cosmew/tui');
    const engine = new ThemeEngine({client: app.createFutrynClient(resolve('.'))});
    await engine.initialize();
    output(app, {
      activeTheme: engine.getActiveAppearance().theme,
      themes: engine.listThemes('all').map(t => ({id: t.id, name: t.name, category: t.category})),
    });
  } else if (text.startsWith('/connect ')) {
    const [, provider, alias, env, model] = text.split(/\s+/);
    if (!provider || !alias || !env) fail();
    clearConversation();
    const added = await login(app, {provider, alias, env, model}, signal);
    app.accounts.use(added.id);
    output(app, 'Account connected. Use /models then /model <model-id> to start a fresh conversation.');
  } else if (text === '/mcp' || text.startsWith('/mcp ')) {
    const report = await connectUserMcp(app, signal, true);
    if (report) output(app, mcpReportView(report));
  } else if (text === '/plugin' || text.startsWith('/plugin ') || text === '/plugins' || text.startsWith('/plugins ')) {
    output(app, telemetryClient().plugins());
  } else if (text === '/hooks' || text.startsWith('/hooks ')) {
    output(app, await telemetryClient().hooksManager());
  } else if (text === '/compact' || text.startsWith('/compact ')) {
    output(app, '/compact is available in the Cosmew TUI.');
  } else if (parsedCommand?.definition?.command === '/tasks') {
    output(
      app,
      '/tasks is an interactive panel. Run cosmew to view background shells and agents, inspect output, or stop a task.',
    );
  } else if (text === '/doctor') {
    output(app, await app.createFutrynClient(resolve('.')).diagnose(signal));
  } else if (text === '/help' || text === '/?') {
    output(
      app,
      SLASH_COMMANDS.filter(c => c.help !== false)
        .map(c => `${c.command}: ${c.description}`)
        .join('\n'),
    );
  } else if (
    parsedCommand?.definition?.command &&
    ['/config', '/theme', '/language', '/permissions', '/resume', '/code-review'].includes(
      parsedCommand.definition.command,
    )
  ) {
    if (process.stdin.isTTY && process.stdout.isTTY) {
      const {runInteractiveTui} = await import('@cosmew/tui');
      await runInteractiveTui({client: app.createFutrynClient(resolve('.')), initialCommand: text});
      resetConversation();
    } else
      output(
        app,
        'Interactive dialog requires a terminal. Start bun run cosmew, or use the documented administration commands.',
      );
  } else if (parsedCommand?.definition?.command === '/clear') {
    resetConversation();
    output(app, ctx.getConversation() ? 'Started a fresh conversation.' : 'Gõ /login để bắt đầu.');
  } else if (isSlashCommandInput(text)) {
    fail();
  } else {
    return false;
  }
  return true;
}
