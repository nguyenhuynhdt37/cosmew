/** @jsxImportSource @opentui/solid */
import {expect, spyOn, test} from 'bun:test';
import {renderSolid} from '../../testing/render-solid';
import {LiveDialog} from '../../ui';
import {dialogFixture} from '../../../core/features/picker/test-fixture';
import {
  SANDBOX_MODES,
  activeSandboxMode,
  dependencyInstallHints,
  dependencyRows,
} from '../../../core/features/sandbox/logic';
import {SandboxDialog} from '.';

test('mode choices persist exact pairs and display active state', async () => {
  const fixture = dialogFixture();
  const view = await renderSolid(() => <SandboxDialog />, {client: fixture.client});
  try {
    expect(view.frame()).toContain('No sandbox');
    for (const [at, item] of SANDBOX_MODES.entries()) {
      fixture.client.updateSandbox(item.patch);
      expect(activeSandboxMode(fixture.client.permissionSettings().sandbox)).toBe(at);
    }
    await view.press('\x1b[A');
    await view.press('\r');
    expect(fixture.client.permissionSettings().sandbox.enabled).toBe(true);
    expect(view.frame()).toContain('active');
  } finally {
    await view.unmount();
  }
});

test('save errors render a safe error and leave active mode unchanged', async () => {
  const fixture = dialogFixture();
  const update = spyOn(fixture.client, 'updateSandbox').mockImplementation(() => {
    throw new Error('private error');
  });
  const view = await renderSolid(() => <SandboxDialog />, {client: fixture.client});
  try {
    await view.press('\r');
    expect(view.frame()).toContain('Could not save user sandbox settings.');
    expect(view.frame()).not.toContain('private error');
    expect(fixture.client.permissionSettings().sandbox.enabled).toBe(false);
  } finally {
    update.mockRestore();
    await view.unmount();
  }
});

test('Overrides changes fallback and Config displays saved exclusions/domains', async () => {
  const fixture = dialogFixture();
  fixture.client.updateSandbox({excludeCommand: 'npm test'});
  const view = await renderSolid(() => <SandboxDialog />, {client: fixture.client});
  try {
    await view.press('\t');
    await view.press('\t');
    expect(view.frame()).toContain('Allow unsandboxed fallback');
    await view.press('\x1b[B');
    await view.press('\r');
    expect(fixture.client.permissionSettings().sandbox.allowUnsandboxedCommands).toBe(false);
    await view.press('\t');
    expect(view.frame()).toContain('npm test');
    expect(view.frame()).toContain('Allowed network domains');
  } finally {
    await view.unmount();
  }
});

test('dependencies are probed even while sandbox is off and display OS install commands', async () => {
  let probes = 0;
  let currentPlatform: string = 'darwin';
  const fixture = dialogFixture({
    sandboxDependencies: async () => {
      probes++;
      return {
        platform: currentPlatform,
        items: [
          {name: 'seatbelt', ok: true},
          {name: 'ripgrep', ok: false},
        ],
      };
    },
  });
  const view = await renderSolid(() => <SandboxDialog />, {client: fixture.client});
  try {
    await view.press('\t');
    await view.flush();
    expect(probes).toBe(1);
    expect(view.frame()).toContain('Sandbox is OFF');
    expect(view.frame()).toContain('seatbelt: ok (sandbox-exec)');
    expect(view.frame()).toContain('ripgrep: missing (rg)');
    expect(view.frame()).toContain('Sandbox dependencies not available: ripgrep');
    expect(view.frame()).toContain('brew install ripgrep');
    fixture.client.updateSandbox({enabled: true});
    await Bun.sleep(0);
    await view.flush();
    expect(view.frame()).not.toContain('Sandbox is OFF');
    expect(
      dependencyRows({
        platform: 'linux',
        items: [
          {name: 'ripgrep', ok: true},
          {name: 'bwrap', ok: false},
          {name: 'socat', ok: false},
        ],
      }).at(-1),
    ).toBe('Sandbox dependencies not available: bwrap, socat');
  } finally {
    await view.unmount();
  }
});

test('late dependency completion cannot change a closed dialog', async () => {
  let finish!: (r: {platform: string; items: []}) => void;
  const fixture = dialogFixture({
    sandboxDependencies: () =>
      new Promise(resolve => {
        finish = resolve;
      }),
  });
  fixture.client.updateSandbox({enabled: true});
  const view = await renderSolid(() => <SandboxDialog />, {client: fixture.client});
  await view.press('\t');
  expect(view.frame()).toContain('Checking sandbox dependencies');
  await view.unmount();
  finish({platform: 'darwin', items: []});
  await Bun.sleep(0);
});

test('applying sandbox policy revokes grants and denies pending waiter', async () => {
  let grants = ['file'];
  const fixture = dialogFixture({
    toolGrants: {
      list: () => grants,
      clear: () => {
        grants = [];
      },
    },
  });
  const decision = fixture.client.requestPermission({
    capability: 'fs.read',
    action: 'Read secret',
    target: '.env',
    reason: 'secret',
    kind: 'secret',
    decisions: ['once', 'session'],
  });
  const view = await renderSolid(() => <SandboxDialog />, {client: fixture.client});
  try {
    await view.press('\r');
    expect(await decision).toBe('deny');
    expect(fixture.client.listToolGrants()).toEqual([]);
    expect(fixture.client.listPendingPermissions()).toEqual([]);
  } finally {
    await view.unmount();
  }
});

for (const width of [40, 80, 120])
  test(`sandbox frame matches Ink at ${width}`, async () => {
    const {settle} = await import('../../testing/wait');

    const fixture = dialogFixture();

    const solid = await renderSolid(() => <SandboxDialog width={width} />, {client: fixture.client, width});
    try {
      await settle();
      const norm = (s: string) =>
        s
          .split('\n')
          .map(l => l.trimEnd())
          .join('\n')
          .trimEnd();
      expect(norm(solid.frame())).toMatchSnapshot();
    } finally {
      await solid.unmount();
    }
  });

test('dependencyInstallHints provides OS-specific apt/brew hints and Config tab scrolls via DialogBody arrowKeys on short terminals', async () => {
  expect(
    dependencyInstallHints({
      platform: 'linux',
      items: [
        {name: 'ripgrep', ok: false},
        {name: 'bwrap', ok: false},
        {name: 'socat', ok: false},
      ],
    }),
  ).toEqual(['Install missing tools: sudo apt install ripgrep bubblewrap socat']);
  expect(
    dependencyInstallHints({
      platform: 'darwin',
      items: [
        {name: 'seatbelt', ok: true},
        {name: 'ripgrep', ok: false},
      ],
    }),
  ).toEqual(['Install missing tools: brew install ripgrep']);

  const fixture = dialogFixture();
  for (let i = 1; i <= 12; i++) {
    fixture.client.updateSandbox({excludeCommand: `cmd-${String(i).padStart(2, '0')}`});
  }
  const view = await renderSolid(
    () => (
      <LiveDialog rows={12}>
        <SandboxDialog width={80} />
      </LiveDialog>
    ),
    {client: fixture.client, width: 80, rows: 12},
  );
  try {
    await view.press('\t\t\t'); // Switch to Config tab
    expect(view.frame()).toContain('cmd-01');
    expect(view.frame()).toContain('↑/↓ · PgUp/PgDn');
    expect(view.frame()).not.toContain('cmd-12');
    for (let i = 0; i < 12; i++) await view.press('\x1b[B'); // Down arrow scrolls Config
    expect(view.frame()).toContain('cmd-12');
  } finally {
    await view.unmount();
  }
});

function locateInFrame(frame: string, needle: string): {row: number; column: number} {
  const lines = frame.split('\n');
  for (let row = 0; row < lines.length; row++) {
    const index = lines[row]!.indexOf(needle);
    if (index >= 0) {
      return {row, column: Bun.stringWidth(lines[row]!.slice(0, index))};
    }
  }
  throw new Error(`Expected ${JSON.stringify(needle)} in frame:\n${frame}`);
}

test('wide SandboxDialog renders 2-column Dependencies and Config dashboards with clickable [Open Mode tab] and footer actions', async () => {
  const {useOverlay} = await import('../../contexts/overlay');
  const {onMount, Show} = await import('solid-js');
  const fixture = dialogFixture({
    sandboxDependencies: async () => ({
      platform: 'darwin',
      items: [
        {name: 'seatbelt', ok: true},
        {name: 'ripgrep', ok: true},
      ],
    }),
  });
  fixture.client.updateSandbox({excludeCommand: 'docker ps'});
  const originalPermissions = fixture.client.permissionSettings.bind(fixture.client);
  fixture.client.permissionSettings = () => {
    const snap = originalPermissions();
    return {
      ...snap,
      sandbox: {...snap.sandbox, allowedDomains: ['api.example.com']},
    };
  };

  function RoutedSandboxHarness() {
    const overlay = useOverlay();
    onMount(() => {
      overlay.open('sandbox', () => <SandboxDialog width={110} />);
    });
    return (
      <Show when={overlay.active}>
        {entry => {
          const content = entry().content;
          return typeof content === 'function' ? content() : content;
        }}
      </Show>
    );
  }

  const view = await renderSolid(() => <RoutedSandboxHarness />, {client: fixture.client, width: 110, rows: 24});
  try {
    // Click `Tab to switch` in the footer to move from Mode -> Dependencies.
    const tabFooterPos = locateInFrame(view.frame(), 'Tab to switch');
    await view.mockMouse.click(tabFooterPos.column + 2, tabFooterPos.row, 0);
    await Bun.sleep(0);
    await view.flush();

    // Dependencies tab renders host checks on the left and Sandbox protection guide + [Open Mode tab] on the right.
    expect(view.frame()).toContain('seatbelt: ok (sandbox-exec)');
    const depsLeft = locateInFrame(view.frame(), 'Sandbox is OFF');
    const guideRight = locateInFrame(view.frame(), 'Sandbox protection guide');
    expect(depsLeft.row).toBe(guideRight.row);
    expect(guideRight.column).toBeGreaterThan(depsLeft.column + 30);
    expect(view.frame().split('\n')[depsLeft.row]).toContain('│');
    expect(view.frame()).toContain('.git, .cosmew');
    expect(view.frame()).toContain('[Open Mode tab]');

    // Non-primary click on [Open Mode tab] is ignored; primary click jumps back to Mode tab.
    const pillPos = locateInFrame(view.frame(), '[Open Mode tab]');
    await view.mockMouse.click(pillPos.column + 2, pillPos.row, 2);
    await view.flush();
    expect(view.frame()).toContain('Sandbox protection guide');

    await view.mockMouse.click(pillPos.column + 2, pillPos.row, 0);
    await view.flush();
    expect(view.frame()).toContain('[Mode !]');
    expect(view.frame()).toContain('No sandbox (active)');

    // Move to Config tab (tab 3) -> 2-column Excluded commands + Current sandbox status | Allowed network domains + Network policy.
    await view.press('\t\t\t');
    const excludedPos = locateInFrame(view.frame(), 'Excluded commands');
    const domainsPos = locateInFrame(view.frame(), 'Allowed network domains');
    expect(excludedPos.row).toBe(domainsPos.row);
    expect(domainsPos.column).toBeGreaterThan(excludedPos.column + 30);
    expect(view.frame().split('\n')[excludedPos.row]).toContain('│');
    expect(view.frame()).toContain('docker ps');
    expect(view.frame()).toContain('Sandbox: Disabled');
    expect(view.frame()).toContain('Auto-allow: Disabled');
    expect(view.frame()).toContain('Allow unsandboxed fallback: Enabled');
    expect(view.frame()).toContain('api.example.com');
    expect(view.frame()).toContain('localhost direct; private IPs blocked');

    // Click `Esc to close` in the footer to close the dialog.
    const closePos = locateInFrame(view.frame(), 'Esc to close');
    await view.mockMouse.click(closePos.column + 2, closePos.row, 0);
    await view.flush();
    expect(view.frame()).not.toContain('Excluded commands');
  } finally {
    fixture.client.permissionSettings = originalPermissions;
    await view.unmount();
  }
});

test('Sandbox Studio supports StudioTabs click and attention badges, semantic StudioOverview, and safe StudioProblemCard quick fixes', async () => {
  const {RGBA} = await import('@opentui/core');
  const {ThemeEngine} = await import('../../../theme/theme');
  const theme = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: true});
  const fixture = dialogFixture({
    sandboxDependencies: async () => ({
      platform: 'darwin',
      items: [
        {name: 'seatbelt', ok: true},
        {name: 'ripgrep', ok: false},
      ],
    }),
  });
  const view = await renderSolid(() => <SandboxDialog width={120} />, {
    client: fixture.client,
    themeEngine: theme,
    width: 120,
    rows: 24,
  });
  try {
    const initial = view.frame();
    expect(initial).toContain('Mode !');
    expect(initial).toContain('Config (0)');
    expect(initial).toContain('Sandbox: Disabled · Auto-allow: off · Excluded: 0 · Domains: 0');
    expect(initial).toContain('⚠ Sandbox is disabled');
    expect(initial).toContain('Quick fix: select sandboxed mode');
    expect(initial).toContain('❯ No sandbox (active)');

    // Clicking StudioProblemCard quick fix moves highlight to option 0 without mutating sandbox settings.
    const modeFixPos = locateInFrame(initial, 'Quick fix: select sandboxed mode');
    await view.mockMouse.click(modeFixPos.column + 2, modeFixPos.row, 0);
    await view.flush();
    expect(view.frame()).toContain('❯ Sandbox commands, with auto-allow');
    expect(fixture.client.permissionSettings().sandbox.enabled).toBe(false);

    // Clicking Dependencies tab in StudioTabs probes dependencies, flags attention, and shows StudioProblemCard.
    const depsTabPos = locateInFrame(view.frame(), 'Dependencies');
    await view.mockMouse.click(depsTabPos.column + 2, depsTabPos.row, 0);
    await Bun.sleep(0);
    await view.flush();
    expect(view.frame()).toContain('Dependencies !');
    expect(view.frame()).toContain('⚠ Missing sandbox dependencies: ripgrep');
    expect(view.frame()).toContain('Quick fix: open Mode tab');

    // Click quick fix on Dependencies StudioProblemCard -> returns to Mode tab without mutating sandbox.
    const depFixPos = locateInFrame(view.frame(), 'Quick fix: open Mode tab');
    await view.mockMouse.click(depFixPos.column + 2, depFixPos.row, 0);
    await view.flush();
    expect(view.frame()).toContain('No sandbox (active)');
    expect(fixture.client.permissionSettings().sandbox.enabled).toBe(false);

    // Enabling sandbox updates StudioOverview semantic colors and clears the disabled warning & Mode attention.
    fixture.client.updateSandbox({enabled: true, autoAllowBashIfSandboxed: true});
    await Bun.sleep(0);
    await view.flush();
    const enabledFrame = view.frame();
    expect(enabledFrame).toContain('Sandbox: Enabled · Auto-allow: on · Excluded: 0 · Domains: 0');
    expect(enabledFrame).not.toContain('Mode !');
    expect(enabledFrame).not.toContain('⚠ Sandbox is disabled');
    const spans = view.captureSpans().lines.flatMap(line => line.spans);
    const autoAllowSpan = spans.find(span => span.text.includes('Auto-allow: on'));
    expect(autoAllowSpan?.fg.equals(RGBA.fromHex(theme.getActiveTokens().success))).toBe(true);
  } finally {
    await view.unmount();
  }
});

test('Sandbox Studio renders compact StudioTabs, StudioOverview, and error Dependencies StudioProblemCard at 40x15', async () => {
  const fixture = dialogFixture({
    sandboxDependencies: async () => {
      throw new Error('probe failed');
    },
  });
  const view = await renderSolid(
    () => (
      <LiveDialog rows={15}>
        <SandboxDialog width={40} />
      </LiveDialog>
    ),
    {client: fixture.client, width: 40, rows: 15},
  );
  try {
    const frame = view.frame();
    expect(frame).toContain('[Mode] Deps Overrides Config(0)');
    expect(frame).not.toContain('Tab/Shift+Tab switch · Click any tab');
    expect(frame).toContain('Sandbox: Disabled');
    expect(frame).toContain('Tab switch · Enter apply · Esc close');

    // Switch to Dependencies tab -> error triggers StudioProblemCard with clickable open Mode tab quick fix.
    const depsPos = locateInFrame(frame, 'Deps');
    await view.mockMouse.click(depsPos.column + 1, depsPos.row, 0);
    await Bun.sleep(0);
    await view.flush();
    expect(view.frame()).toContain('Sandbox dependency report unavailable.');
    expect(view.frame()).toContain('⚠ Sandbox dependency check failed');
    expect(view.frame()).toContain('Quick fix: open Mode tab');

    const fixPos = locateInFrame(view.frame(), 'Quick fix: open Mode tab');
    await view.mockMouse.click(fixPos.column + 2, fixPos.row, 0);
    await view.flush();
    expect(view.frame()).toContain('No sandbox (active)');
  } finally {
    await view.unmount();
  }
});

test('Sandbox Studio fills full-screen 120x40 viewport with ✕ Esc, footerDivider, full-height Protection matrix Inspector, and Dependencies/Config StudioMetaGrid', async () => {
  const {onMount, Show} = await import('solid-js');
  const {useOverlay} = await import('../../contexts/overlay');
  const fixture = dialogFixture({
    sandboxDependencies: async () => ({
      platform: 'darwin',
      items: [
        {name: 'seatbelt', ok: true},
        {name: 'ripgrep', ok: true},
      ],
    }),
  });
  fixture.client.updateSandbox({excludeCommand: 'docker ps'});
  const updateSpy = spyOn(fixture.client, 'updateSandbox');

  function RoutedFullScreenSandbox() {
    const overlay = useOverlay();
    onMount(() => {
      overlay.open('sandbox', () => (
        <LiveDialog rows={40} fullScreen>
          <SandboxDialog width={120} />
        </LiveDialog>
      ));
    });
    return (
      <Show when={overlay.active}>
        {entry => {
          const content = entry().content;
          return typeof content === 'function' ? content() : content;
        }}
      </Show>
    );
  }

  const view = await renderSolid(() => <RoutedFullScreenSandbox />, {client: fixture.client, width: 120, rows: 40});
  try {
    const frame = view.frame();
    const lines = frame.split('\n');
    expect(lines).toHaveLength(40);
    expect(lines[1]).toContain('Sandbox');
    expect(lines[1]).toContain('✕ Esc');
    expect(lines[38]).toContain('─'.repeat(118));
    expect(lines[39]).toContain('Esc to close');
    // Mode Inspector border stretches down to the rows immediately above footerDivider.
    expect(lines[36]).toContain('│');
    expect(lines[37]).toMatch(/[│└]/);

    // Rich Inspector Protection matrix reflects highlighted No sandbox mode.
    expect(frame).toContain('Protection matrix');
    expect(frame).toMatch(/Filesystem write\s+Unrestricted \(standard OS permissions\)/);
    expect(frame).toMatch(/Protected paths\s+\.git, \.cosmew, secrets \(tool guards only\)/);
    expect(frame).toMatch(/Network access\s+Direct host network access/);
    expect(frame).toMatch(/Prompt behavior\s+Ask before every shell command/);
    expect(frame).toContain('How it works');
    expect(frame).toContain('⚠ Sandbox is disabled');

    // Quick fix ONLY highlights option 0 and updates Protection matrix without mutating sandbox.
    const fixPos = locateInFrame(frame, 'Quick fix: select sandboxed mode');
    await view.mockMouse.click(fixPos.column + 2, fixPos.row, 0);
    await view.flush();
    expect(updateSpy).not.toHaveBeenCalled();
    const mode0Frame = view.frame();
    expect(mode0Frame).toContain('❯ Sandbox commands, with auto-allow');
    expect(mode0Frame).toMatch(/Filesystem write\s+Workspace \+ additional dirs only/);
    expect(mode0Frame).toMatch(/Network access\s+Loopback proxy \(allowedDomains only\)/);
    expect(mode0Frame).toMatch(/Prompt behavior\s+Auto-allow sandboxed Bash/);

    // Dependencies tab renders Sandbox summary StudioMetaGrid.
    await view.press('\t');
    await Bun.sleep(0);
    await view.flush();
    const depsFrame = view.frame();
    expect(depsFrame).toContain('Sandbox summary');
    expect(depsFrame).toMatch(/Sandbox\s+Disabled/);
    expect(depsFrame).toMatch(/Auto-allow\s+Disabled/);
    expect(depsFrame).toMatch(/Fallback\s+Allowed/);
    expect(depsFrame).toMatch(/Excluded\s+1/);
    expect(depsFrame).toMatch(/Allowed domains\s+0/);

    // Overrides tab fills height and updates Protection matrix when moving cursor.
    await view.press('\t');
    const overridesLines = view.frame().split('\n');
    expect(overridesLines).toHaveLength(40);
    expect(overridesLines[37]).toMatch(/[│└]/);
    expect(view.frame()).toMatch(/Prompt behavior\s+Always prompt NO SANDBOX/);
    await view.press('\x1b[B');
    expect(view.frame()).toMatch(/Prompt behavior\s+Reject dangerouslyDisableSandbox requests/);

    // Config tab renders Policy summary StudioMetaGrid alongside existing sections.
    await view.press('\t');
    const configFrame = view.frame();
    expect(configFrame).toContain('Policy summary');
    expect(configFrame).toMatch(/Fallback\s+Allowed/);
    expect(configFrame).toMatch(/Excluded\s+1/);
    expect(configFrame).toMatch(/Allowed domains\s+0/);

    // Click top-right ✕ Esc -> closes overlay without mutating sandbox.
    const closePos = locateInFrame(configFrame, '✕ Esc');
    await view.mockMouse.click(closePos.column + 1, closePos.row, 0);
    await view.flush();
    expect(view.frame()).not.toContain('Policy summary');
    expect(updateSpy).not.toHaveBeenCalled();
  } finally {
    updateSpy.mockRestore();
    await view.unmount();
  }
});

test('Sandbox Studio stays safe and hides ✕ Esc and footerDivider in fullScreen 40x15', async () => {
  const fixture = dialogFixture();
  const view = await renderSolid(
    () => (
      <LiveDialog rows={15} fullScreen>
        <SandboxDialog width={40} />
      </LiveDialog>
    ),
    {client: fixture.client, width: 40, rows: 15},
  );
  try {
    const frame = view.frame();
    const lines = frame.split('\n');
    expect(lines.length).toBeLessThanOrEqual(15);
    expect(frame).not.toContain('✕ Esc');
    expect(lines.some(line => line.trim() === '─'.repeat(38))).toBe(false);
    expect(frame).toContain('[Mode] Deps Overrides Config(0)');
    expect(frame).toContain('Esc close');
  } finally {
    await view.unmount();
  }
});
