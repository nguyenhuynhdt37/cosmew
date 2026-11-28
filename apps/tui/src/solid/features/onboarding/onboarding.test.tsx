/** @jsxImportSource @opentui/solid */
import {afterEach, expect, test} from 'bun:test';
import type {JSX} from '@opentui/solid';
import {defaultAppearance} from '@cosmew/contracts';
import {createClientFixture} from '../../../ink/testing';
import {renderSolid} from '../../testing/render-solid';
const views: Awaited<ReturnType<typeof renderSolid>>[] = [];
afterEach(async () => {
  for (const view of views.splice(0)) await view.unmount();
});
async function renderGate(tree: () => JSX.Element, options: {fixture: ReturnType<typeof createClientFixture>}) {
  const view = await renderSolid(tree, {client: options.fixture.client, width: 80, rows: 60});
  views.push(view);
  return {...view, lastFrame: view.frame, frames: [view.frame()]};
}
async function waitForFrame(view: Awaited<ReturnType<typeof renderGate>>, predicate: (frame: string) => boolean) {
  for (let n = 0; n < 100; n++) {
    await view.flush();
    const frame = view.frame();
    view.frames.push(frame);
    if (predicate(frame)) return frame;
    await Bun.sleep(5);
  }
  throw Error('Timed out: ' + view.frame());
}
import {StartupGate, useStartupGate} from '../startup-gate';
import {nextStep} from './logic';

test('completed steps and an existing account determine the first missing step', () => {
  expect(nextStep([], false)).toBe('theme');
  expect(nextStep(['theme'], false)).toBe('auth');
  expect(nextStep([], true)).toBe('theme');
  expect(nextStep(['theme'], true)).toBe('security');
  expect(nextStep(['theme', 'auth', 'security'], false)).toBeUndefined();
});

for (const width of [80, 40]) {
  test(`onboarding resumes at Connect and goes through security before trust at ${width} columns`, async () => {
    const completed: string[] = [];
    const fixture = createClientFixture({
      appearanceStore: {
        read: defaultAppearance,
        write: () => {},
        onboardingState: () => ({completed, hasStoredTheme: false}),
        completeOnboardingStep: step => {
          completed.push(step);
        },
      },
    });
    function Gate() {
      const gate = useStartupGate({onReady() {}, onExit() {}});
      return <StartupGate state={gate} width={width} />;
    }
    const view = await renderGate(() => <Gate />, {fixture});
    const step = (v: typeof view, title: string, prompt: string) =>
      waitForFrame(v, frame => frame.includes(title) && frame.includes(prompt));
    const theme = await step(view, "Let's get started.", 'To change this later, run /theme');
    await view.press('\r');
    await step(view, 'Connect', 'Skip for now');
    expect(completed).toEqual(['theme']);
    await view.unmount();

    const resumed = await renderGate(() => <Gate />, {fixture});
    const auth = await step(resumed, 'Connect', '❯ Skip for now');
    await resumed.press('\r');
    const security = await step(resumed, 'Security notes:', 'Enter to continue');
    expect(completed).toEqual(['theme', 'auth']);
    expect(resumed.lastFrame()).toContain('Cosmew can make mistakes.');
    expect(resumed.lastFrame()).toContain('prompt injection');
    await resumed.press('\r');
    const trust = await step(resumed, 'Accessing workspace:', 'Enter to confirm');
    expect([theme, auth, security, trust].join('\n\n')).toMatchSnapshot();
    await resumed.unmount();
    expect(completed).toEqual(['theme', 'auth', 'security']);
  });
}

test('an existing account and stored theme see the security notes once', async () => {
  const completed = new Set<string>();
  const fixture = createClientFixture({
    listAccounts: () => [
      {
        id: 'existing',
        alias: 'Existing',
        providerId: 'fixture',
        credential: {kind: 'none'},
        status: 'valid',
        validatedAt: null,
      },
    ],
    appearanceStore: {
      read: defaultAppearance,
      write() {},
      onboardingState: () => ({completed: [...completed], hasStoredTheme: true}),
      completeOnboardingStep: id => {
        completed.add(id);
      },
    },
  });
  function Gate() {
    const state = useStartupGate({onReady() {}, onExit() {}});
    return <StartupGate state={state} width={80} />;
  }
  const view = await renderGate(() => <Gate />, {fixture});
  await waitForFrame(view, frame => frame.includes('Security notes:') && frame.includes('Enter to continue'));
  expect(view.frames.join('\n')).not.toMatch(/Let's get started|Skip for now/);
  await view.press('\r');
  await waitForFrame(view, frame => frame.includes('Accessing workspace:'));
  expect([...completed]).toEqual(['theme', 'auth', 'security']);
  await view.unmount();
  const restarted = await renderGate(() => <Gate />, {fixture});
  await waitForFrame(restarted, frame => frame.includes('Accessing workspace:'));
  expect(restarted.frames.join('\n')).not.toContain('Security notes:');
  await restarted.unmount();
});

for (const width of [40, 80, 120])
  test(`security notes match Ink at ${width} columns`, async () => {
    const {createElement} = await import('react');
    const {Onboarding: InkOnboarding} = await import('../../../ink/features/onboarding');
    const {renderInk: renderReact, settle} = await import('../../../ink/testing');
    const {Onboarding} = await import('.');
    const fixture = createClientFixture();
    const ink = renderReact(createElement(InkOnboarding, {step: 'security', finish() {}, width}), {fixture});
    const solid = await renderSolid(() => <Onboarding step="security" finish={() => {}} width={width} />, {
      client: fixture.client,
      width,
      rows: 60,
    });
    try {
      await settle();
      expect(solid.frame()).toBe(ink.lastFrame() ?? '');
    } finally {
      ink.unmount();
      await solid.unmount();
    }
  });
