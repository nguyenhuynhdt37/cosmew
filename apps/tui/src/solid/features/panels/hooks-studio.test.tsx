/** @jsxImportSource @opentui/solid */
import {HOOK_EVENTS} from '@cosmew/contracts';
import {expect, spyOn, test} from 'bun:test';
import {onMount, Show} from 'solid-js';
import {dialogFixture} from '../../../core/features/picker/test-fixture';
import {useOverlay} from '../../contexts/overlay';
import {renderSolid} from '../../testing/render-solid';
import {LiveDialog} from '../../ui';
import {HooksDialog} from './hooks-dialog';

async function clickFrameText(view: Awaited<ReturnType<typeof renderSolid>>, needle: string) {
  const lines = view.frame().split('\n');
  const y = lines.findIndex(line => line.includes(needle));
  expect(y).toBeGreaterThanOrEqual(0);
  const x = lines[y]!.indexOf(needle) + 1;
  await view.mockMouse.click(x, y);
  await view.flush();
}

test('Hooks Studio switches tabs via StudioTabs click, 1/2 keys, v alias, and Tab/Shift+Tab without stealing filter digits', async () => {
  const fixture = dialogFixture({
    hooks: () => ({
      supported: true,
      enabled: true,
      hooks: [{scope: 'user', event: 'PreToolUse', matcher: 'Bash', command: 'echo check', timeoutMs: 10000}],
    }),
  });
  const view = await renderSolid(() => <HooksDialog width={116} />, {
    client: fixture.client,
    width: 116,
    rows: 30,
  });
  try {
    // Auto view picks Active Hooks when configured hooks > 0
    expect(view.frame()).toContain('[Active Hooks (1)]');
    expect(view.frame()).toContain('Lifecycle Events (20)');
    expect(view.frame()).toContain('1 active hook on 1/20 events · active');
    expect(view.frame()).toContain('[user] PreToolUse (Bash)');

    // Key '2' switches to Lifecycle Events
    await view.press('2');
    expect(view.frame()).toContain('[Lifecycle Events (20)]');
    expect(view.frame()).toContain('PostToolBatch');

    // Key '1' switches back to Active Hooks
    await view.press('1');
    expect(view.frame()).toContain('[Active Hooks (1)]');
    expect(view.frame()).toContain('[user] PreToolUse (Bash)');

    // Click StudioTabs switches directly
    await clickFrameText(view, 'Lifecycle Events (20)');
    expect(view.frame()).toContain('[Lifecycle Events (20)]');
    await clickFrameText(view, 'Active Hooks (1)');
    expect(view.frame()).toContain('[Active Hooks (1)]');

    // Standalone Tab / Shift+Tab rotate tabs
    await view.press('\t');
    expect(view.frame()).toContain('[Lifecycle Events (20)]');
    await view.press('\x1b[Z');
    expect(view.frame()).toContain('[Active Hooks (1)]');

    // 'v' remains a compatible alias
    await view.press('v');
    expect(view.frame()).toContain('[Lifecycle Events (20)]');
    await view.press('v');
    expect(view.frame()).toContain('[Active Hooks (1)]');

    // Typing digits while filtering does not steal '1'/'2' for tab switching
    await view.press('/2');
    expect(view.frame()).toContain('[Active Hooks (1)]');
    expect(view.frame()).toContain('No matching hooks.');
    await view.press('\x1b');
    expect(view.frame()).toContain('[user] PreToolUse (Bash)');
  } finally {
    await view.unmount();
  }
});

test('Hooks Studio renders StudioProblemCard quick fixes in 2-column Inspector and handles 1-click b/p callbacks', async () => {
  let openedPlugins = 0;
  let openedPermissions = 0;
  const fixture = dialogFixture({
    hooks: () => ({
      supported: true,
      enabled: true,
      untrustedPendingCount: 3,
      untrustedPluginCount: 2,
      untrustedRepoCount: 1,
      hooks: [{scope: 'user', event: 'PreToolUse', matcher: 'Bash', command: 'echo check', timeoutMs: 10000}],
    }),
  });
  const view = await renderSolid(
    () => (
      <HooksDialog width={120} onOpenPlugins={() => openedPlugins++} onOpenPermissions={() => openedPermissions++} />
    ),
    {client: fixture.client, width: 120, rows: 32},
  );
  try {
    const frame = view.frame();
    expect(frame).toContain('[Active Hooks (1) !]');
    expect(frame).toContain('1 active hook on 1/20 events · active · 3 untrusted');
    expect(frame).toContain('⚠ 2 untrusted plugin hooks');
    expect(frame).toContain('Quick fix: press b (Review in Plugins)');
    expect(frame).toContain('⚠ 1 untrusted repository hook');
    expect(frame).toContain('Quick fix: press p (Open Permissions)');

    await clickFrameText(view, 'Quick fix: press b (Review in Plugins)');
    expect(openedPlugins).toBe(1);

    await clickFrameText(view, 'Quick fix: press p (Open Permissions)');
    expect(openedPermissions).toBe(1);

    // Quick-fix cards remain accessible in Lifecycle Events inspector as well
    await view.press('2');
    expect(view.frame()).toContain('Quick fix: press b (Review in Plugins)');
    await clickFrameText(view, 'Quick fix: press b (Review in Plugins)');
    expect(openedPlugins).toBe(2);
  } finally {
    await view.unmount();
  }
});

test('Hooks Studio full-width ClickableFooterBar triggers filter, plugins, permissions, and close on mouse click', async () => {
  let openedPlugins = 0;
  let openedPermissions = 0;
  const fixture = dialogFixture({
    hooks: () => ({
      supported: true,
      enabled: true,
      untrustedPendingCount: 2,
      untrustedPluginCount: 1,
      untrustedRepoCount: 1,
      hooks: [{scope: 'user', event: 'Stop', command: 'echo done', timeoutMs: 5000}],
    }),
  });

  function OverlayHost() {
    const overlay = useOverlay();
    onMount(() => {
      overlay.open('hooks', () => (
        <HooksDialog width={116} onOpenPlugins={() => openedPlugins++} onOpenPermissions={() => openedPermissions++} />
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

  const view = await renderSolid(() => <OverlayHost />, {
    client: fixture.client,
    width: 116,
    rows: 30,
  });
  try {
    expect(view.frame()).toContain('/ filter · b plugins · p permissions · Esc close');

    await clickFrameText(view, '/ filter');
    expect(view.frame()).toContain('Filter hooks…');
    expect(view.frame()).toContain('Esc clear');

    await clickFrameText(view, 'Esc clear');
    expect(view.frame()).not.toContain('Filter hooks…');

    await clickFrameText(view, 'b plugins');
    expect(openedPlugins).toBe(1);

    await clickFrameText(view, 'p permissions');
    expect(openedPermissions).toBe(1);

    await clickFrameText(view, 'Esc close');
    expect(view.frame()).toBe('');
  } finally {
    await view.unmount();
  }
});

test('Hooks Studio registers zero idle timers and compacts cleanly at 40x15', async () => {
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
    expect(frame).toContain('[Hooks(1)] Events(20)');
    expect(frame).toContain('v events · Esc close');
    expect(frame.split('\n').length).toBeLessThanOrEqual(15);

    await view.press('2');
    expect(view.frame()).toContain('Hooks(1) [Events(20)]');
    expect(view.frame().split('\n').length).toBeLessThanOrEqual(15);

    await view.press('\r');
    expect(view.frame()).toContain('Installed: 1 · Active: 1');
    await view.press('\x1b');

    expect(intervalSpy).not.toHaveBeenCalled();
  } finally {
    intervalSpy.mockRestore();
    await view.unmount();
  }
});

test('Hooks Studio fills full-screen 120x40 viewport with ✕ Esc, footerDivider, Rich Inspector StudioMetaGrid, and full event list', async () => {
  let closed = 0;
  const fixture = dialogFixture({
    hooks: () => ({
      supported: true,
      enabled: true,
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
    expect(lines[1]).toContain('Hooks');
    expect(lines[1]).toContain('✕ Esc');
    expect(lines[38]).toContain('─'.repeat(116));
    expect(lines[39]).toContain('Esc close');
    // Inspector border stretches down to the rows immediately above footerDivider.
    expect(lines[36]).toContain('│');
    expect(lines[37]).toMatch(/[│└]/);

    // Rich Inspector on Active Hooks renders StudioSection + StudioMetaGrid + wrapped Handler.
    expect(frame).toContain('Hook details');
    expect(frame).toMatch(/Event\s+PreToolUse/);
    expect(frame).toMatch(/Type\s+http \(async\)/);
    expect(frame).toMatch(/Source\s+user \(~\/\.cosmew\/settings\.json\)/);
    expect(frame).toMatch(/Matcher\s+Bash/);
    expect(frame).toMatch(/Status\s+Active/);
    expect(frame).toContain('Handler');
    expect(frame).toContain('URL:');
    expect(frame).toContain('hooks.example.com');
    expect(frame).toContain('Timeout: 15s · Audit webhook');

    // Switch to Lifecycle Events -> utilizes 40-row height to show all 20 events + Rich Event Inspector.
    await view.press('2');
    const eventsFrame = view.frame();
    expect(eventsFrame).toContain(HOOK_EVENTS[0]!);
    expect(eventsFrame).toContain(HOOK_EVENTS[HOOK_EVENTS.length - 1]!);
    expect(eventsFrame).toContain('Installed: 1 · Active: 1');
    expect(eventsFrame).toMatch(/Event\s+PreToolUse/);
    expect(eventsFrame).toMatch(/Installed\s+1/);
    expect(eventsFrame).toMatch(/Active\s+1/);
    expect(eventsFrame).toMatch(/Status\s+Active/);
    expect(eventsFrame).toContain('Example configuration');
    expect(eventsFrame).toContain('"matcher": "Bash"');

    // Open Event Detail sub-view -> remains full-height with pinned footer and Rich Event Guide.
    await view.press('\r');
    const detailLines = view.frame().split('\n');
    expect(detailLines).toHaveLength(40);
    expect(detailLines[38]).toContain('─'.repeat(116));
    expect(detailLines[39]).toContain('Esc back');
    expect(view.frame()).toContain('Installed: 1 · Active: 1');
    expect(view.frame()).toContain('Example configuration');

    // Clicking top-right ✕ Esc triggers props.onClose.
    await clickFrameText(view, '✕ Esc');
    expect(closed).toBe(1);
  } finally {
    await view.unmount();
  }
});

test('Hooks Studio shows Paused in plan mode status and stays safe at 40x15 full-screen', async () => {
  const fixture = dialogFixture({
    hooks: () => ({
      supported: true,
      enabled: false,
      disabledReason: 'Hooks are disabled in plan mode (read-only).',
      hooks: [{scope: 'user', event: 'PreToolUse', matcher: 'Bash', command: 'echo check', timeoutMs: 10000}],
    }),
  });
  const wide = await renderSolid(
    () => (
      <LiveDialog rows={40} fullScreen>
        <HooksDialog width={120} />
      </LiveDialog>
    ),
    {client: fixture.client, width: 120, rows: 40},
  );
  try {
    expect(wide.frame()).toMatch(/Status\s+Paused in plan mode/);
  } finally {
    await wide.unmount();
  }

  const narrow = await renderSolid(
    () => (
      <LiveDialog rows={15} fullScreen>
        <HooksDialog width={40} />
      </LiveDialog>
    ),
    {client: fixture.client, width: 40, rows: 15},
  );
  try {
    const lines = narrow.frame().split('\n');
    expect(lines.length).toBeLessThanOrEqual(15);
    expect(narrow.frame()).not.toContain('✕ Esc');
    expect(lines[13]?.trim()).not.toBe('─'.repeat(36));
    expect(lines[14]).toContain('Esc close');
    expect(narrow.frame()).toContain('[Hooks(1)] Events(20)');
  } finally {
    await narrow.unmount();
  }
});
