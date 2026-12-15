/** @jsxImportSource @opentui/solid */
import {HOOK_EVENTS} from '@cosmew/contracts';
import {expect, spyOn, test} from 'bun:test';
import {onMount, Show} from 'solid-js';
import {dialogFixture} from '../../testing/dialog-fixture';
import {useOverlay} from '../../contexts/overlay';
import {renderSolid} from '../../testing/render-solid';
import {LiveDialog} from '../../ui/dialog/dialog-layout';
import {HooksDialog} from './dialog/main';

async function clickFrameText(view: Awaited<ReturnType<typeof renderSolid>>, needle: string) {
  const lines = view.frame().split('\n');
  const y = lines.findIndex(line => line.includes(needle));
  expect(y).toBeGreaterThanOrEqual(0);
  const x = lines[y]!.indexOf(needle) + 1;
  await view.mockMouse.click(x, y);
  await view.flush();
}

test('HooksDialog OpenCode fallback switches tabs via Tab/Shift+Tab and 1-click, supports always-on search and Esc 2-step', async () => {
  const fixture = dialogFixture({
    hooks: () => ({
      supported: true,
      enabled: true,
      hooks: [
        {scope: 'user', event: 'PreToolUse', matcher: 'Bash', command: 'echo check', timeoutMs: 10000},
        {scope: 'project', event: 'Stop', command: 'bun test', timeoutMs: 30000},
      ],
    }),
  });
  const view = await renderSolid(
    () => (
      <LiveDialog rows={30} fullScreen>
        <HooksDialog width={116} />
      </LiveDialog>
    ),
    {client: fixture.client, width: 116, rows: 30},
  );
  try {
    expect(view.frame()).toContain('[Hooks (2)]');
    expect(view.frame()).toContain('Events (20)');
    expect(view.frame()).toContain('USER');
    expect(view.frame()).toContain('PreToolUse · Bash');
    expect(view.frame()).toContain('Enabled ✓');

    // Tab / Shift+Tab switches between Hooks and Events.
    await view.press('\t');
    expect(view.frame()).toContain('[Events (20)]');
    expect(view.frame()).toContain('PostToolBatch');

    await view.press('\x1b[Z');
    expect(view.frame()).toContain('[Hooks (2)]');

    // Click OpenDialogTabs switches directly.
    await clickFrameText(view, 'Events (20)');
    expect(view.frame()).toContain('[Events (20)]');
    await clickFrameText(view, 'Hooks (2)');
    expect(view.frame()).toContain('[Hooks (2)]');

    // Always-on search filters immediately without pressing '/', Esc clears search.
    await view.mockInput.typeText('bun test');
    await view.flush();
    expect(view.frame()).toContain('> Stop');
    expect(view.frame()).not.toContain('PreToolUse · Bash');
    await view.press('\x1b');
    expect(view.frame()).toContain('PreToolUse · Bash');
  } finally {
    await view.unmount();
  }
});

test('HooksDialog smart defaults to Events when 0 active hooks, surfaces untrusted warnings, and triggers permissions/plugins callbacks', async () => {
  let openedPlugins = 0;
  let openedPermissions = 0;
  const fixture = dialogFixture({
    hooks: () => ({
      supported: true,
      enabled: true,
      untrustedPendingCount: 3,
      untrustedPluginCount: 2,
      untrustedRepoCount: 1,
      hooks: [],
    }),
  });
  const view = await renderSolid(
    () => (
      <LiveDialog rows={32} fullScreen>
        <HooksDialog width={120} onOpenPlugins={() => openedPlugins++} onOpenPermissions={() => openedPermissions++} />
      </LiveDialog>
    ),
    {client: fixture.client, width: 120, rows: 32},
  );
  try {
    const frame = view.frame();
    // 0 active hooks -> lands straight on Events (20) rather than empty screen.
    expect(frame).toContain('[Events (20)]');
    expect(frame).toContain('1 untrusted repo & 2 untrusted plugin hook(s) awaiting SHA-256 trust.');
    expect(frame).toContain('permissions ctrl+g');
    expect(frame).toContain('plugins ctrl+b');

    await clickFrameText(view, 'permissions');
    expect(openedPermissions).toBe(1);

    await clickFrameText(view, 'plugins');
    expect(openedPlugins).toBe(1);

    // Ctrl+G and Ctrl+B keyboard shortcuts also invoke callbacks.
    await view.press('\x07');
    expect(openedPermissions).toBe(2);
    await view.press('\x02');
    expect(openedPlugins).toBe(2);
  } finally {
    await view.unmount();
  }
});

test('HooksDialog header esc click closes overlay cleanly', async () => {
  const fixture = dialogFixture({
    hooks: () => ({
      supported: true,
      enabled: true,
      hooks: [{scope: 'user', event: 'Stop', command: 'echo done', timeoutMs: 5000}],
    }),
  });

  function OverlayHost() {
    const overlay = useOverlay();
    onMount(() => {
      overlay.open('hooks', () => <HooksDialog width={116} />);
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

  const view = await renderSolid(() => <OverlayHost />, {
    client: fixture.client,
    width: 116,
    rows: 30,
  });
  try {
    expect(view.frame()).toContain('Stop');
    await clickFrameText(view, 'esc');
    expect(view.frame()).toBe('');
  } finally {
    await view.unmount();
  }
});

test('HooksDialog registers zero idle timers and stays compact within 40x15 viewport', async () => {
  const intervalSpy = spyOn(globalThis, 'setInterval');
  const fixture = dialogFixture({
    hooks: () => ({
      supported: true,
      enabled: true,
      hooks: [{scope: 'user', event: 'PreToolUse', matcher: 'Bash', command: 'echo check', timeoutMs: 10000}],
    }),
  });
  const view = await renderSolid(
    () => (
      <LiveDialog rows={15}>
        <HooksDialog width={40} />
      </LiveDialog>
    ),
    {client: fixture.client, width: 40, rows: 15},
  );
  try {
    const frame = view.frame();
    expect(frame).toContain('[Hooks (1)]');
    expect(frame).toContain('Events (20)');
    expect(frame.split('\n').length).toBeLessThanOrEqual(15);
    for (const line of frame.split('\n')) {
      expect(Bun.stringWidth(line)).toBeLessThanOrEqual(40);
    }

    await view.press('\t');
    expect(view.frame()).toContain('[Events (20)]');
    expect(view.frame().split('\n').length).toBeLessThanOrEqual(15);

    await view.press('\r');
    expect(view.frame()).toContain('Event · PreToolUse');
    expect(view.frame()).toContain('Installed: 1 · Active: 1');
    await view.press('\x1b');

    expect(intervalSpy).not.toHaveBeenCalled();
  } finally {
    intervalSpy.mockRestore();
    await view.unmount();
  }
});

test('HooksDialog fills 120x40 full-screen viewport, opens Hook Details & Event Guide in OpenDialogErrorDetails, and handles plan mode', async () => {
  let closed = 0;
  const fixture = dialogFixture({
    hooks: () => ({
      supported: true,
      enabled: false,
      disabledReason: 'Hooks are disabled in plan mode (read-only).',
      hooks: [
        {
          scope: 'user',
          event: 'PreToolUse',
          matcher: 'Bash',
          handlerType: 'http',
          command: 'https://hooks.example.com/v1/pre-tool-audit-check',
          async: true,
          statusMessage: 'Audit webhook',
          timeoutMs: 15000,
        },
        {
          scope: 'project',
          event: 'Stop',
          handlerType: 'prompt',
          command: 'Verify all checks before ending turn',
          timeoutMs: 30000,
        },
      ],
    }),
  });
  const view = await renderSolid(
    () => (
      <LiveDialog rows={40} fullScreen>
        <HooksDialog width={120} onClose={() => closed++} />
      </LiveDialog>
    ),
    {client: fixture.client, width: 120, rows: 40},
  );
  try {
    const frame = view.frame();
    const lines = frame.split('\n');
    expect(lines).toHaveLength(40);
    expect(frame).toContain('Hooks are disabled in plan mode');
    expect(frame).toContain('Paused ⚠');
    expect(frame).toContain('URL: https://hooks.example.com/v1/pre-tool-audit-check');

    // Enter on hook opens OpenDialogErrorDetails with full details.
    await view.press('\r');
    expect(view.frame().split('\n')).toHaveLength(40);
    expect(view.frame()).toContain('Paused in plan mode');
    expect(view.frame()).toContain('http (async)');
    expect(view.frame()).toContain('Audit webhook');
    await view.press('\x1b');

    // Switch to Events -> shows all 20 events -> Enter opens Event Guide with config example.
    await view.press('\t');
    const eventsFrame = view.frame();
    expect(eventsFrame).toContain(HOOK_EVENTS[0]!);
    expect(eventsFrame).toContain(HOOK_EVENTS[HOOK_EVENTS.length - 1]!);

    await view.press('\r');
    expect(view.frame()).toContain('Event · PreToolUse');
    expect(view.frame()).toContain('Example configuration (~/.cosmew/settings.json)');
    expect(view.frame()).toContain('"matcher": "Bash"');

    // Esc back from Event Guide -> click 'esc' closes dialog via onClose.
    await view.press('\x1b');
    await clickFrameText(view, 'esc');
    expect(closed).toBe(1);
  } finally {
    await view.unmount();
  }
});
