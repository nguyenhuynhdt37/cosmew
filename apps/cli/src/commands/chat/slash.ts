import {CosmewError} from '@cosmew/contracts';
import {isSlashCommandInput, SLASH_COMMANDS, type ParsedSlashCommand} from '@cosmew/sdk';
import {resolve} from 'node:path';
import {loginWizard} from '../auth/wizard';
import {formatImageModelStatus, formatPinnedImageBanner} from '../image-models';
import {check, connectUserMcp, fail, mcpReportView, output} from '../main-options';
import {
  handleAccountsSlash,
  handleConnectSlash,
  handleFastSlash,
  handleGoalSlash,
  handleLogoutSlash,
  handleStatusSlash,
  type ChatSlashContext,
  type SlashCall,
  type SlashHandler,
} from './slash-actions';

export type {ChatSlashContext};

const TUI_DIALOG_COMMANDS = new Set(['/config', '/theme', '/language', '/permissions', '/resume', '/code-review']);

function formatHelpLines(): string {
  return SLASH_COMMANDS.filter(c => c.help !== false)
    .map(c => `${c.command}: ${c.description}`)
    .join('\n');
}

function handleImageModelSlash({ctx, text, parsed}: SlashCall): boolean {
  const client = ctx.telemetryClient();
  const arg = parsed?.args.trim() ?? text.replace(/^\/\S+\s*/, '').trim();
  if (!arg || arg === 'list' || arg === 'status') {
    output(ctx.app, formatImageModelStatus(client.imageModelStatus()));
    return true;
  }
  if (arg === 'clear' || arg === 'auto') {
    const next = client.selectImageModel(null);
    output(ctx.app, formatImageModelStatus(next, 'Cleared pinned image model; using automatic 4-tier priority.'));
    return true;
  }
  const selection = ctx.app.imageGeneration
    .forSession(() => client.status().activeAccount?.id ?? ctx.getConversationAccountId() ?? null)
    .resolveRef(arg);
  const next = client.selectImageModel(selection);
  output(ctx.app, formatImageModelStatus(next, formatPinnedImageBanner(next)));
  return true;
}

const SLASH_COMMAND_HANDLERS: Record<string, SlashHandler> = {
  '/effort': ({ctx, parsed}) => {
    const client = ctx.telemetryClient();
    if (parsed?.args && parsed.args !== 'status') {
      client.setReasoningEffort(parsed.args === 'auto' ? 'default' : parsed.args);
    }
    output(ctx.app, {
      effort: client.status().reasoningEffort,
      available: client.status().activeModel?.reasoningEfforts ?? [],
    });
    return true;
  },
  '/resume': ({ctx, text, parsed}) => {
    if (!text.startsWith('/resume ')) return false;
    const resumed = ctx.app.resumeConversation(parsed!.args);
    ctx.setConversation(resumed, ctx.app.conversations.get(resumed.id)?.selection.accountId);
    ctx.setFastMode(false);
    output(ctx.app, 'Session resumed.');
    return true;
  },
  '/login': async ({ctx, text}) => {
    ctx.clearConversation();
    await loginWizard(
      ctx.app,
      ctx.input,
      ctx.signal,
      a => check(ctx.app, a, ctx.signal),
      ctx.project,
      text.startsWith('/login ') ? text.slice(7) : undefined,
    );
    ctx.resetConversation();
    return true;
  },
  '/connect': handleConnectSlash,
  '/logout': handleLogoutSlash,
  '/status': handleStatusSlash,
  '/accounts': handleAccountsSlash,
  '/model': ({ctx, text}) => {
    if (text === '/model') {
      output(ctx.app, 'Use /model in the Cosmew TUI to choose, or /model <model-id>.');
      return true;
    }
    if (!text.startsWith('/model ')) return false;
    const account = ctx.app.resolveAccount();
    const model = ctx.app
      .catalog(account)
      .cached()
      .find(m => m.id === text.slice(7));
    if (!model) throw new CosmewError('NOT_FOUND');
    ctx.app.router.select(account, model, ctx.project);
    ctx.resetConversation();
    output(ctx.app, 'Model switched; started a fresh conversation.');
    return true;
  },
  '/image-model': handleImageModelSlash,
  '/theme': async ({ctx, text}) => {
    if (text !== '/theme') return false;
    const {ThemeEngine} = await import('@cosmew/tui');
    const engine = new ThemeEngine({client: ctx.app.createCosmewClient(resolve('.'))});
    await engine.initialize();
    output(ctx.app, {
      activeTheme: engine.getActiveAppearance().theme,
      themes: engine.listThemes('all').map(t => ({id: t.id, name: t.name, category: t.category})),
    });
    return true;
  },
  '/mcp': async ({ctx}) => {
    const report = await connectUserMcp(ctx.app, ctx.signal, true);
    if (report) output(ctx.app, mcpReportView(report));
    return true;
  },
  '/plugin': ({ctx}) => {
    output(ctx.app, ctx.telemetryClient().plugins());
    return true;
  },
  '/plugins': ({ctx}) => {
    output(ctx.app, ctx.telemetryClient().plugins());
    return true;
  },
  '/hooks': async ({ctx}) => {
    output(ctx.app, await ctx.telemetryClient().hooksManager());
    return true;
  },
  '/compact': ({ctx}) => {
    output(ctx.app, '/compact is available in the Cosmew TUI.');
    return true;
  },
  '/doctor': async ({ctx, text}) => {
    if (text !== '/doctor') return false;
    output(ctx.app, await ctx.app.createCosmewClient(resolve('.')).diagnose(ctx.signal));
    return true;
  },
  '/help': ({ctx, text}) => {
    if (text !== '/help') return false;
    output(ctx.app, formatHelpLines());
    return true;
  },
  '/?': ({ctx, text}) => {
    if (text !== '/?') return false;
    output(ctx.app, formatHelpLines());
    return true;
  },
};

async function handleDefinitionFallback({ctx, text, parsed}: SlashCall): Promise<boolean> {
  const cmd = parsed?.definition?.command;
  if (cmd === '/tasks') {
    output(
      ctx.app,
      '/tasks is an interactive panel. Run cosmew to view background shells and agents, inspect output, or stop a task.',
    );
    return true;
  }
  if (cmd && TUI_DIALOG_COMMANDS.has(cmd)) {
    if (process.stdin.isTTY && process.stdout.isTTY) {
      const {runInteractiveTui} = await import('@cosmew/tui');
      await runInteractiveTui({client: ctx.app.createCosmewClient(resolve('.')), initialCommand: text});
      ctx.resetConversation();
    } else {
      output(
        ctx.app,
        'Interactive dialog requires a terminal. Start bun run cosmew, or use the documented administration commands.',
      );
    }
    return true;
  }
  if (cmd === '/clear') {
    ctx.resetConversation();
    output(ctx.app, ctx.getConversation() ? 'Started a fresh conversation.' : 'Gõ /login để bắt đầu.');
    return true;
  }
  return false;
}

/** Xử lý các lệnh slash trong REPL chat dạng dòng. Trả về true nếu đã xử lý, false để gửi như tin nhắn chat. */
export async function handleChatSlashCommand(
  ctx: ChatSlashContext,
  line: string,
  text: string,
  parsed: ParsedSlashCommand | null,
): Promise<boolean> {
  const call: SlashCall = {ctx, line, text, parsed};
  const def = parsed?.definition;
  if (def?.unavailable) {
    output(ctx.app, def.unavailable);
    return true;
  }
  if (def?.command === '/usage' || def?.command === '/context') {
    const {reportRows} = await import('@cosmew/tui');
    output(
      ctx.app,
      reportRows(ctx.telemetryClient(), def.command.slice(1) as 'usage' | 'context', parsed!.args, true).join('\n'),
    );
    return true;
  }
  if (def?.handler === 'fast') return handleFastSlash(call);
  if (def?.handler === 'goal') return handleGoalSlash(call);
  if (line.trim() === '/models') {
    output(ctx.app, await ctx.app.discoverModels(ctx.app.resolveAccount(), ctx.signal));
    return true;
  }
  const commandName = text.split(/\s+/, 1)[0] ?? '';
  const handler = SLASH_COMMAND_HANDLERS[commandName] ?? (def ? SLASH_COMMAND_HANDLERS[def.command] : undefined);
  if (handler && (await handler(call))) return true;
  if (await handleDefinitionFallback(call)) return true;
  if (isSlashCommandInput(text)) fail();
  return false;
}
