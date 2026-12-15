const quietTurns = 3;

export function nextTurn(): Promise<void> {
  return new Promise(resolve => setImmediate(() => queueMicrotask(resolve)));
}

/** Renderer-independent bounded wait shared by TUI session harnesses. */
export async function waitForCondition<T>(check: () => T | undefined, timeoutMs: number): Promise<T | undefined> {
  const deadline = performance.now() + timeoutMs;
  for (let turn = 0; ; turn++) {
    const result = check();
    if (result !== undefined) return result;
    const remaining = deadline - performance.now();
    if (remaining <= 0) return undefined;
    if (turn >= quietTurns) await Bun.sleep(Math.min(5, remaining));
    await nextTurn();
  }
}

const views = new Map<() => Promise<void>, () => unknown>();
const frames = new Set<WeakRef<{lastFrame(): string | undefined; frames: readonly string[]}>>();
const inputs = new Set<Promise<void>>();

/** Stream-style callers may not await writes; settling must still honor the native parser deadline. */
export function trackInput(input: Promise<void>): Promise<void> {
  inputs.add(input);
  void input.then(
    () => inputs.delete(input),
    () => inputs.delete(input),
  );
  return input;
}

export function trackFrames<T extends {lastFrame(): string | undefined; frames: readonly string[]}>(view: T): T {
  frames.add(new WeakRef(view));
  return view;
}

/** Drain native paints as well as SDK promise work for Solid test harnesses. */
export function trackSolidFlush(flush: () => Promise<void>, snapshot: () => unknown): () => void {
  views.set(flush, snapshot);
  return () => views.delete(flush);
}

function snapshot() {
  const result = [...views.values()].map(read => read());
  for (const ref of frames) {
    const view = ref.deref();
    if (view) result.push(`${view.frames.length}:${view.lastFrame()}`);
    else frames.delete(ref);
  }
  return result;
}

export async function settle(ms = 0, timeoutMs = 2000, {quietMs = 0} = {}): Promise<void> {
  const started = performance.now();
  let previous = snapshot();
  let quiet = 0;
  let quietSince = started;
  while (performance.now() - started < timeoutMs) {
    if (inputs.size) await Promise.all([...inputs]);
    await nextTurn();
    for (const flush of views.keys()) await flush();
    const current = snapshot();
    const unchanged = current.length === previous.length && current.every((value, index) => value === previous[index]);
    quiet = unchanged ? quiet + 1 : 0;
    if (!unchanged) quietSince = performance.now();
    previous = current;
    if (quiet >= 3 && performance.now() >= Math.max(started + ms, quietSince + quietMs)) return;
    if (quiet >= 3) await Bun.sleep(5);
  }
  throw new Error(`Solid did not settle within ${timeoutMs}ms; last frame:\n${previous.at(-1) ?? ''}`);
}

export async function waitForFrame(
  view: {lastFrame(): string | undefined},
  predicate: (frame: string) => boolean,
  timeoutMs = 2000,
): Promise<string> {
  const started = performance.now();
  do {
    await settle();
    const frame = view.lastFrame() ?? '';
    if (predicate(frame)) return frame;
    await Bun.sleep(5);
  } while (performance.now() - started < timeoutMs);
  throw new Error(`Timed out waiting for Solid frame; last frame:\n${view.lastFrame() ?? ''}`);
}
