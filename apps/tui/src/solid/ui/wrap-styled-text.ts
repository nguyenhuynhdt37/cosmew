import type {TextChunk} from '@opentui/core';
import {graphemes, stringCells, wrapTextPreservingSpaces} from '../../core/ui/text-layout';

/** Keep inline colours/attributes when inserting Ink-compatible soft line breaks. */
export function wrapStyledText(chunks: readonly TextChunk[], width: number): TextChunk[] {
  const source = chunks.map(chunk => chunk.text).join('');
  // Ink leaves already fitting text untouched, including its original Unicode spelling.
  if (source.split('\n').every(line => stringCells(line) <= width)) return chunks.map(chunk => ({...chunk}));
  const normalized = source.normalize();
  // NFC can consume multiple source code units. Keep the style cursor aligned
  // with the normalized text; a composed grapheme takes its base character's style.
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
    // Soft breaks were inserted by the wrapper, while source line breaks consume input.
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
