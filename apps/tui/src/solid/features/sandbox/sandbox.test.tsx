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
