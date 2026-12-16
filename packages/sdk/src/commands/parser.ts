import {LEGACY_COMMANDS, SLASH_COMMANDS} from './catalog';
import type {ParsedSlashCommand, SlashCommandDef} from './types';

/**
 * Dấu gạch chéo đầu dòng mở đầu lệnh khi token đầu không chứa thêm gạch chéo xuôi hay ngược.
 * Nhờ đó tham số lệnh vẫn nhận đường dẫn, còn đầu vào dạng đường dẫn và bình luận `//` đi vào chat.
 */
export function isSlashCommandInput(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/')) return false;
  const head = trimmed.split(/\s/, 1)[0]!;
  return !/[/\\]/.test(head.slice(1));
}

export function parseSlashCommand(raw: string): ParsedSlashCommand {
  const input = raw.trim();
  const lower = input.toLowerCase();
  const entries = [...SLASH_COMMANDS, ...LEGACY_COMMANDS]
    .flatMap(definition => [definition.command, ...definition.aliases].map(name => ({name, definition})))
    .sort((a, b) => b.name.length - a.name.length);
  const entry = entries.find(
    ({name}) => lower === name || (lower.startsWith(name) && /\s/.test(lower[name.length] ?? '')),
  );
  if (!entry)
    return {
      args: '',
      input,
      error:
        lower === '/usege'
          ? 'Unknown command /usege. Use /usage.'
          : `Unknown slash command "${input}". Type /help for commands.`,
    };
  const args = input.slice(entry.name.length).trim();
  if ((args && !entry.definition.arguments) || (!args && entry.definition.arguments === 'required'))
    return {
      definition: entry.definition,
      args,
      input,
      error: `Usage: ${entry.definition.command}${entry.definition.arguments ? ' <value>' : ''}`,
    };
  return {definition: entry.definition, args, input: entry.definition.command + (args ? ' ' + args : '')};
}

/** Khớp ký tự phân tách trong menu lệnh giống hệt cách của Claude Code. */
export function normalizeSlashCommandName(value: string): string {
  return value.toLowerCase().replace(/^\//, '').replace(/[-_:]/g, '');
}

/**
 * Phím Enter chấp nhận tiền tố lệnh theo nghĩa đen; tham số tường minh và
 * lệnh con lạ được giữ nguyên như đã gõ thay vì thay bằng kết quả khớp mờ.
 */
export function acceptSlashSelection(input: string, chosen?: SlashCommandDef): string {
  const raw = input.trim();
  if (!chosen) return raw;
  const query = normalizeSlashCommandName(raw);
  const prefix = [chosen.command, ...chosen.aliases].some(name => {
    const normalized = normalizeSlashCommandName(name);
    return normalized.startsWith(query);
  });
  return prefix ? chosen.command : raw;
}

/** Bảng tra cứu phím tắt chuẩn của ứng dụng, không duy trì bảng lệnh thứ hai. */
export function commandForShortcut(key: string): SlashCommandDef | undefined {
  return SLASH_COMMANDS.find(command => command.shortcut === key);
}
