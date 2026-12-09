/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Conversation} from '@cosmew/core';
import {openPrivateDatabase, SqliteConversations} from '@cosmew/persistence';
import type {ModelPort, Usage} from '@cosmew/contracts';
import {dialogFixture, selection} from '../../apps/tui/src/core/features/picker/test-fixture';
import {openSolid, ENTER} from '../../apps/tui/src/solid/testing/solid-session';

test('measured usage reaches the native composer while the provider is still streaming', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cosmew-usage-tui-'));
  const db = openPrivateDatabase(root);
  const store = new SqliteConversations(db);
  const pricing: Usage = {
    inputTokens: 10_000,
    outputTokens: 2_300,
    cacheReadTokens: 6_000,
    cacheWriteTokens: 1_000,
    reasoningTokens: 1_800,
    costUSD: 0.0404,
  };
  const finish = Promise.withResolvers<void>();
  let requests = 0;
  const port: ModelPort = {
    async generate() {
      throw new Error('Stream-only fixture');
    },
    async *stream() {
      if (++requests === 1) {
        yield {type: 'textDelta', text: 'Still streaming'};
        yield {type: 'usage', usage: pricing};
        await finish.promise;
        yield {type: 'completed', finishReason: 'stop', usage: pricing};
      } else {
        yield {type: 'textDelta', text: 'Unknown price'};
        yield {type: 'completed', finishReason: 'stop', usage: {inputTokens: 18_000, outputTokens: 100, costUSD: null}};
      }
    },
  };
  const conversation = new Conversation(selection, port, store, undefined, undefined, undefined, undefined, {
    contextLimit: () => 150_000,
  });
  const {client} = dialogFixture({
    startSession: () => ({id: conversation.id, selection, messages: []}),
    getSession: id => store.get(id),
    validateAccount: async () => ({models: 1, validation: 'synthetic'}),
    sendTurn: (_id, text, signal) => conversation.send(text, signal),
  });
  client.trustWorkspace();
  client.createSession();
  const ui = await openSolid(client, {width: 80, rows: 24});
  try {
    await ui.press('Check usage');
    await ui.press(ENTER);
    await ui.waitFor('12.3K  8%  $0.04', 2_000);
    expect(client.isSending()).toBe(true);
    const chrome = () =>
      ui
        .frame()
        .split('\n')
        .filter(line => /12\.3K  8%  \$0\.04/.test(line));
    expect(chrome()).toMatchSnapshot();
    finish.resolve();
    await ui.idle();
    expect(chrome()).toHaveLength(1);

    await ui.submit('Check the next response');
    await ui.waitFor('18.1K  12%');
    expect(ui.frame()).not.toContain('$0.04');
    expect(client.usage().totalTokens).toBe(30_400);
    expect(store.get(conversation.id)?.turns?.at(-1)?.responseContext?.usedTokens).toBe(18_100);
  } finally {
    finish.resolve();
    await ui.close();
    db.close();
    rmSync(root, {recursive: true, force: true});
  }
});
