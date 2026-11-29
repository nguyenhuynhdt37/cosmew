/** @jsxImportSource @opentui/solid */
import {createEffect, createRenderEffect, createSignal, onCleanup} from 'solid-js';
import {parseColor, StyledText, type TextChunk} from '@opentui/core';
import {Box, Text} from './primitives';
import {useTheme} from '../contexts/theme';
import {ResultLine, safeText} from './text-line';
import {useUiTheme} from './ui-theme';
import {
  SPINNER_FRAMES,
  turnVerb,
  SPINNER_DETAIL_AFTER_SECONDS,
  formatElapsed,
  spinnerTokens,
} from '../../core/ui/spinner-logic';
export * from '../../core/ui/spinner-logic';
export type {SpinnerProps} from '../../core/ui/spinner-types';
import type {SpinnerProps} from '../../core/ui/spinner-types';
export function Spinner(props: SpinnerProps) {
  const theme = useTheme();
  const ui = useUiTheme();
  const start = props.startedAt ?? Date.now();
  const [now, setNow] = createSignal(Date.now());
  const moving = () => props.animate !== false && theme.animate;
  createEffect(() => {
    if (props.elapsedMs !== undefined || props.animationTime) return;
    const timer = setInterval(() => setNow(Date.now()), moving() ? 125 : 1000);
    onCleanup(() => clearInterval(timer));
  });
  const elapsed = () => Math.max(0, props.elapsedMs ?? (props.animationTime?.() ?? now()) - (props.startedAt ?? start));

  const label = () => `${safeText(props.verb ?? turnVerb(props.seed ?? props.startedAt ?? start).present)}…`;
  const paintLabel = () => {
    const ms = elapsed();
    const segment = (text: string, color?: string): TextChunk => ({
      __isChunk: true,
      text,
      fg: color ? parseColor(color) : undefined,
    });
    const glyph = moving() ? SPINNER_FRAMES[Math.floor(ms / 125) % SPINNER_FRAMES.length] : '✻';
    const chunks = [segment(`${glyph} ${label()}`, ui.color(props.thinking ? 'thinking' : 'rule'))];
    if (Math.floor(ms / 1000) >= SPINNER_DETAIL_AFTER_SECONDS) {
      const dim = ui.color('dim');
      chunks.push(segment(` (${formatElapsed(ms)}${spinnerTokens(props.tokens)}`, dim));
      if (props.thinking && props.effort) {
        chunks.push(
          segment(' · ', dim),
          segment(`thinking with ${safeText(props.effort)} effort`, ui.color('thinking')),
        );
      }
      chunks.push(segment(')', dim));
    }
    return new StyledText(chunks);
  };
  return (
    <Box flexDirection="column" width={props.width} minWidth={0}>
      <text
        ref={node => {
          // OpenTUI's JSX content setter coerces to string. The native
          // setter accepts styled spans and keeps this tick in one effect.
          createRenderEffect(() => {
            node.content = paintLabel();
          });
        }}
      />
      {props.tip ? (
        <ResultLine width={props.width}>
          <Text color={ui.color('dim')}>{`Tip: ${safeText(props.tip)}`}</Text>
        </ResultLine>
      ) : null}
    </Box>
  );
}
