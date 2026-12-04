import type {ToolResult} from '@cosmew/contracts';

function outputOf(result: ToolResult): string {
  const output = /\nOutput(?: \([^\n]*\))?:\n([\s\S]*)$/.exec(result.content)?.[1];
  return output && output !== '(no output)' ? output : '';
}

/** Poll the existing session and retain output across the tool's per-call capture windows. */
export async function collectSession(
  initial: ToolResult,
  stdin: (input: {session_id: string; chars: ''; yield_time_ms: number}) => Promise<ToolResult>,
  ready: (output: string) => boolean = () => false,
) {
  // Generous for loaded hosts; well under the 30 s test timeouts that use it.
  const deadline = performance.now() + 15_000;
  let result = initial;
  let output = outputOf(initial);
  while (result.sessionId && !ready(output)) {
    if (performance.now() >= deadline) throw new Error(`Session timed out waiting for output or exit: ${output}`);
    result = await stdin({session_id: result.sessionId, chars: '', yield_time_ms: 250});
    output += outputOf(result);
  }
  return {result, output};
}
