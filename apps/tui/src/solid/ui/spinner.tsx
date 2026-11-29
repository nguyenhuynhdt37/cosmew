/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createSignal, onCleanup} from 'solid-js';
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
  const timedExternally = createMemo(() => props.elapsedMs !== undefined || props.animationTime !== undefined);
  createEffect(() => {
    if (timedExternally()) return;
    const timer = setInterval(() => setNow(Date.now()), moving() ? 125 : 1000);
    onCleanup(() => clearInterval(timer));
  });
  const elapsed = () => Math.max(0, props.elapsedMs ?? (props.animationTime ?? now()) - (props.startedAt ?? start));
  const elapsedLabel = createMemo(() => formatElapsed(elapsed()));
  const label = () => `${safeText(props.verb ?? turnVerb(props.seed ?? props.startedAt ?? start).present)}…`;
  return (
    <Box flexDirection="column" width={props.width} minWidth={0}>
      <Text>
        <Text color={ui.color(props.thinking ? 'thinking' : 'rule')}>
          {moving() ? SPINNER_FRAMES[Math.floor(elapsed() / 125) % SPINNER_FRAMES.length] : '✻'} {label()}
        </Text>
        {Math.floor(elapsed() / 1000) >= SPINNER_DETAIL_AFTER_SECONDS ? (
          <Text color={ui.color('dim')}>
            {` (${elapsedLabel()}${spinnerTokens(props.tokens)}`}
            {props.thinking && props.effort ? (
              <>
                {' '}
                · <Text color={ui.color('thinking')}>{`thinking with ${safeText(props.effort)} effort`}</Text>
              </>
            ) : null}
            {')'}
          </Text>
        ) : null}
      </Text>
      {props.tip ? (
        <ResultLine width={props.width}>
          <Text color={ui.color('dim')}>{`Tip: ${safeText(props.tip)}`}</Text>
        </ResultLine>
      ) : null}
    </Box>
  );
}
