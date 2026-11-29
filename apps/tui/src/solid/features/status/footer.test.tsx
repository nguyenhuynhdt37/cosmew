/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {createSignal} from 'solid-js';
import {createClientFixture} from '../../../solid/testing';
import {Box, Text} from '../../ui';
import {renderSolid} from '../../testing/render-solid';
import {
  ComposerFooter,
  StatusLine,
  contextLeft,
  footerSuffix,
  modeLine,
  shortcutWidths,
  type ComposerFooterProps,
} from '.';

test('footer uses reference strings and updates temporary, bash, measured context and compact rows live', async () => {
  const [props, setProps] = createSignal<ComposerFooterProps>({mode: 'default', width: 100});
  const view = await renderSolid(() => <ComposerFooter {...props()} />, {width: 100});
  const change = async (next: ComposerFooterProps) => {
    setProps(next);
    await view.flush();
  };
  try {
    const labels = {
      default: '⏸ manual mode on',
      acceptEdits: '⏵⏵ accept edits on (shift+tab to cycle)',
      plan: '⏸ plan mode on (shift+tab to cycle)',
      bypassPermissions: '⏵⏵ bypass permissions on (shift+tab to cycle)',
    } as const;
    for (const mode of Object.keys(labels) as (keyof typeof labels)[]) {
      expect(modeLine(mode)).toBe(labels[mode]);
      await change({mode, width: 100});
      expect(view.frame()).toBe('  ' + labels[mode]);
    }
    await change({mode: 'plan', width: 100, message: 'Esc again to clear'});
    expect(view.frame()).toBe('  Esc again to clear');
    await change({mode: 'default', width: 100, remaining: 10});
    expect(view.frame()).toBe(
      ' '.repeat(100 - 'Context left until auto-compact: 10%'.length) + 'Context left until auto-compact: 10%',
    );
    await change({mode: 'plan', width: 100, busy: true, agents: 1});
    expect(view.frame()).toBe('  ⏸ plan mode on (shift+tab to cycle) · esc to interrupt · ← 1 agent · ↓ to manage');
    await change({mode: 'plan', width: 100, bash: true, busy: true, agents: 1});
    expect(view.frame()).toBe('  ! for shell mode');
    const context = {usedTokens: 42000, modelLimitTokens: 500000};
    await change({mode: 'default', width: 100, context});
    expect(view.frame()).toContain('Context [=---------] ~42k/500k · 8%');
    await change({mode: 'default', width: 36, context});
    expect(view.frame()).toMatch(/manual mode on +Ctx ~42k\/500k$/);
    await change({mode: 'default', width: 24, context});
    expect(
      view
        .frame()
        .split('\n')
        .map(line => line.trim()),
    ).toEqual(['⏸ manual mode on', '~42k/500k']);
    await change({mode: 'default', width: 100, context: {...context, modelLimitTokens: null}});
    expect(view.frame()).toContain('Context ~42k/?');
  } finally {
    await view.unmount();
  }
});

test('compatibility status export adds no rows', async () => {
  const client = createClientFixture().client;
  const view = await renderSolid(() => (
    <Box flexDirection="column">
      <Text>frame</Text>
      <StatusLine status={client.status()} usage={client.usage()} context={client.context()} />
    </Box>
  ));
  try {
    expect(view.frame()).toBe('frame');
  } finally {
    await view.unmount();
  }
});

test('context warning requires current measured usage, ignores estimates/stale/invalid limits, and starts below 20 percent', () => {
  const base = createClientFixture().client.context();
  const context = {
    ...base,
    outputReserve: 0,
    measuredCurrentHistory: true,
    lastMeasured: {
      source: 'provider' as const,
      usedTokens: 7650,
      limitTokens: 10000,
      measuredAt: '2026-11-19T00:00:00.000Z',
    },
  };
  expect(contextLeft(context)).toBe(10);
  const fixture = createClientFixture();
  fixture.client.updateUserPreferences({autoCompact: false});
  expect(contextLeft({...context, autoCompact: fixture.client.context().autoCompact})).toBeNull();
  expect(contextLeft({...context, measuredCurrentHistory: false})).toBeNull();
  expect(contextLeft({...context, lastMeasured: {...context.lastMeasured, source: 'estimate'}})).toBeNull();
  expect(contextLeft({...context, lastMeasured: {...context.lastMeasured, usedTokens: 6800}})).toBeNull();
  expect(contextLeft({...context, lastMeasured: {...context.lastMeasured, usedTokens: 10000}})).toBe(0);
  expect(contextLeft({...context, lastMeasured: {...context.lastMeasured, limitTokens: null}})).toBeNull();
  expect(contextLeft({...context, lastMeasured: {...context.lastMeasured, usedTokens: NaN}})).toBeNull();
  expect(contextLeft({...context, outputReserve: 10000})).toBeNull();
});

test('footer suffix order, pluralisation and shortcut widths stay shared with Ink', () => {
  expect(footerSuffix({})).toEqual([]);
  expect(footerSuffix({busy: true, agents: 1})).toEqual(['esc to interrupt', '← 1 agent', '↓ to manage']);
  expect(footerSuffix({agents: 3, shells: 1})).toEqual(['1 shell', '← 3 agents', '↓ to manage']);
  expect(footerSuffix({shells: 2})).toEqual(['2 shells', '↓ to manage']);
  expect(shortcutWidths(98)).toEqual([24, 35, 39]);
  expect(shortcutWidths(60)).toEqual([20, 20, 20]);
});
