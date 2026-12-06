import {callClient} from '../../client-call';
import {CosmewError} from '@cosmew/contracts';
import {parseSlashCommand, type CommandHandler} from '@cosmew/sdk';
import type {CommandAction, CommandHost} from './commands/types';
import {sessionHandlers} from './commands/session-commands';
import {configHandlers} from './commands/config-commands';
import {workspaceHandlers} from './commands/workspace-commands';

export type {CommandChoice, CommandHost} from './commands/types';
export {compactionNotice} from './commands/session-commands';
export {VERIFY_USAGE} from './commands/workspace-commands';

const handlers: Record<CommandHandler, CommandAction> = {
  ...sessionHandlers,
  ...configHandlers,
  ...workspaceHandlers,
};

/** Canonical SDK parser is shared with autocomplete/help; no duplicate command registry. */
export async function routeCommand(host: CommandHost, raw: string): Promise<boolean | void> {
  const {client} = host;
  const typed = raw.trim().split(/\s+/)[0]!.toLowerCase();
  const parsed = parseSlashCommand(raw);
  if (parsed.error) {
    if (client.isMcpPromptCommand?.(raw)) {
      if (host.busy()) {
        host.notice('Cancel the active response with Esc before running an MCP prompt.');
        return;
      }
      try {
        await host.beforeWork?.();
        const resolved = await client.resolveMcpPrompt(raw, host.signal);
        if (resolved.attachments?.length) await callClient(client, 'stagePromptAttachments', resolved.attachments);
        const submitted = await host.submit(resolved.text, raw.trim());
        if (!submitted) await callClient(client, 'clearPromptAttachments');
        return submitted;
      } catch (error) {
        await callClient(client, 'clearPromptAttachments');
        host.notice(
          host.signal?.aborted
            ? 'Command cancelled.'
            : error instanceof CosmewError && error.message
              ? error.message
              : `MCP prompt failed [${error instanceof CosmewError ? error.code : 'ERROR'}].`,
        );
        return;
      }
    }
    if (client.isSkillCommand(raw)) return host.submit(raw);
    const skill = client.skillForCommand?.(raw);
    host.notice(skill?.visibility === 'off' ? `Skill /${skill.name} is disabled in /skills.` : parsed.error);
    return;
  }
  const {definition: def, args} = parsed;
  if (!def) return;
  if (def.handler !== 'fast' && host.busy() && (!def.duringRequest || (args && !def.argumentsDuringRequest))) {
    host.notice('Cancel the active response with Esc before changing accounts, model, mode or session.');
    return;
  }
  if (def.unavailable) {
    host.notice(`Not implemented: ${def.unavailable}`);
    return;
  }
  try {
    const handler = handlers[def.handler];
    if (!handler) {
      host.notice(`Not implemented: ${def.handler}`);
      return;
    }
    return await handler({host, def, args, typed});
  } catch (error) {
    host.notice(
      host.signal?.aborted
        ? 'Command cancelled.'
        : error instanceof CosmewError && error.code === 'UNSUPPORTED'
          ? `Not implemented: ${def.command} is unavailable for this backend.`
          : `Command failed [${error instanceof CosmewError ? error.code : 'ERROR'}].`,
    );
  }
}
