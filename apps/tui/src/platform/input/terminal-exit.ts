export type TerminalInput = NodeJS.ReadableStream & {
  isTTY?: boolean;
  setRawMode?: (mode: boolean) => unknown;
  unref?: () => void;
};
type TerminalOutput = NodeJS.WritableStream & {isTTY?: boolean};

// Safe terminal reset sequence sent on exit, including kitty keyboard pop (`\x1b[<u`).
// `LEAVE_ALTERNATE_SCREEN` is sent as a fallback if the renderer did not close cleanly.
export const RESET_TERMINAL =
  '\x1b[?2026l\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?1016l\x1b[?1004l\x1b[<u\x1b[?2004l\x1b[0m\x1b[?25h';
export const LEAVE_ALTERNATE_SCREEN = '\x1b[?1049l';
const REPLY_DRAIN_MS = 125;

/** OpenTUI requests cooked mode after native close. Keep input quiet until our drain finishes. */
export function deferCookedMode(stdin: TerminalInput): () => void {
  const setRawMode = stdin.setRawMode;
  if (!setRawMode) return () => {};
  const ownMethod = Object.getOwnPropertyDescriptor(stdin, 'setRawMode');
  stdin.setRawMode = raw => (raw ? setRawMode.call(stdin, true) : stdin);
  return () => {
    if (ownMethod) Object.defineProperty(stdin, 'setRawMode', ownMethod);
    else delete stdin.setRawMode;
  };
}

/** Drain queued and late replies while the line discipline cannot echo them to the shell. */
export async function restoreTerminal(
  stdin: TerminalInput,
  stdout: TerminalOutput,
  options?: {leaveAlternateScreen?: boolean},
): Promise<void> {
  if (!stdin.isTTY || !stdout.isTTY) return;
  const discard = () => {
    stdin.read();
  };
  try {
    if (stdin.setRawMode) {
      stdin.pause();
      stdin.setRawMode(true);
      stdin.on('readable', discard);
      discard();
    }
    stdout.write(options?.leaveAlternateScreen ? `${LEAVE_ALTERNATE_SCREEN}${RESET_TERMINAL}` : RESET_TERMINAL);
    if (stdin.setRawMode) {
      await Bun.sleep(REPLY_DRAIN_MS);
      discard();
    }
  } finally {
    stdin.removeListener('readable', discard);
    try {
      stdin.setRawMode?.(false);
    } finally {
      // A Bun TTY remains referenced after the readable listener is removed, even when paused.
      stdin.pause();
      stdin.unref?.();
    }
  }
}
