import type {UiLanguage} from '@cosmew/sdk';

export {MCP_GLYPH, mcpRowText, type McpServerRow, type McpState} from '../../features/mcp-manager/presentation';
export {rewindRows, type RewindRow} from '../../features/rewind/logic';

/** Các dòng transcript mà lệnh đã xong để lại: `❯ /export` rồi `  ⎿  Export cancelled` (spec 7). */
export interface CommandResultLines {
  prompt: string;
  result: string[];
}

/** Văn bản nối tiếp `⎿` trong các dòng kết quả lệnh kiểu Claude Code (hai dấu cách, ký tự, dấu cách không ngắt, hai dấu cách). */
export const RESULT_PREFIX = '  ⎿ \u00a0';

export function commandResult(command: string, ...result: string[]): CommandResultLines {
  return {
    prompt: `❯ ${command}`,
    result: result.map((line, at) => (at === 0 ? `${RESULT_PREFIX}${line}` : `     ${line}`)),
  };
}

export const notImplementedResult = (command: string) => commandResult(command, 'Not implemented');
export const cancelledResult = (command: string, noun: string) => commandResult(command, `${noun} cancelled`);
export const closedResult = (command: string, noun: string) => commandResult(command, `Closed ${noun}`);

const EXTENSION_ROUTE_LABELS = new Map([
  ['mcp', 'trình quản lý MCP'],
  ['plugins', 'trình quản lý plugin'],
  ['hooks', 'trình quản lý hook'],
  ['extensions', 'tiện ích mở rộng'],
]);

export function dismissalResult(route: string, raw: string, language: UiLanguage = 'en'): CommandResultLines {
  const extension = EXTENSION_ROUTE_LABELS.get(route);
  if (language === 'vi' && extension) return commandResult(raw, `Đã đóng ${extension}`);
  switch (route) {
    case 'sessions':
      return cancelledResult(raw, 'Resume');
    case 'models':
      return cancelledResult(raw, 'Model picker');
    case 'effort':
      return cancelledResult(raw, 'Effort');
    case 'themes':
      return cancelledResult(raw, 'Theme picker');
    case 'rewind':
      return cancelledResult(raw, 'Rewind');
    case 'undo':
      return cancelledResult(raw, 'Undo');
    case 'connect':
    case 'accounts':
    case 'logout':
      return cancelledResult(raw, 'Account');
    case 'diff':
      return closedResult(raw, 'diff');
    case 'background-tasks':
      return closedResult(raw, 'tasks');
    default:
      return closedResult(raw, route === 'settings' ? 'config' : route);
  }
}
