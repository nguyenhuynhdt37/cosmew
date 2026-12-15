import type {McpTranslate} from '../copy';
import {maskPasteSnippetLine} from '../setup';
import {safeText} from '../../../ui/primitives/text-layout';
import type {OpenDialogFooterAction, OpenDialogStatusNotice} from '../../../ui/dialog/open-dialog';

export function buildPastePreviewLines(text: string): {
  lines: string[];
  items: string[];
  hiddenAbove: number;
  hasMaskedValues: boolean;
} {
  const lines = text.split('\n');
  const maskedLines = lines.map(line => maskPasteSnippetLine(safeText(line)));
  const hasMaskedValues = maskedLines.some(item => item.masked);
  const all = maskedLines.map(item => item.text);
  const maxVisible = 8;
  if (all.length <= maxVisible) {
    return {lines, items: all, hiddenAbove: 0, hasMaskedValues};
  }
  return {lines, items: all.slice(-maxVisible), hiddenAbove: all.length - maxVisible, hasMaskedValues};
}

export function buildPasteDetailNotice(opts: {
  busy: boolean;
  cancelling: boolean;
  problems: readonly string[];
  tr: McpTranslate;
}): OpenDialogStatusNotice | undefined {
  if (opts.busy) {
    return {
      text: opts.cancelling ? opts.tr('Cancelling…', 'Đang hủy…') : opts.tr('Reading setup…', 'Đang đọc cấu hình…'),
      tone: 'info',
      busy: true,
    };
  }
  if (opts.problems.length > 0) return {text: opts.problems[0]!, tone: 'warning'};
  return undefined;
}

export function buildPasteDetailLines(opts: {
  text: string;
  lineCount: number;
  hasMaskedValues: boolean;
  problems: readonly string[];
  tr: McpTranslate;
}): string[] {
  const out: string[] = [];
  if (opts.problems.length > 1) out.push(...opts.problems.slice(1, 3));
  if (opts.text) {
    out.push(
      opts.tr(
        `${opts.lineCount} ${opts.lineCount === 1 ? 'line' : 'lines'} entered${opts.hasMaskedValues ? ' · secrets masked' : ''} · Enter to preview · Ctrl+U clear`,
        `Đã nhập ${opts.lineCount} dòng${opts.hasMaskedValues ? ' · đã che thông tin bí mật' : ''} · Enter xem trước · Ctrl+U xóa`,
      ),
    );
  } else {
    out.push(
      opts.tr(
        'Supports https:// URLs, npx/uvx commands, and Claude/Cursor/OpenCode mcpServers JSON.',
        'Hỗ trợ URL https://, lệnh npx/uvx và JSON mcpServers từ Claude, Cursor hoặc OpenCode.',
      ),
    );
  }
  return out;
}

export function buildPasteSecondaryFooter(opts: {
  busy: boolean;
  hasManual: boolean;
  tr: McpTranslate;
  onClipboard: () => void;
  onManualHttp: () => void;
  onManualStdio: () => void;
}): OpenDialogFooterAction[] {
  return [
    {
      id: 'clipboard',
      title: opts.tr('clipboard', 'bộ nhớ tạm'),
      keybind: 'ctrl+y',
      disabled: opts.busy,
      onTrigger: opts.onClipboard,
    },
    ...(opts.hasManual
      ? [
          {
            id: 'manual-http',
            title: opts.tr('http url', 'URL HTTP'),
            keybind: 'ctrl+o',
            disabled: opts.busy,
            onTrigger: opts.onManualHttp,
          },
          {
            id: 'manual-stdio',
            title: opts.tr('local cmd', 'lệnh cục bộ'),
            keybind: 'ctrl+l',
            disabled: opts.busy,
            onTrigger: opts.onManualStdio,
          },
        ]
      : []),
  ];
}

export function buildPastePrimaryFooter(opts: {
  busy: boolean;
  cancelling: boolean;
  tr: McpTranslate;
  onCancel: () => void;
  onPreview: () => void;
}): OpenDialogFooterAction[] {
  if (opts.busy) {
    return [
      {
        id: 'busy',
        title: opts.cancelling ? opts.tr('Cancelling…', 'Đang hủy…') : opts.tr('Reading setup…', 'Đang đọc cấu hình…'),
        disabled: true,
      },
    ];
  }
  return [
    {id: 'cancel', title: opts.tr('back', 'quay lại'), keybind: 'esc', onTrigger: opts.onCancel},
    {
      id: 'preview',
      title: opts.tr('preview', 'xem trước'),
      keybind: 'enter',
      tone: 'accent',
      onTrigger: opts.onPreview,
    },
  ];
}
