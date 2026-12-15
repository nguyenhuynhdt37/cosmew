/** @jsxImportSource @opentui/solid */
import {onCleanup} from 'solid-js';
import type {OverlayRouter} from '../../contexts/overlay';
import {PickerDialog} from '../../ui/dialog/picker-dialog';
import type {CommandChoice} from '../commands/main';

export function CommandChoiceDialog(props: {
  title: string;
  choices: readonly CommandChoice[];
  writeKey?: boolean;
  width: number;
  finish(selection?: {id: string; write: boolean}): void;
}) {
  let highlighted = props.choices[0]?.id;
  onCleanup(() => props.finish());
  return (
    <PickerDialog
      title={props.title}
      items={props.choices}
      width={props.width}
      message={props.writeKey ? 'Enter to copy · w to save to a file' : undefined}
      onHighlight={item => {
        highlighted = item.id;
      }}
      onSelect={item => props.finish({id: item.id, write: false})}
      onTextKey={
        props.writeKey
          ? (key, query) => {
              if (key !== 'w' || query || !highlighted) return false;
              props.finish({id: highlighted, write: true});
              return true;
            }
          : undefined
      }
    />
  );
}

export function openCommandChoiceDialog(
  overlay: OverlayRouter,
  signal: AbortSignal,
  title: string,
  choices: readonly CommandChoice[],
  writeKey: boolean | undefined,
  width: () => number,
): Promise<{id: string; write: boolean} | undefined> {
  if (signal.aborted) return Promise.resolve(undefined);
  return new Promise(resolve => {
    let settled = false;
    const finish = (selection?: {id: string; write: boolean}, close = Boolean(selection)) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', cancel);
      resolve(selection);
      if (close && overlay.active?.id === 'command-choice') overlay.close();
    };
    const cancel = () => finish(undefined, true);
    signal.addEventListener('abort', cancel, {once: true});
    overlay.open('command-choice', () => (
      <CommandChoiceDialog
        title={title}
        choices={choices}
        writeKey={writeKey}
        width={width()}
        finish={selection => finish(selection, Boolean(selection))}
      />
    ));
  });
}
