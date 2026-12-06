/** @jsxImportSource @opentui/solid */
import {TextLine} from '../../ui';
import {pasteLabel} from '../../../core/features/paste/logic';
export {
  createPasteState,
  expandPastes,
  insertPaste,
  pasteLabel,
  replaceRange,
  type PasteEntry,
  type PasteState,
} from '../../../core/features/paste/logic';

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
