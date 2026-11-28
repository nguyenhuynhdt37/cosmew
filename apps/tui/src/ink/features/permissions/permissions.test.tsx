/** @jsxImportSource react */
import {afterEach, expect, spyOn, test} from 'bun:test';
import {cleanup} from 'ink-testing-library';
import {Text} from '../../render';
import {renderInk, settle} from '../../testing';
import {dialogFixture, selection} from '../picker/test-fixture';
import {usePermissions} from './index';

afterEach(cleanup);
test('local rerenders reuse permission rules until an SDK permission revision changes', async () => {
  const fixture = dialogFixture();
  const readRules = spyOn(fixture.client, 'permissionRules');
  function Rules({tick}: {tick: number}) {
    const permissions = usePermissions();
    return <Text>{`${tick}: ${permissions.mode}: ${permissions.rules.allow.join(',')}`}</Text>;
  }
  try {
    const view = renderInk(<Rules tick={0} />, {fixture});
    await settle();
    const reads = readRules.mock.calls.length;
    expect(reads).toBe(1);
    for (let tick = 1; tick <= 4; tick++) {
      view.rerender(<Rules tick={tick} />);
      await settle();
    }
    expect(view.lastFrame()).toContain('4: default');
    expect(readRules.mock.calls.length).toBe(reads);
    fixture.client.emitReactiveEvent('streaming');
    fixture.client.emitReactiveEvent('reasoning');
    view.rerender(<Rules tick={4} />);
    await settle();
    expect(readRules.mock.calls.length).toBeGreaterThan(reads);
    const afterStreaming = readRules.mock.calls.length;
    view.rerender(<Rules tick={4} />);
    await settle();
    expect(readRules.mock.calls.length).toBe(afterStreaming);
    fixture.client.emitReactiveEvent('permission');
    await settle();
    expect(readRules.mock.calls.length).toBeGreaterThan(afterStreaming);
    fixture.client.addPermissionRule('allow', 'Bash(npm test:*)');
    await settle();
    expect(view.lastFrame()).toContain('Bash(npm test:*)');
    const afterUpdate = readRules.mock.calls.length;
    view.rerender(<Rules tick={5} />);
    await settle();
    expect(readRules.mock.calls.length).toBe(afterUpdate);
    fixture.client.setPermissionMode('plan');
    await settle();
    expect(view.lastFrame()).toContain('5: plan');
  } finally {
    readRules.mockRestore();
  }
});

test('permission rules also refresh when SDK state changes during a streaming turn', async () => {
  const fixture = dialogFixture({
    startSession: () => ({id: 'rules-stream', selection, messages: []}),
    async *sendTurn() {
      yield {type: 'textDelta', text: 'Streaming'};
    },
  });
  function Rules() {
    return <Text>{usePermissions().rules.allow.join(',')}</Text>;
  }
  const view = renderInk(<Rules />, {fixture});
  await settle();
  const events = fixture.client.sendMessage('Question')[Symbol.asyncIterator]();
  try {
    await events.next();
    fixture.client.addPermissionRule('allow', 'Read(src/**)');
    await settle();
    expect(view.lastFrame()).toContain('Read(src/**)');
  } finally {
    await events.return?.();
  }
});
