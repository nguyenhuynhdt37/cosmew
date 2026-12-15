/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import {useTheme} from '../../contexts/theme';
import {KeyHint} from '../input/key-hint';
import {TextLine, safeText} from '../primitives/text-line';
import {useTextEntryController, type TextEntryProps} from './picker-dialog-helpers';

export type {TextEntryProps};

export function TextEntry(props: TextEntryProps) {
  const theme = useTheme();
  const {state, validationError, stacked, rendered} = useTextEntryController(props);
  return (
    <>
      <Show when={stacked()} fallback={<TextLine>{`${props.label}: ${rendered()}`}</TextLine>}>
        <TextLine color={theme.color('foregroundMuted')}>{props.label}</TextLine>
        <TextLine>{`❯ ${rendered()}${!state().text && props.placeholder ? `  ${safeText(props.placeholder)}` : ''}`}</TextLine>
        <Show when={props.examples}>
          {examples => <TextLine color={theme.color('foregroundMuted')}>{examples()}</TextLine>}
        </Show>
      </Show>
      <Show when={validationError()}>{err => <TextLine color={theme.color('error')}>{err()}</TextLine>}</Show>
      {props.hint ? <KeyHint keys="" label={props.hint} /> : <KeyHint keys="Enter Esc" label="save · close" />}
    </>
  );
}
