const quietTurns = 3;

export function nextTurn(): Promise<void> {
  return new Promise(resolve => setImmediate(() => queueMicrotask(resolve)));
}

/** Renderer-independent bounded wait, shared by Ink and native session harnesses. */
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
