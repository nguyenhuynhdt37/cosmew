import {resolve} from 'node:path';
import {FutrynError, parseGoalCommand} from '@cosmew/contracts';
import type {ParsedSlashCommand} from '@cosmew/sdk';
import type {Application} from '../../bootstrap/startup';
import type {ChatInput} from '../../shared/input';
import {accountView, login} from '../auth/login';
import {loginWizard} from '../auth/wizard';
import {check, fail, output, printGoal, type CliOptions} from '../main-options';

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

export interface SlashCall {
  ctx: ChatSlashContext;
  line: string;
  text: string;
  parsed: ParsedSlashCommand | null;
}

export type SlashHandler = (call: SlashCall) => Promise<boolean> | boolean;

function outputGoal(
  app: Application,
  goal: ReturnType<ReturnType<Application['createFutrynClient']>['goal']>,
): boolean {
  printGoal(app, goal);
  return true;
}

export async function handleGoalSlash({ctx, parsed}: SlashCall): Promise<boolean> {
  const {app, signal, telemetryClient} = ctx;
  const command = parseGoalCommand(parsed!.args);
  if (command.action === 'error') {
    output(app, command.message);
    return true;
  }
  const client = telemetryClient();
  if (command.action === 'status') return outputGoal(app, client.goal());
  if (command.action === 'pause') return outputGoal(app, client.pauseGoal());
  if (command.action === 'clear') {
    output(app, client.clearGoal() ? 'Goal cleared.' : 'No active goal.');
    return true;
  }
  client.setPromptsAvailable(false);
  if (client.workspaceTrusted()) client.setToolsEnabled(true);
  const stopProgress = client.observeGoal(event => {
    if (event.type === 'goal.turn.started') output(app, `Goal turn ${event.turn}/${event.goal.maxTurns}`);
    else if (event.type === 'goal.evaluated' && event.goal.lastVerdict?.decision === 'continue') {
      output(app, event.goal.lastVerdict.summary);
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
  return true;
}

export function handleFastSlash({ctx, parsed}: SlashCall): boolean {
  const args = parsed!.args.toLowerCase();
  const {fastModeSupported: supported} = ctx.telemetryClient().status();
  if (args !== 'status') {
    if (args && args !== 'on' && args !== 'off') throw new FutrynError('INVALID_INPUT');
    const enabled = args ? args === 'on' : !ctx.getFastMode();
    if (enabled && !supported) throw new FutrynError('UNSUPPORTED');
    ctx.setFastMode(enabled);
  }
  output(ctx.app, {fastMode: ctx.getFastMode() && supported, supported});
  return true;
}

export async function handleLogoutSlash({ctx, text}: SlashCall): Promise<boolean> {
  const {app, input, clearConversation} = ctx;
  const target = text.startsWith('/logout ')
    ? text.slice(8)
    : (ctx.getConversationAccountId() ?? app.settings.read().activeAccountId);
  if (!target) {
    output(app, 'Bạn đã đăng xuất. Gõ /login để đăng nhập lại.');
    return true;
  }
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
  return true;
}

export async function handleStatusSlash({ctx, text}: SlashCall): Promise<boolean> {
  if (text !== '/status') return false;
  const {app, project, telemetryClient} = ctx;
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
  return true;
}

export async function handleAccountsSlash({ctx, text}: SlashCall): Promise<boolean> {
  const {app, options, input, clearConversation, resetConversation} = ctx;
  output(app, accountView(app));
  const selected = text.startsWith('/accounts ')
    ? text.slice(10)
    : process.stdin.isTTY
      ? await input.ask('Account ID/alias (empty to keep current)')
      : '';
  if (selected) {
    clearConversation();
    app.accounts.use(selected);
    if (options.project) {
      app.settings.update(s => {
        delete s.projects[resolve('.')];
      });
    }
    resetConversation();
    output(
      app,
      ctx.getConversation()
        ? 'Account switched; started a fresh conversation.'
        : 'Tài khoản chưa có model. Gõ /login để chọn.',
    );
  }
  return true;
}

export async function handleConnectSlash({ctx, text}: SlashCall): Promise<boolean> {
  const {app, input, signal, project, clearConversation, resetConversation} = ctx;
  if (text === '/connect') {
    clearConversation();
    await loginWizard(app, input, signal, a => check(app, a, signal), project, undefined);
    resetConversation();
    return true;
  }
  const [, provider, alias, env, model] = text.split(/\s+/);
  if (!provider || !alias || !env) fail();
  clearConversation();
  const added = await login(app, {provider, alias, env, model}, signal);
  app.accounts.use(added.id);
  output(app, 'Account connected. Use /models then /model <model-id> to start a fresh conversation.');
  return true;
}
