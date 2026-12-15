/** @jsxImportSource @opentui/solid */
import {TextLine} from '../../ui/primitives/text-line';
import {pasteLabel} from './logic';
export {
  createPasteState,
  expandPastes,
  insertPaste,
  pasteLabel,
  replaceRange,
  type PasteEntry,
  type PasteState,
} from './logic';

export interface PasteProps {
  id: number;
  content: string;
  width?: number;
}
export function Paste(props: PasteProps) {
  return (
    <TextLine width={props.width} dimColor>
      {pasteLabel(props.id, props.content)}
    </TextLine>
  );
}
