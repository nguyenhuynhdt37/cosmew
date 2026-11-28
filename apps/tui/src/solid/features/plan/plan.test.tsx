/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {createSignal} from 'solid-js';
import type {PlanState} from '@cosmew/contracts';
import {renderSolid} from '../../testing/render-solid';
import {dialogFixture} from '../../../ink/features/picker/test-fixture';
import {Text} from '../../ui';
import {Plan, planWindow, activePlanLabel, usePlan, useTodoVisibility, todosFromInput} from '.';
const plan: PlanState = {
  updatedAt: '2026-11-18T00:00:00Z',
  explanation: 'Implement carefully',
  items: [
    {step: 'Read', status: 'completed'},
    {step: 'Code', status: 'in_progress', activeForm: 'Coding'},
    {step: 'Test', status: 'pending'},
    {step: 'Skipped', status: 'cancelled'},
  ],
};
test('window retains running step and activeForm and validates todo input', () => {
  expect(activePlanLabel(plan)).toBe('Coding');
  expect(planWindow(plan, 1)).toEqual([plan.items[1]!]);
  expect(planWindow(null)).toEqual([]);
  expect(todosFromInput({plan: [...plan.items, {step: 1, status: 'pending'}]})).toEqual(plan.items);
  expect(todosFromInput(null)).toEqual([]);
});
test('pinned checklist renders all states, collapses settled plan and expands on request', async () => {
  const [value, setValue] = createSignal(plan);
  const [expanded, setExpanded] = createSignal(false);
  const view = await renderSolid(() => <Plan plan={value()} width={50} expanded={expanded()} />);
  try {
    for (const row of ['☒ Read', '☐ Code', '☐ Test', '☒ Skipped']) expect(view.frame()).toContain(row);
    setValue({...plan, items: plan.items.map(item => ({...item, status: 'cancelled'}))});
    await view.flush();
    expect(view.frame()).not.toContain('[----------]');
    expect(view.frame()).not.toContain('Code');
    expect(view.frame()).toContain('0/4 completed · cancelled steps');
    setExpanded(true);
    await view.flush();
    expect(view.frame()).toContain('☒ Code');
  } finally {
    await view.unmount();
  }
});
test('usePlan reads real SDK port without generating requests', async () => {
  const {client} = dialogFixture();
  const view = await renderSolid(
    () => {
      const state = usePlan();
      return <Text>{state.activeLabel ?? 'no active plan'}</Text>;
    },
    {client},
  );
  try {
    expect(view.frame()).toContain('no active plan');
  } finally {
    await view.unmount();
  }
});
test('todo visibility toggles independently of durable plan state', async () => {
  let visibility!: ReturnType<typeof useTodoVisibility>;
  const view = await renderSolid(() => {
    visibility = useTodoVisibility();
    return <>{visibility.todosVisible ? <Plan plan={plan} /> : <Text>hidden</Text>}</>;
  });
  try {
    expect(view.frame()).toContain('☐ Code');
    visibility.toggleTodos();
    await view.flush();
    expect(view.frame()).toBe('hidden');
    visibility.toggleTodos();
    await view.flush();
    expect(view.frame()).toContain('☒ Read');
    expect(plan.items[1]?.status).toBe('in_progress');
  } finally {
    await view.unmount();
  }
});
const wrapped: PlanState = {
  updatedAt: plan.updatedAt,
  items: [
    {step: 'alpha', status: 'completed'},
    {step: 'beta step that is long enough to wrap onto a second row', status: 'in_progress'},
    {step: 'gamma', status: 'pending'},
  ],
};
test('checklist uses hanging connector and checkbox glyphs', async () => {
  const view = await renderSolid(() => <Plan plan={wrapped} width={30} />);
  try {
    const lines = view.frame().split('\n');
    expect(lines[0]).toBe('  ⎿  ☒ alpha');
    expect(lines[1]).toBe('     ☐ beta step that is long');
    expect(lines[2]).toMatch(/^ {5}\S/);
    expect(lines.at(-1)).toBe('     ☐ gamma');
  } finally {
    await view.unmount();
  }
});
for (const width of [40, 80, 120])
  test(`plan text matches Ink at ${width} columns`, async () => {
    const {createElement} = await import('react');
    const {Plan: InkPlan} = await import('../../../ink/features/plan');
    const {renderInk, settle} = await import('../../../ink/testing');
    for (const value of [
      plan,
      wrapped,
      {...plan, items: plan.items.map(item => ({...item, status: 'completed' as const}))},
    ]) {
      const ink = renderInk(createElement(InkPlan, {plan: value, width}));
      const solid = await renderSolid(() => <Plan plan={value} width={width} />, {width});
      try {
        await settle();
        expect(solid.frame()).toBe(ink.lastFrame() ?? '');
      } finally {
        ink.unmount();
        await solid.unmount();
      }
    }
  });
