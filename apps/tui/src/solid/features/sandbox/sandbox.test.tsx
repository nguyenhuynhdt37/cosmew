/** @jsxImportSource @opentui/solid */
import {expect, spyOn, test} from 'bun:test';
import {renderSolid} from '../../testing/render-solid';
import {dialogFixture} from '../../../ink/features/picker/test-fixture';
import {SANDBOX_MODES, activeSandboxMode, dependencyRows} from '../../../ink/features/sandbox/logic';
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
    expect(view.frame()).toContain('network.allowedDomains');
  } finally {
    await view.unmount();
  }
});

test('dependencies are only probed while enabled, with missing-only summary', async () => {
  let probes = 0;
  const fixture = dialogFixture({
    sandboxDependencies: async () => {
      probes++;
      return {
        platform: 'darwin',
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
    expect(view.frame()).toContain('dependencies are not needed');
    expect(probes).toBe(0);
    fixture.client.updateSandbox({enabled: true});
    await Bun.sleep(0);
    await view.flush();
    expect(view.frame()).toContain('seatbelt: ok');
    expect(view.frame()).toContain('Sandbox dependencies not available: ripgrep');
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
    const {createElement} = await import('react');
    const {SandboxDialog: InkDialog} = await import('../../../ink/features/sandbox');
    const {renderInk, settle} = await import('../../../ink/testing');
    const term = await import('../../../ink/hooks/use-terminal-size');
    const size = spyOn(term, 'useTerminalSize').mockReturnValue({columns: width, rows: 40});
    const fixture = dialogFixture();
    const ink = renderInk(createElement(InkDialog, {width}), {fixture});
    const solid = await renderSolid(() => <SandboxDialog width={width} />, {client: fixture.client, width});
    try {
      await settle();
      const norm = (s: string) =>
        s
          .split('\n')
          .map(l => l.trimEnd())
          .join('\n')
          .trimEnd();
      expect(norm(solid.frame())).toBe(norm(ink.lastFrame() ?? ''));
    } finally {
      size.mockRestore();
      ink.unmount();
      await solid.unmount();
    }
  });
