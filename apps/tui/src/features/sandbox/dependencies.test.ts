import {expect, test} from 'bun:test';
import {session, dialogFixture} from '../../testing/dialog-fixture';

test('denial count resets on the next turn and counts only backend sandbox denial outcomes', async () => {
  let denied = true;
  const fixture = dialogFixture({
    startSession: () => ({...session, messages: []}),
    async *sendTurn() {
      if (denied)
        yield {
          type: 'toolResult',
          result: {callId: 'call-1', name: 'exec_command', status: 'error', code: 'SANDBOX_DENIED', content: 'denied'},
        } as const;
    },
  });
  fixture.client.updateSandbox({enabled: true});
  for await (const _ of fixture.client.sendMessage('first')) {
    /* consume */
  }
  expect(fixture.client.status().sandboxBlockedOperations).toBe(1);
  denied = false;
  for await (const _ of fixture.client.sendMessage('second')) {
    /* consume */
  }
  expect(fixture.client.status().sandboxBlockedOperations).toBe(0);
});
