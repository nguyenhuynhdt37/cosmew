import {FutrynError} from '@cosmew/contracts';
import type {PluginCliContext} from './actions-install';
import {
  formatPluginLine,
  invalidPluginInput,
  printDoctorReports,
  printSnapshot,
  writeCommandResult,
  writeJson,
  writeTrustReminder,
} from './format';

export function runPluginList(ctx: PluginCliContext): void {
  if (ctx.positionals.length > 1) invalidPluginInput();
  printSnapshot(ctx.manager.snapshot(), ctx.asJson, ctx.redact);
}

export async function runPluginDoctor(ctx: PluginCliContext): Promise<void> {
  if (ctx.positionals.length > 2) invalidPluginInput();
  const targetId = ctx.positionals[1]?.trim() || undefined;
  const res = await ctx.manager.manageAsync({type: 'doctor', ...(targetId ? {id: targetId} : {})});
  printDoctorReports(res.doctor ?? [], ctx.asJson, ctx.redact);
  if (!res.ok) process.exitCode = 1;
}

export async function runPluginReload(ctx: PluginCliContext): Promise<void> {
  if (ctx.positionals.length > 1) invalidPluginInput();
  const res = await ctx.manager.manageAsync({type: 'reload'});
  if (ctx.asJson) return writeJson(res, ctx.redact);
  process.stdout.write(`${ctx.redact(res.message)}\n`);
  printSnapshot(res.snapshot, false, ctx.redact);
}

export async function runPluginUpdate(ctx: PluginCliContext): Promise<void> {
  if (ctx.positionals.length > 2) invalidPluginInput();
  const targetId = ctx.positionals[1]?.trim() || undefined;
  const res = await ctx.manager.manageAsync({type: 'update', ...(targetId ? {id: targetId} : {})});
  if (ctx.asJson) return writeJson(res, ctx.redact);
  process.stdout.write(`${ctx.redact(res.message)}\n`);
  writeTrustReminder(res.plugin, ctx.redact);
}

export function runPluginInfo(ctx: PluginCliContext, target: string): void {
  const plugin = ctx.manager.snapshot().plugins.find(p => p.id === target);
  if (!plugin) {
    const err = new FutrynError('NOT_FOUND');
    err.message = `Plugin "${target}" is not installed.`;
    throw err;
  }
  if (ctx.asJson) writeJson(plugin, ctx.redact);
  else process.stdout.write(`${formatPluginLine(plugin, ctx.redact)}\n`);
}

export async function runPluginRollback(ctx: PluginCliContext, target: string): Promise<void> {
  const res = await ctx.manager.manageAsync({type: 'rollback', id: target});
  if (ctx.asJson) return writeJson(res, ctx.redact);
  process.stdout.write(`${ctx.redact(res.message)}\n`);
  writeTrustReminder(res.plugin, ctx.redact);
}

export async function runPluginTrust(ctx: PluginCliContext, target: string): Promise<void> {
  const plugin = ctx.manager.snapshot().plugins.find(p => p.id === target);
  if (!plugin) {
    const err = new FutrynError('NOT_FOUND');
    err.message = `Plugin "${target}" is not installed.`;
    throw err;
  }
  const hash = ctx.values.hash?.trim() || plugin.contentHash;
  const res = await ctx.manager.manageAsync({type: 'trust', id: target, hash});
  if (ctx.asJson) return writeJson(res, ctx.redact);
  process.stdout.write(`${ctx.redact(res.message)}\n`);
  if (res.plugin?.counts.mcpServers) {
    process.stdout.write(
      'Note: MCP servers declared by this plugin are now eligible for connection in the next session or after `/reload-plugins`.\n',
    );
  }
}

export function makePluginToggleAction(type: 'uninstall' | 'enable' | 'disable' | 'revoke') {
  return async (ctx: PluginCliContext, target: string): Promise<void> => {
    writeCommandResult(await ctx.manager.manageAsync({type, id: target}), ctx.asJson, ctx.redact);
  };
}
