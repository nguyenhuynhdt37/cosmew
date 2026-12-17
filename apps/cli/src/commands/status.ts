import {FutrynError} from '@cosmew/contracts';
import {resolve} from 'node:path';
import type {Application} from '../bootstrap/startup';
import {connectUserMcp, mcpReportView, output, type CliOptions} from './main-options';

/**
 * Các lệnh báo cáo CLI phi tương tác (`usage`, `cost`, `context`, `status`, `doctor`, `mcp`).
 * Trả về `true` khi `group` đã được xử lý.
 */
export async function handleStatusCommand(
  app: Application,
  group: string | undefined,
  action: string | undefined,
  options: CliOptions,
  signal: AbortSignal,
): Promise<boolean> {
  if (group === 'usage' || group === 'cost' || group === 'context') {
    const {reportRows} = await import('@cosmew/tui');
    const client = app.createCosmewClient(resolve('.'));
    if (action) client.resumeSession(action);
    output(app, reportRows(client, group === 'context' ? 'context' : 'usage', '', true).join('\n'), !!options.json);
    return true;
  }

  if (group === 'status') {
    const client = app.createCosmewClient(resolve('.'));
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
    return true;
  }

  if (group === 'doctor') {
    output(app, await app.createCosmewClient(resolve('.')).diagnose(signal), !!options.json);
    return true;
  }

  if (group === 'mcp') {
    if (action && action !== 'list') throw new FutrynError('INVALID_INPUT');
    const report = await connectUserMcp(app, signal, true);
    if (report) output(app, mcpReportView(report), !!options.json);
    return true;
  }

  return false;
}
