import {expect, test} from 'bun:test';
import {execCli} from '../../apps/cli/src/cli/exec/cli';
import {applyExecModelPreferences} from '../../apps/cli/src/cli/exec/fallback';

test('blank effort is rejected before startup', async () => {
  expect(await execCli(['--effort', '', 'example task'])).toBe(64);
});

test('headless effort waits for the model catalog and uses the session override', async () => {
  const calls: unknown[] = [];
  const metadata = Promise.withResolvers<void>();
  const client = {
    refreshModelMetadata: () => {
      calls.push('refresh');
      return metadata.promise;
    },
    setReasoningEffort: (...args: unknown[]) => {
      calls.push(args);
    },
    setFastMode: (...args: unknown[]) => {
      calls.push(args);
    },
  };
  await applyExecModelPreferences(client, {});
  expect(calls).toEqual([]);
  const selection = applyExecModelPreferences(client, {effort: 'high', fast: true});
  expect(calls).toEqual(['refresh']);
  metadata.resolve();
  await selection;
  expect(calls).toEqual(['refresh', ['high', {scope: 'session'}], [true]]);
});

test('cancelling effort metadata resolution leaves both preferences untouched', async () => {
  const controller = new AbortController();
  const client = {
    refreshModelMetadata: () => new Promise<void>(() => {}),
    setReasoningEffort: () => {
      throw new Error('effort set after cancellation');
    },
    setFastMode: () => {
      throw new Error('fast mode set after cancellation');
    },
  };
  const selection = applyExecModelPreferences(client, {effort: 'high', fast: true}, controller.signal);
  controller.abort();
  await expect(selection).rejects.toMatchObject({code: 'CANCELLED'});
});
