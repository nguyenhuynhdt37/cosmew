import type {TextChunk} from '@opentui/core';
import {wrapTextPreservingSpaces} from '../../ink/ui/text-layout';

/** Keep inline colours/attributes when inserting Ink-compatible soft line breaks. */
export function wrapStyledText(chunks: readonly TextChunk[], width: number): TextChunk[] {
  const source = chunks.map(chunk => chunk.text).join('');
  const wrapped = wrapTextPreservingSpaces(source, width);
  const output: TextChunk[] = [];
  let chunkAt = 0,
    offset = 0;
  let previousStyle: TextChunk | undefined;
  for (const character of wrapped) {
    while (chunkAt < chunks.length - 1 && offset >= chunks[chunkAt]!.text.length) {
      offset -= chunks[chunkAt]!.text.length;
      chunkAt++;
    }
    const style = chunks[chunkAt];
    const previous = output.at(-1);
    if (previous && previousStyle === style) previous.text += character;
    else output.push({...style, __isChunk: true, text: character});
    previousStyle = style;
    // Soft breaks were inserted by the wrapper, while source line breaks consume input.
    if (character !== '\n' || style?.text[offset] === '\n') offset += character.length;
  }
  return output;
}
