export interface SpinnerProps {
  /** Overrides the seeded verb (for example the active plan step). */
  verb?: string;
  /** Picks the verb and tip; defaults to `startedAt`. */
  seed?: string | number;
  startedAt?: number;
  elapsedMs?: number;
  /** The shell's shared animation clock while the transcript is streaming. */
  animationTime?: () => number;
  /** Real output tokens from the SDK; omitted when unknown. */
  tokens?: number;
  /** Reasoning effort label; shown as `thinking with <effort> effort` only while `thinking` is true. */
  effort?: string;
  thinking?: boolean;
  /** Shows a tip beside the activity when both fit on one row. */
  tip?: string;
  /** Static waiting label shown with a pause glyph instead of an animated spinner. */
  waitingLabel?: string;
  width?: number;
  animate?: boolean;
}
