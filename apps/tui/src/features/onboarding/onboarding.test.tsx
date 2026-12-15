/** @jsxImportSource @opentui/solid */
import {afterEach, expect, test} from 'bun:test';
import type {JSX} from '@opentui/solid';
import {defaultAppearance} from '@cosmew/contracts';
import {createClientFixture} from '../../testing/client-fixture';
import {renderSolid} from '../../testing/render-solid';
import {stringCells} from '../../ui/primitives/text-line';
import {SecurityNotes} from './main';
const views: Awaited<ReturnType<typeof renderSolid>>[] = [];
afterEach(async () => {
  for (const view of views.splice(0)) await view.unmount();
});
async function renderGate(
  tree: () => JSX.Element,
  options: {fixture: ReturnType<typeof createClientFixture>; width?: number; rows?: number},
) {
  const view = await renderSolid(tree, {
    client: options.fixture.client,
    width: options.width ?? 80,
    rows: options.rows ?? 60,
  });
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
import {StartupGate, useStartupGate} from '../startup-gate/main';
import {nextStep, previousStep} from './logic';
import {ESC} from '../../testing/solid-session';

test('completed steps and an existing account determine the first missing step', () => {
  expect(nextStep([], false, true)).toBe('language');
  expect(nextStep(['language'], false, true)).toBe('theme');
  expect(nextStep([], false)).toBe('theme');
  expect(nextStep(['theme'], false)).toBe('auth');
  expect(nextStep([], true)).toBe('theme');
  expect(nextStep(['theme'], true)).toBe('security');
  expect(nextStep(['theme', 'auth', 'security'], false)).toBeUndefined();
  expect(previousStep(['theme', 'auth', 'security'], 'theme')).toBeUndefined();
  expect(previousStep(['theme', 'auth', 'security'], 'auth')).toBe('theme');
  expect(previousStep(['theme', 'auth', 'security'], 'security')).toBe('auth');
  expect(previousStep(['theme', 'auth', 'security'], undefined)).toBe('security');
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
    await step(view, 'Language / Ngôn ngữ', 'Tiếng Việt');
    await view.press('\r');
    const theme = await step(view, 'Choose a theme', 'To change this later, run /theme');
    await view.press('\r');
    await step(view, 'Connect', 'Skip for now');
    expect(completed).toEqual(['language', 'theme']);
    await view.unmount();

    const resumed = await renderGate(() => <Gate />, {fixture});
    const auth = await step(resumed, 'Connect', '❯ Skip for now');
    await resumed.press('\r');
    const security = await step(resumed, 'Security notes:', 'Enter to continue · Esc back');
    expect(completed).toEqual(['language', 'theme', 'auth']);
    expect(resumed.lastFrame()).toContain('Cosmew can make mistakes.');
    expect(resumed.lastFrame()).toContain('prompt injection');
    await resumed.press('\r');
    const trust = await step(resumed, 'Accessing workspace:', 'Enter confirm · Esc back');
    expect([theme, auth, security, trust].join('\n\n')).toMatchSnapshot();
    await resumed.unmount();
    expect(completed).toEqual(['language', 'theme', 'auth', 'security']);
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
  await waitForFrame(
    view,
    frame => frame.includes('Security notes:') && frame.includes('Enter to continue · Esc exit'),
  );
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
    const {settle} = await import('../../testing/wait');
    const {Onboarding} = await import('./main');
    const fixture = createClientFixture();

    const solid = await renderSolid(() => <Onboarding step="security" finish={() => {}} width={width} />, {
      client: fixture.client,
      width,
      rows: 60,
    });
    try {
      await settle();
      expect(solid.frame()).toMatchSnapshot();
    } finally {
      await solid.unmount();
    }
  });

test('Esc navigates backward across onboarding steps and exits only from the first step', async () => {
  const completed: string[] = [];
  let exits = 0;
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
    const gate = useStartupGate({
      onReady() {},
      onExit() {
        exits++;
      },
    });
    return <StartupGate state={gate} width={80} />;
  }
  const view = await renderGate(() => <Gate />, {fixture});
  await waitForFrame(view, frame => frame.includes('Language / Ngôn ngữ'));
  await view.press('\r');
  await waitForFrame(view, frame => frame.includes('Choose a theme'));

  // Advance Step 1 -> Step 2 -> Step 3 -> Step 4
  await view.press('\r');
  await waitForFrame(view, frame => frame.includes('Connect an account'));
  await view.press('\r');
  await waitForFrame(view, frame => frame.includes('Security notes:') && frame.includes('Esc back'));
  await view.press('\r');
  await waitForFrame(view, frame => frame.includes('Accessing workspace:') && frame.includes('Esc back'));

  // Esc steps back Step 4 -> Step 3 -> Step 2 (filters first) -> Step 1
  await view.press(ESC);
  await waitForFrame(view, frame => frame.includes('Security notes:'));
  expect(exits).toBe(0);

  await view.press(ESC);
  await waitForFrame(view, frame => frame.includes('Connect an account'));
  expect(exits).toBe(0);

  // Typing a search query in Step 2: first Esc clears search, second Esc steps back to Step 1
  await view.press('Custom');
  await waitForFrame(view, frame => frame.includes('Custom▏') && !frame.includes('Skip for now'));
  await view.press(ESC);
  await waitForFrame(view, frame => frame.includes('Skip for now'));
  expect(exits).toBe(0);

  await view.press(ESC);
  await waitForFrame(view, frame => frame.includes('Choose a theme'));
  expect(exits).toBe(0);

  await view.press(ESC);
  await waitForFrame(view, frame => frame.includes('Language / Ngôn ngữ'));
  expect(exits).toBe(0);
  await view.press(ESC);
  expect(exits).toBe(1);
});

test('Tiếng Việt is applied before theme selection and restored on the next launch', async () => {
  const completed: string[] = [];
  const fixture = createClientFixture({
    appearanceStore: {
      read: defaultAppearance,
      write() {},
      onboardingState: () => ({completed, hasStoredTheme: false}),
      completeOnboardingStep: id => {
        completed.push(id);
      },
    },
  });
  function Gate() {
    const state = useStartupGate({onReady() {}, onExit() {}});
    return <StartupGate state={state} width={40} />;
  }
  const view = await renderGate(() => <Gate />, {fixture, width: 40, rows: 15});
  await waitForFrame(view, frame => frame.includes('Language / Ngôn ngữ'));
  await view.press('\x1b[B');
  await view.press('\r');
  const theme = await waitForFrame(view, frame => frame.includes('Chọn giao diện'));
  expect(theme).toContain('Bước 2/5');
  expect(theme).toContain('Tự động');
  expect(fixture.client.userPreferences().uiLanguage).toBe('vi');
  expect(completed).toEqual(['language']);
  await view.unmount();

  const resumed = await renderGate(() => <Gate />, {fixture, width: 40, rows: 15});
  await waitForFrame(resumed, frame => frame.includes('Chọn giao diện'));
  await resumed.press('\r');
  const auth = await waitForFrame(resumed, frame => frame.includes('Tạm bỏ qua'));
  expect(auth).toContain('Kết nối tài khoản');
  expect(auth).toContain('Bước 3/5');
  await resumed.press('\r');
  await waitForFrame(resumed, frame => frame.includes('Lưu ý bảo mật'));
  await resumed.press('\r');
  const trust = await waitForFrame(resumed, frame => frame.includes('Truy cập thư mục làm việc'));
  expect(trust).toContain('❯ Không, thoát');
  expect(trust).toContain('Có, tôi tin cậy thư mục này');
  expect(fixture.client.toolsEnabled()).toBe(false);

  await resumed.press('\x1b[B');
  expect(resumed.frame()).toContain('❯ Có, tôi tin cậy thư mục này');
  await resumed.press(ESC);
  await waitForFrame(resumed, frame => frame.includes('Lưu ý bảo mật'));
  await resumed.press('\r');
  await waitForFrame(resumed, frame => frame.includes('Truy cập thư mục làm việc'));
  expect(resumed.frame()).toContain('❯ Không, thoát');
  await resumed.press('\r');
  expect(fixture.client.workspaceTrusted()).toBe(false);
  expect(fixture.client.toolsEnabled()).toBe(false);
});

test('onboarding reports a session-only language choice and continues to theme selection', async () => {
  const completed: string[] = [];
  const fixture = createClientFixture({
    appearanceStore: {
      read: defaultAppearance,
      write() {},
      notices: () =>
        fixture.client.userPreferences().uiLanguage === 'vi'
          ? ['Could not save user settings; changes apply for this session only.']
          : [],
      onboardingState: () => ({completed, hasStoredTheme: false}),
      completeOnboardingStep: id => {
        completed.push(id);
      },
    },
  });
  function Gate() {
    const state = useStartupGate({onReady() {}, onExit() {}});
    return <StartupGate state={state} width={40} />;
  }
  const view = await renderGate(() => <Gate />, {fixture, width: 40, rows: 15});
  await waitForFrame(view, frame => frame.includes('Tiếng Việt'));
  await view.press('\x1b[B');
  await view.press('\r');
  const theme = await waitForFrame(view, frame => frame.includes('Chọn giao diện'));
  expect(theme.replace(/\s+/g, ' ')).toContain('Không lưu được ngôn ngữ. Lựa chọn chỉ áp dụng trong phiên này.');
  await view.press('\r');
  await waitForFrame(view, frame => frame.includes('Kết nối tài khoản'));
});

function locateText(frame: string, needle: string): {col: number; row: number} {
  const lines = frame.split('\n');
  const row = lines.findIndex(line => line.includes(needle));
  expect(row, `expected frame to contain ${JSON.stringify(needle)}`).toBeGreaterThanOrEqual(0);
  const idx = lines[row]!.indexOf(needle);
  return {col: stringCells(lines[row]!.slice(0, idx)) + 1, row};
}

test('SecurityNotes footer buttons trigger continue, back, and exit via mouse clicks', async () => {
  const events: string[] = [];
  const fixture = createClientFixture();
  const withBack = await renderGate(
    () => (
      <SecurityNotes
        width={80}
        onContinue={() => events.push('continue')}
        onBack={() => events.push('back')}
        onExit={() => events.push('exit')}
      />
    ),
    {fixture},
  );
  await withBack.flush();
  const continuePos = locateText(withBack.frame(), 'Enter to continue');
  await withBack.mockMouse.click(continuePos.col, continuePos.row);
  await withBack.flush();
  const backPos = locateText(withBack.frame(), 'Esc back');
  await withBack.mockMouse.click(backPos.col, backPos.row);
  await withBack.flush();
  expect(events).toEqual(['continue', 'back']);
  await withBack.unmount();

  const exitEvents: string[] = [];
  const withExit = await renderGate(
    () => (
      <SecurityNotes width={80} onContinue={() => exitEvents.push('continue')} onExit={() => exitEvents.push('exit')} />
    ),
    {fixture},
  );
  await withExit.flush();
  const exitPos = locateText(withExit.frame(), 'Esc exit');
  await withExit.mockMouse.click(exitPos.col, exitPos.row);
  await withExit.flush();
  expect(exitEvents).toEqual(['exit']);
});
