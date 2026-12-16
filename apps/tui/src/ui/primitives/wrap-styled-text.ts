import type {TextChunk} from '@opentui/core';
import {graphemes, stringCells, wrapTextPreservingSpaces} from './text-layout';

/** Giữ nguyên màu sắc/thuộc tính inline khi chèn dấu ngắt dòng mềm chuẩn theo ô. */
export function wrapStyledText(chunks: readonly TextChunk[], width: number): TextChunk[] {
  const source = chunks.map(chunk => chunk.text).join('');
  // Giữ nguyên văn bản đã vừa khung, bao gồm cả cách mã hoá Unicode gốc của nó.
  if (source.split('\n').every(line => stringCells(line) <= width)) return chunks.map(chunk => ({...chunk}));
  const normalized = source.normalize();
  // NFC có thể gộp nhiều đơn vị mã nguồn. Giữ con trỏ kiểu căn khớp với
  // văn bản đã chuẩn hoá; grapheme ghép nhận kiểu của ký tự gốc.
  const input: readonly TextChunk[] = normalized === source ? chunks : normalizedChunks(chunks, source);
  const wrapped = wrapTextPreservingSpaces(normalized, width);
  const output: TextChunk[] = [];
  let chunkAt = 0,
    offset = 0;
  let previousStyle: TextChunk | undefined;
  for (const character of wrapped) {
    while (chunkAt < input.length - 1 && offset >= input[chunkAt]!.text.length) {
      offset -= input[chunkAt]!.text.length;
      chunkAt++;
    }
    const style = input[chunkAt];
    const previous = output.at(-1);
    if (previous && previousStyle === style) previous.text += character;
    else output.push({...style, __isChunk: true, text: character});
    previousStyle = style;
    // Dấu ngắt mềm do bộ ngắt dòng chèn thêm, còn dấu xuống dòng nguồn tiêu thụ đầu vào.
    if (character !== '\n' || style?.text[offset] === '\n') offset += character.length;
  }
  return output;
}

function normalizedChunks(chunks: readonly TextChunk[], source: string): TextChunk[] {
  const output: TextChunk[] = [];
  let chunkAt = 0;
  let offset = 0;
  let previousStyle: TextChunk | undefined;
  const append = (text: string, style: TextChunk) => {
    const previous = output.at(-1);
    if (previous && previousStyle === style) previous.text += text;
    else output.push({...style, text});
    previousStyle = style;
  };
  for (const {segment} of graphemes.segment(source)) {
    while (chunkAt < chunks.length - 1 && offset >= chunks[chunkAt]!.text.length) {
      offset -= chunks[chunkAt]!.text.length;
      chunkAt++;
    }
    const normalized = segment.normalize();
    if (normalized !== segment) append(normalized, chunks[chunkAt]!);
    let remaining = segment.length;
    while (remaining > 0) {
      const chunk = chunks[chunkAt]!;
      const count = Math.min(remaining, chunk.text.length - offset);
      if (normalized === segment && count) append(chunk.text.slice(offset, offset + count), chunk);
      offset += count;
      remaining -= count;
      if (offset >= chunk.text.length && chunkAt < chunks.length - 1) {
        offset = 0;
        chunkAt++;
      }
    }
  }
  return output;
}
