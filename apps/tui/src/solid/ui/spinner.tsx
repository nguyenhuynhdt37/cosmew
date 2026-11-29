/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createRenderEffect, createSignal, onCleanup} from 'solid-js';
import {parseColor, StyledText, type TextChunk} from '@opentui/core';
import {Box, Text} from './primitives';
import {useTheme} from '../contexts/theme';
import {safeText, stringCells} from './text-line';
import {useTerminalSize} from '../contexts/terminal-size';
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
  const terminal = useTerminalSize();
  const start = props.startedAt ?? Date.now();
  const [now, setNow] = createSignal(Date.now());
  const moving = () => props.animate !== false && theme.animate;
  createEffect(() => {
    if (props.elapsedMs !== undefined || props.animationTime) return;
    const timer = setInterval(() => setNow(Date.now()), moving() ? 125 : 1000);
    onCleanup(() => clearInterval(timer));
  });
  const elapsed = () => Math.max(0, props.elapsedMs ?? (props.animationTime?.() ?? now()) - (props.startedAt ?? start));

  const label = createMemo(
    () => `${safeText(props.verb ?? turnVerb(props.seed ?? props.startedAt ?? start).present)}…`,
  );
  const width = () => props.width ?? terminal().columns;
  const tip = createMemo(() => {
    if (!props.tip) return '';
    const message = ` · Tip: ${safeText(props.tip).replace(/\s+/g, ' ')}`;
    // Hold a fixed span for activity and elapsed detail through the entire animation.
    return width() - stringCells(message) >= 42 ? message : '';
  });
  const activityWidth = createMemo(() => (tip() ? Math.min(58, width() - stringCells(tip())) : Math.max(1, width())));
  const tokens = createMemo(() => spinnerTokens(props.tokens));
  const effortDetail = createMemo(() => {
    if (!props.thinking || !props.effort || (activityWidth() < 48 && props.tokens !== undefined)) return '';
    return `${activityWidth() >= 58 ? 'thinking with ' : ''}${safeText(props.effort)} effort`;
  });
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
      chunks.push(segment(` (${formatElapsed(ms)}${tokens()}`, dim));
      if (effortDetail()) chunks.push(segment(' · ', dim), segment(effortDetail(), ui.color('thinking')));
      chunks.push(segment(')', dim));
    }
    return new StyledText(chunks);
  };
  return (
    <Box width={width()} minWidth={0} flexShrink={0}>
      <text
        width={activityWidth()}
        height={1}
        wrapMode="none"
        truncate
        ref={node => {
          // OpenTUI's JSX content setter coerces to string. The native
          // setter accepts styled spans and keeps this tick in one effect.
          createRenderEffect(() => {
            node.content = paintLabel();
          });
        }}
      />
      {tip() ? (
        <Text wrap="truncate-end" color={ui.color('dim')}>
          {tip()}
        </Text>
      ) : null}
    </Box>
  );
}
