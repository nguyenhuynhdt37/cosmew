import {callClient} from '../../platform/client-call';
import {CosmewError} from '@cosmew/contracts';
import {parseSlashCommand, type CommandHandler} from '@cosmew/sdk';
import {commandTranslator} from './helpers';
import type {CommandAction, CommandHost} from './types';
import {sessionHandlers} from './session-commands';
import {configHandlers} from './config-commands';
import {systemHandlers} from './system-commands';
import {workspaceHandlers} from './workspace-commands';

export type {CommandChoice, CommandHost} from './types';
export {compactionNotice} from './session-commands';

const handlers: Record<CommandHandler, CommandAction> = {
  ...sessionHandlers,
  ...configHandlers,
  ...systemHandlers,
  ...workspaceHandlers,
};

/** Trình phân tích SDK chuẩn được dùng chung với autocomplete/help; không có bảng lệnh trùng lặp. */
export async function routeCommand(host: CommandHost, raw: string): Promise<boolean | void> {
  const {client} = host;
  const tr = commandTranslator(host);
  const cancelled = () => tr('Command cancelled.', 'Đã hủy lệnh.');
  const typed = raw.trim().split(/\s+/)[0]!.toLowerCase();
  const parsed = parseSlashCommand(raw);
  if (parsed.error) {
    if (client.isMcpPromptCommand?.(raw)) {
      if (host.busy()) {
        host.notice(
          tr(
            'Cancel the active response with Esc before running an MCP prompt.',
            'Nhấn Esc để hủy phản hồi hiện tại trước khi chạy prompt MCP.',
          ),
        );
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
        const code = error instanceof CosmewError ? error.code : 'ERROR';
        const detail = error instanceof CosmewError ? error.message : '';
        host.notice(
          host.signal?.aborted
            ? cancelled()
            : tr(
                detail || `MCP prompt failed [${code}].`,
                `Không chạy được prompt MCP [${code}].${detail ? ` ${detail}` : ''}`,
              ),
        );
        return;
      }
    }
    if (client.isSkillCommand(raw)) return host.submit(raw);
    const skill = client.skillForCommand?.(raw);
    host.notice(
      skill?.visibility === 'off'
        ? tr(`Skill /${skill.name} is disabled in /skills.`, `Kỹ năng /${skill.name} đang tắt trong /skills.`)
        : parsed.error,
    );
    return;
  }
  const {definition: def, args} = parsed;
  if (!def) return;
  if (def.handler !== 'fast' && host.busy() && (!def.duringRequest || (args && !def.argumentsDuringRequest))) {
    host.notice(
      tr(
        'Cancel the active response with Esc before changing accounts, model, mode or session.',
        'Nhấn Esc để hủy phản hồi hiện tại trước khi đổi tài khoản, mô hình, chế độ hoặc phiên.',
      ),
    );
    return;
  }
  if (def.unavailable) {
    host.notice(tr(`Not implemented: ${def.unavailable}`, `Chưa hỗ trợ: ${def.unavailable}`));
    return;
  }
  try {
    const handler = handlers[def.handler];
    if (!handler) {
      host.notice(tr(`Not implemented: ${def.handler}`, `Chưa hỗ trợ: ${def.handler}`));
      return;
    }
    return await handler({host, def, args, typed});
  } catch (error) {
    const code = error instanceof CosmewError ? error.code : 'ERROR';
    host.notice(
      host.signal?.aborted
        ? cancelled()
        : code === 'UNSUPPORTED'
          ? tr(
              `Not implemented: ${def.command} is unavailable for this backend.`,
              `Backend này chưa hỗ trợ ${def.command}.`,
            )
          : tr(`Command failed [${code}].`, `Lệnh thất bại [${code}].`),
    );
  }
}
