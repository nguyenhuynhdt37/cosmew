import {extractCLikeOutline, extractDartOutline, extractScalaOutline} from './extractors/c-like-oop';
import {extractElixirOutline, extractLuaOutline, extractSqlOutline} from './extractors/functional-query';
import {extractGoOutline, extractZigOutline} from './extractors/go-zig';
import {extractPythonOutline} from './extractors/python';
import {extractRustOutline} from './extractors/rust';
import {extractPhpOutline, extractRubyOutline, extractShellOutline} from './extractors/scripting';
import {extractSfcOutline} from './extractors/sfc';
import {extractTsOutline} from './extractors/ts';
import {detectOutlineLanguage, type StaticSymbol} from './types';

/**
 * Trích xuất khai báo symbol mức cao nhất và trong lớp từ mã nguồn mà không chạy tiến trình con
 * bên ngoài. Thứ tự đầu ra bám sát thứ tự dòng mã nguồn và tất định 100%.
 */
export function extractFileOutline(text: string, filePath: string): StaticSymbol[] {
  const lang = detectOutlineLanguage(filePath);
  if (!lang || !text) return [];
  switch (lang) {
    case 'ts':
      return extractTsOutline(text);
    case 'python':
      return extractPythonOutline(text);
    case 'go':
      return extractGoOutline(text);
    case 'rust':
      return extractRustOutline(text);
    case 'c-like':
      return extractCLikeOutline(text);
    case 'ruby':
      return extractRubyOutline(text);
    case 'php':
      return extractPhpOutline(text);
    case 'dart':
      return extractDartOutline(text);
    case 'elixir':
      return extractElixirOutline(text);
    case 'scala':
      return extractScalaOutline(text);
    case 'zig':
      return extractZigOutline(text);
    case 'lua':
      return extractLuaOutline(text);
    case 'shell':
      return extractShellOutline(text);
    case 'sql':
      return extractSqlOutline(text);
    case 'sfc':
      return extractSfcOutline(text);
  }
}
