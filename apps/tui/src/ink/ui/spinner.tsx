/** @jsxImportSource react */
import {useEffect, useState} from 'react';
import {Box, Text} from '../render';
import {useTheme} from '../theme';
import {ResultLine, safeText} from './text-line';
import {useUiTheme} from './ui-theme';
import {SPINNER_FRAMES, turnVerb, SPINNER_DETAIL_AFTER_SECONDS, formatElapsed, spinnerTokens} from './spinner-logic';
export * from './spinner-logic';
export interface SpinnerProps {
  /** Overrides the seeded verb (for example the active plan step). */
  verb?: string;
  /** Picks the verb and tip; defaults to `startedAt`. */
  seed?: string | number;
  startedAt?: number;
  elapsedMs?: number;
  /** Real output tokens from the SDK; omitted when unknown. */
  tokens?: number;
  /** Reasoning effort label; shown as `thinking with <effort> effort` only while `thinking` is true. */
  effort?: string;
  thinking?: boolean;
  /** Renders the `  ⎿  Tip: …` line under the spinner. */
  tip?: string;
  width?: number;
  animate?: boolean;
}
export function Spinner({
  verb,
  seed,
  startedAt,
  elapsedMs,
  tokens,
  effort,
  thinking = false,
  tip,
  width,
  animate = true,
}: SpinnerProps) {
  const theme = useTheme();
  const ui = useUiTheme();
  const [start] = useState(() => startedAt ?? Date.now());
  const [now, setNow] = useState(Date.now);
  const moving = animate && theme.animate;
  useEffect(() => {
    // Even reduced-motion mode keeps the elapsed clock current.
    if (elapsedMs !== undefined) return;
    const timer = setInterval(() => setNow(Date.now()), moving ? 100 : 1000);
    return () => clearInterval(timer);
  }, [moving, elapsedMs]);
  const elapsed = Math.max(0, elapsedMs ?? now - (startedAt ?? start));
  const label = `${safeText(verb ?? turnVerb(seed ?? startedAt ?? start).present)}…`;
  const showDetails = Math.floor(elapsed / 1000) >= SPINNER_DETAIL_AFTER_SECONDS;
  return (
    <Box flexDirection="column" width={width} minWidth={0}>
      <Text>
        <Text color={ui.color(thinking ? 'thinking' : 'rule')}>
          {moving ? SPINNER_FRAMES[Math.floor(elapsed / 100) % SPINNER_FRAMES.length] : '✻'} {label}
        </Text>
        {showDetails ? (
          <Text color={ui.color('dim')}>
            {` (${formatElapsed(elapsed)}${spinnerTokens(tokens)}`}
            {thinking && effort ? (
              <>
                {' '}
                · <Text color={ui.color('thinking')}>{`thinking with ${safeText(effort)} effort`}</Text>
              </>
            ) : null}
            {')'}
          </Text>
        ) : null}
      </Text>
      {tip ? (
        <ResultLine width={width}>
          <Text color={ui.color('dim')}>{`Tip: ${safeText(tip)}`}</Text>
        </ResultLine>
      ) : null}
    </Box>
  );
}
