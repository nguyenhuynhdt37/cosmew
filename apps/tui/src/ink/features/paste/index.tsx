/** @jsxImportSource react */
import {TextLine} from '../../ui';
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
export function Paste({id, content, width}: PasteProps) {
  return (
    <TextLine width={width} dimColor>
      {pasteLabel(id, content)}
    </TextLine>
  );
}
