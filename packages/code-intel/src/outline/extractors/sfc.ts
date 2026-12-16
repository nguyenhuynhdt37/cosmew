import type {StaticSymbol} from '../types';
import {extractTsOutline} from './ts';

function shiftSymbolLocations(symbols: StaticSymbol[], lineOffset: number, firstLineColOffset: number): void {
  for (const sym of symbols) {
    if (sym.line === 1) sym.column += firstLineColOffset;
    sym.line += lineOffset;
    if (sym.children?.length) shiftSymbolLocations(sym.children, lineOffset, firstLineColOffset);
  }
}

/**
 * Trích xuất các khối `<script ...>...</script>` từ Vue / Svelte Single-File Components
 * (bỏ qua comment HTML) và ủy quyền cho bộ trích outline TypeScript/JS kèm offset dòng/cột chính xác.
 */
export function extractSfcOutline(text: string): StaticSymbol[] {
  const results: StaticSymbol[] = [];
  const lower = text.toLowerCase();
  let i = 0;

  while (i < text.length) {
    const lt = text.indexOf('<', i);
    if (lt < 0) break;

    if (text.startsWith('<!--', lt)) {
      const commentEnd = text.indexOf('-->', lt + 4);
      if (commentEnd < 0) break;
      i = commentEnd + 3;
      continue;
    }

    if (lower.startsWith('<script', lt) && (lt + 7 >= text.length || /[\s/>]/.test(text[lt + 7]!))) {
      // Quét các thuộc tính cho tới dấu đóng `>` (tôn trọng giá trị thuộc tính trong dấu nháy).
      let j = lt + 7;
      let attrQuote: '"' | "'" | null = null;
      while (j < text.length) {
        const ch = text[j]!;
        if (attrQuote !== null) {
          if (ch === attrQuote) attrQuote = null;
        } else if (ch === '"' || ch === "'") {
          attrQuote = ch;
        } else if (ch === '>') {
          break;
        }
        j++;
      }
      if (j >= text.length) break;

      // Thẻ tự đóng `<script src="..." />` không có phần thân nội tuyến.
      if (text[j - 1] === '/') {
        i = j + 1;
        continue;
      }

      const contentStart = j + 1;
      const closeMatch = /<\/script\s*>/i.exec(text.slice(contentStart));
      const contentEnd = closeMatch ? contentStart + closeMatch.index : text.length;
      const scriptBody = text.slice(contentStart, contentEnd);

      let lineOffset = 0;
      let lastNewline = -1;
      for (let k = 0; k < contentStart; k++) {
        if (text[k] === '\n') {
          lineOffset++;
          lastNewline = k;
        }
      }
      const firstLineColOffset = [...text.slice(lastNewline + 1, contentStart)].length;
      const blockSymbols = extractTsOutline(scriptBody);
      shiftSymbolLocations(blockSymbols, lineOffset, firstLineColOffset);
      results.push(...blockSymbols);

      i = closeMatch ? contentEnd + closeMatch[0]!.length : text.length;
      continue;
    }

    i = lt + 1;
  }

  return results;
}
