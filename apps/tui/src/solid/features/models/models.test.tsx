/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {FutrynError} from '@cosmew/contracts';
import {render, routed, key} from '../models/testing';
import {settle, waitForFrame} from '../../../solid/testing';
import {dialogFixture, provider, account, model, selection} from '../../../core/features/picker/test-fixture';
import {ModelsDialog, EffortDialog} from '.';
const down = '\x1b[B',
  enter = '\r',
  esc = '\x1b';
test('models select advertised effort through public SDK', async () => {
  const fixture = dialogFixture({
    selectModel: () => selection,
  });
  const view = await routed(() => <ModelsDialog />, fixture);
  await settle();
  await key(view, enter);
  await key(view, 'high');
  await key(view, enter);
  expect(fixture.client.status().reasoningEffort).toBe('high');
});
test('model discovery aborts on close', async () => {
  let signal: AbortSignal | undefined;
  let finish: () => void = () => {};
  const fixture = dialogFixture({
    discoverModels: async (_a, s) => {
      signal = s;
      await new Promise<void>(r => {
        finish = r;
      });
      throw new FutrynError('CANCELLED');
    },
  });
  const view = await routed(() => <ModelsDialog />, fixture);
  await settle();
  await key(view, '\u0012');
  expect(view.lastFrame()).toContain('Discovering');
  await key(view, esc);
  expect(signal?.aborted).toBe(true);
  finish();
  await settle();
  expect(view.lastFrame()).not.toContain('Model /');
});
test('effort picker blocks changes while streaming', async () => {
  const fixture = dialogFixture();
  const view = await render(() => <EffortDialog isStreaming />, fixture);
  await settle();
  await key(view, 'high');
  await key(view, enter);
  expect(fixture.client.status().reasoningEffort).not.toBe('high');
  expect(view.lastFrame()).toContain('Cancel the active');
});
test('model picker s and effort slider s apply only to this session without saving settings', async () => {
  const fixture = dialogFixture({
    selectModel: () => {
      throw new Error('persistent selection forbidden');
    },
  });
  const before = JSON.stringify(fixture.settings);
  const view = await routed(() => <ModelsDialog />, fixture);
  await settle();
  await key(view, '\u001b[C');
  await key(view, 's');
  expect(fixture.client.status().reasoningEffort).toBe('high');
  expect(JSON.stringify(fixture.settings)).toBe(before);
  expect(view.lastFrame()).not.toContain('Not implemented');
  await view.unmount();
  const effort = await routed(() => <EffortDialog />, fixture);
  await settle();
  await key(effort, '\u001b[D');
  await key(effort, 's');
  expect(fixture.client.status().reasoningEffort).toBe('low');
  expect(JSON.stringify(fixture.settings)).toBe(before);
});
test('effort Auto without levels explains configuration and resets with Enter or s', async () => {
  for (const input of [enter, 's']) {
    const fixture = dialogFixture({
      cachedModels: () => [
        {
          ...model,
          reasoningEfforts: undefined,
        },
      ],
    });
    const keyName = account.id + ':' + model.id;
    fixture.settings.reasoningPreferences = {
      [keyName]: 'high',
    };
    const before = JSON.stringify(fixture.settings);
    const view = await routed(() => <EffortDialog />, fixture);
    await settle();
    const frame = view.lastFrame()!;
    expect(frame).toContain('No effort levels known for');
    expect(frame).toContain('sample-model');
    expect(frame).toContain('~/.cosmew/config.toml');
    expect(frame).not.toContain('←/→ to adjust');
    await key(view, input);
    expect(view.lastFrame()).not.toContain('Reasoning effort');
    expect(view.lastFrame()).not.toContain('Action failed');
    if (input === 's') expect(JSON.stringify(fixture.settings)).toBe(before);
    else expect(fixture.settings.reasoningPreferences?.[keyName]).toBeUndefined();
    await view.unmount();
  }
});
test.each([
  {
    protocol: 'anthropic' as const,
    reasoningOptions: {
      efforts: ['low', 'xhigh'] as ('low' | 'xhigh')[],
    },
  },
  {
    protocol: 'gemini' as const,
    reasoningOptions: {
      budgetMin: 128,
    },
  },
])('effort and model panels show SDK levels for $protocol', async ({protocol, reasoningOptions}) => {
  const reasoningEfforts = ['low', 'xhigh'];
  const fixture = dialogFixture({
    listProviders: () => [
      {
        ...provider,
        protocol,
      },
    ],
    cachedModels: () => [
      {
        ...model,
        reasoningEfforts,
        reasoningOptions,
      },
    ],
  });
  fixture.settings.providers = [
    {
      ...provider,
      protocol,
    },
  ];
  const budgetHint = 'Budget-based thinking: level sets the token budget';
  const assertLevels = (frame: string) => {
    expect(frame).toContain('low');
    expect(frame).toContain('xhigh');
    expect(frame).not.toMatch(/no wire mapping|No effort levels known|medium/);
    if ('budgetMin' in reasoningOptions) expect(frame).toContain(budgetHint);
    else expect(frame).not.toContain(budgetHint);
  };
  const view = await routed(() => <EffortDialog />, fixture);
  assertLevels(await waitForFrame(view, frame => frame.includes('Auto · provider default')));
  await view.unmount();
  const models = await routed(() => <ModelsDialog />, fixture);
  assertLevels(await waitForFrame(models, frame => frame.includes(model.id)));
  await key(models, enter);
  assertLevels(await waitForFrame(models, frame => frame.includes('Auto · provider default')));
  await models.unmount();
});
test('model panel explains unknown levels and its Auto option closes without error', async () => {
  const fixture = dialogFixture({
    cachedModels: () => [
      {
        ...model,
        reasoningEfforts: undefined,
      },
    ],
    selectModel: () => selection,
  });
  const view = await routed(() => <ModelsDialog />, fixture);
  await settle();
  expect(view.lastFrame()).toContain('No effort levels known');
  await key(view, enter);
  expect(view.lastFrame()).toContain('~/.cosmew/config.toml');
  await key(view, enter);
  expect(view.lastFrame()).not.toContain('Model ·');
  expect(view.lastFrame()).not.toContain('Action failed');
});
test('grok-4.7 discovered levels appear in effort and model panels and save xhigh', async () => {
  const grok = {
    ...model,
    id: 'grok-4.7',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
  };
  const fixture = dialogFixture({
    cachedModels: () => [grok],
    resolveSelection: () => ({
      ...selection,
      modelId: grok.id,
    }),
  });
  const view = await routed(() => <EffortDialog />, fixture);
  await settle();
  for (const level of ['Auto', 'low', 'medium', 'high', 'xhigh']) expect(view.lastFrame()).toContain(level);
  for (let i = 0; i < 4; i++) await key(view, '\u001b[C');
  await key(view, enter);
  expect(fixture.client.status().reasoningEffort).toBe('xhigh');
  await view.unmount();
  const panel = await routed(() => <ModelsDialog />, fixture);
  await settle();
  expect(panel.lastFrame()).toContain('low · medium · high · xhigh');
});
test('model panel hides non-coding metadata and a reveals it without filtering the list', async () => {
  const image = {
    ...model,
    id: 'excluded-image',
    capabilities: {
      ...model.capabilities,
      text: 'unsupported' as const,
    },
  };
  const fixture = dialogFixture({
    cachedModels: () => [model, image],
  });
  const view = await routed(() => <ModelsDialog />, fixture);
  await settle();
  expect(view.lastFrame()).toContain('1 non-coding models hidden');
  expect(view.lastFrame()).not.toContain('excluded-image');
  await key(view, 'a');
  expect(view.lastFrame()).toContain('excluded-image');
  await key(view, 'a');
  expect(view.lastFrame()).not.toContain('excluded-image');
});
test('SDK discovery defaults to coding models and all restores the complete catalog', async () => {
  const image = {
    ...model,
    id: 'image',
    capabilities: {
      ...model.capabilities,
      tools: 'unsupported' as const,
    },
  };
  const manual = {
    ...image,
    id: 'manual',
    source: 'manual' as const,
  };
  const selected = {
    ...image,
    id: model.id,
  };
  const fixture = dialogFixture({
    discoverModels: async () => ({
      models: [selected, image, manual],
      stale: false,
    }),
  });
  expect((await fixture.client.discoverModels()).models.map(m => m.id)).toEqual([model.id, 'manual']);
  expect(
    (
      await fixture.client.discoverModels({
        all: true,
      })
    ).models,
  ).toHaveLength(3);
});
test('model effort subpanel s applies the highlighted effort only for this session', async () => {
  const fixture = dialogFixture({
    selectModel: () => selection,
  });
  const before = structuredClone(fixture.settings);
  const view = await routed(() => <ModelsDialog />, fixture);
  await settle();
  await key(view, enter);
  await key(view, down);
  await key(view, 's');
  expect(fixture.client.status().reasoningEffort).toBe('low');
  expect(fixture.settings).toEqual(before);
});
for (const Panel of [EffortDialog, ModelsDialog]) {
  for (const fails of [false, true]) {
    test(`${Panel.name} refreshes missing effort levels silently (failure=${fails})`, async () => {
      let finish!: () => void;
      let current: typeof model = {
        ...model,
        reasoningEfforts: undefined,
      };
      let calls = 0;
      const fixture = dialogFixture({
        cachedModels: () => [current],
        refreshModelMetadata: () => {
          calls++;
          return new Promise<void>((resolve, reject) => {
            finish = () => {
              if (fails) reject(new Error('private transport error'));
              else {
                current = {
                  ...model,
                };
                resolve();
              }
            };
          });
        },
      });
      const view = await routed(() => <Panel />, fixture);
      await settle();
      expect(view.lastFrame()).toContain('Loading effort levels…');
      finish();
      await settle();
      await view.flush();
      expect(view.lastFrame()).not.toContain('Loading effort levels…');
      expect(view.lastFrame()).not.toContain('private transport error');
      expect(view.lastFrame()).toContain(fails ? 'No effort levels known' : 'high');
      expect(calls).toBe(1);
      await view.unmount();
    });
  }
}
