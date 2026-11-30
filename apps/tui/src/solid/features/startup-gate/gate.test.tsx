/** @jsxImportSource @opentui/solid */
import {afterEach, expect, test} from 'bun:test';
import type {JSX} from '@opentui/solid';
import {FutrynError, ProviderBillingError} from '@cosmew/contracts';
import {SolidShell} from '../../shell';
import {createClientFixture} from '../../../solid/testing';
import {renderSolid} from '../../testing/render-solid';
const views: Awaited<ReturnType<typeof renderSolid>>[] = [];
afterEach(async () => {
  for (const view of views.splice(0)) await view.unmount();
});
async function render(
  tree: () => JSX.Element,
  client: NonNullable<Parameters<typeof renderSolid>[1]>['client'],
  width = 90,
) {
  const view = await renderSolid(tree, {client, width, rows: 40});
  views.push(view);
  return {...view, lastFrame: view.frame};
}
async function waitForFrame(view: Awaited<ReturnType<typeof render>>, predicate: (frame: string) => boolean) {
  for (let n = 0; n < 100; n++) {
    await view.flush();
    const frame = view.frame();
    if (predicate(frame)) return frame;
    await Bun.sleep(5);
  }
  throw Error('Timed out: ' + view.frame());
}
import {account, dialogFixture, selection} from '../../../core/features/picker/test-fixture';

const ready = (view: Awaited<ReturnType<typeof render>>) =>
  waitForFrame(view, frame => frame.includes('manual mode on'));

test('a signed-out user reaches the composer and a send keeps the draft without touching the provider', async () => {
  let probes = 0;
  const {client} = createClientFixture({
    validateAccount: async () => {
      probes++;
      throw new Error('Unexpected request');
    },
  });
  client.trustWorkspace();
  const view = await render(() => <SolidShell client={client} />, client);
  await ready(view);
  await view.press('keep this draft');
  await waitForFrame(view, frame => frame.includes('keep this draft'));
  await view.press('\r');
  await waitForFrame(view, frame => frame.includes('Sign in to send') && frame.includes('Connect a provider'));
  await view.press('\x1b');
  await waitForFrame(view, frame => frame.includes('keep this draft') && !frame.includes('Connect a provider'));
  expect(probes).toBe(0);
});

test('a connected account sends the first real prompt without a validation request', async () => {
  const calls: string[] = [];
  const {client} = dialogFixture({
    validateAccount: async (_account, _signal, generate) => {
      calls.push(generate ? 'verify' : 'catalog');
      return {models: 1, validation: 'fixture'};
    },
    startSession: () => ({id: 'fixture-session', selection, messages: []}),
    async *sendTurn(_id, content) {
      calls.push(content);
      yield {type: 'textDelta', text: 'Fixture reply'};
    },
  });
  client.trustWorkspace();
  const view = await render(() => <SolidShell client={client} />, client);
  await ready(view);
  expect(calls).toEqual([]);
  for (const prompt of ['first prompt', 'second prompt']) {
    await view.press(prompt);
    await waitForFrame(view, frame => frame.includes(prompt));
    await view.press('\r');
    await waitForFrame(view, frame => calls.includes(prompt) && frame.includes('Fixture reply'));
  }
  expect(calls).toEqual(['first prompt', 'second prompt']);
});

test('a connected account without a selected model opens the model picker and keeps the draft', async () => {
  const {client} = dialogFixture({resolveSelection: () => null});
  client.trustWorkspace();
  const view = await render(() => <SolidShell client={client} />, client);
  await ready(view);
  await view.press('save this draft');
  await waitForFrame(view, frame => frame.includes('save this draft'));
  await view.press('\r');
  await waitForFrame(view, frame => frame.includes('Select a model to send') && frame.includes('Select model'));
  await view.press('\x1b');
  await waitForFrame(view, frame => frame.includes('save this draft') && !frame.includes('Select model'));
  expect(client.activeSession()).toBeNull();
});

test('verification shares in-flight work and scopes results by model and credential generation', async () => {
  let selected = selection;
  const checked: Array<[string | undefined, number | undefined]> = [];
  const fixture = dialogFixture({
    resolveSelection: () => selected,
    validateAccount: async target => {
      checked.push([target.defaultModel, target.authGeneration]);
      return {models: 1, validation: 'fixture'};
    },
  });
  const {client} = fixture;
  expect(await Promise.all([client.verifyAccount(), client.verifyAccount()])).toEqual([{ok: true}, {ok: true}]);
  selected = {...selected, modelId: 'other-model'};
  expect(await client.verifyAccount()).toEqual({ok: true});
  fixture.settings.accounts = [{...account, authGeneration: 2}];
  expect(await client.verifyAccount()).toEqual({ok: true});
  selected = selection;
  expect(await client.verifyAccount()).toEqual({ok: true});
  expect(checked).toEqual([
    [selection.modelId, undefined],
    ['other-model', undefined],
    ['other-model', 2],
    [selection.modelId, 2],
  ]);
});

test('explicit SDK verification retries a failed model check without changing the selection', async () => {
  let probes = 0;
  const {client} = dialogFixture({
    validateAccount: async () => {
      if (++probes === 1) throw new FutrynError('INVALID_INPUT');
      return {models: 1, validation: 'fixture'};
    },
  });
  expect(await client.verifyAccount()).toEqual({ok: false, reason: 'model'});
  expect(await client.verifyAccount()).toEqual({ok: true});
  expect(probes).toBe(2);
});

test('a failed first turn gives sign-in guidance and remains available in prompt history', async () => {
  const prompts: string[] = [];
  const {client} = dialogFixture({
    startSession: () => ({id: 'fixture-session', selection, messages: []}),
    async *sendTurn(_id, content) {
      prompts.push(content);
      if (prompts.length === 1) throw new FutrynError('AUTH');
      yield {type: 'textDelta', text: 'Recovered reply'};
    },
  });
  client.trustWorkspace();
  const view = await render(() => <SolidShell client={client} />, client);
  await ready(view);
  await view.press('preserved prompt');
  await view.press('\r');
  const failure = await waitForFrame(view, frame => frame.includes('Request failed [AUTH]'));
  expect(failure).toContain('Use /login or /model.');
  expect(prompts).toEqual(['preserved prompt']);
  await view.press('\x1b[A');
  await view.press('\r');
  await waitForFrame(view, frame => frame.includes('Recovered reply'));
  expect(prompts).toEqual(['preserved prompt', 'preserved prompt']);
});

test('first-turn billing failure shows the provider hint and billing guidance in the transcript', async () => {
  const {client} = dialogFixture({
    startSession: () => ({id: 'fixture-session', selection, messages: []}),
    async *sendTurn() {
      throw new ProviderBillingError('Add credits at https://grok.com/');
    },
  });
  client.trustWorkspace();
  const view = await render(() => <SolidShell client={client} />, client, 110);
  await ready(view);
  await view.press('billing draft');
  await waitForFrame(view, frame => frame.includes('billing draft'));
  await view.press('\r');
  const frame = await waitForFrame(view, frame => frame.includes('Request failed [PROVIDER_BILLING]'));
  expect(frame.replace(/\s+/g, ' ')).toContain('Provider credits or quota ran out.');
  expect(frame.replace(/\s+/g, ' ')).toContain('Provider says: Add credits at https://grok.com/');
  expect(frame.replace(/\s+/g, ' ')).toContain('Check billing or use /model.');
});
