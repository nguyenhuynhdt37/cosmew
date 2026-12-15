/** @jsxImportSource @opentui/solid */
import {describe, expect, test} from 'bun:test';
import {dialogFixture, selection} from '../testing/dialog-fixture';
import {ThemeEngine} from '../theme/engine';
import {SolidApp} from './app';
import {UpdateBanner} from '../features/composer/status/banners';
import {Welcome} from '../features/welcome/main';
import {WelcomeHero} from '../features/welcome/hero/main';
import {renderSolid} from '../testing/render-solid';
import {waitForFrame} from '../testing/wait';

describe('UpdateBanner', () => {
  test('renders a bounded single-row notice across 40, 60, 80, and 120 columns and handles click/dismiss', async () => {
    for (const width of [40, 60, 80, 120]) {
      const view = await renderSolid(
        () => (
          <UpdateBanner
            banner={{kind: 'available', currentVersion: '0.3.0', latestVersion: '0.4.0'}}
            width={width}
            onUpdate={() => {}}
            onDismiss={() => {}}
          />
        ),
        {width, rows: 3},
      );
      try {
        const lines = view.frame().trimEnd().split('\n');
        expect(lines.length).toBe(1);
        expect(Bun.stringWidth(lines[0]!)).toBeLessThanOrEqual(width);
        expect(lines[0]).toContain('0.4.0');
        expect(lines[0]).toContain('/update');
      } finally {
        await view.unmount();
      }
    }

    let updates = 0;
    let dismissals = 0;
    const interactive = await renderSolid(
      () => (
        <UpdateBanner
          banner={{kind: 'available', currentVersion: '0.3.0', latestVersion: '0.4.0\x1b[31m'}}
          width={90}
          onUpdate={() => updates++}
          onDismiss={() => dismissals++}
        />
      ),
      {width: 90, rows: 3},
    );
    try {
      const line = interactive.frame().split('\n')[0]!;
      expect(line).not.toContain('\x1b');
      expect(line).toContain('↑ Update available: v0.3.0 → v0.4.0 · /update to upgrade · ×');
      const updateCol = Bun.stringWidth(line.slice(0, line.indexOf('/update')));
      await interactive.mockMouse.click(updateCol + 1, 0);
      await interactive.flush();
      expect(updates).toBe(1);
      expect(dismissals).toBe(0);

      const dismissCol = Bun.stringWidth(line.slice(0, line.indexOf('×')));
      await interactive.mockMouse.click(dismissCol, 0);
      await interactive.flush();
      expect(dismissals).toBe(1);
    } finally {
      await interactive.unmount();
    }
  });

  test('renders post-update restart confirmation cleanly', async () => {
    const view = await renderSolid(
      () => <UpdateBanner banner={{kind: 'updated', version: '0.4.0'}} width={80} onDismiss={() => {}} />,
      {width: 80, rows: 3},
    );
    try {
      const lines = view.frame().trimEnd().split('\n');
      expect(lines.length).toBe(1);
      expect(lines[0]).toContain('✓ Updated to v0.4.0 · restart Cosmew to apply');
      expect(Bun.stringWidth(lines[0]!)).toBeLessThanOrEqual(80);
    } finally {
      await view.unmount();
    }
  });
});

describe('Welcome update badge', () => {
  test('renders clickable update badge in full, compact, and minimal welcome layouts without altering default output', async () => {
    const fixture = dialogFixture();
    const commands: string[] = [];

    const baseline = await renderSolid(
      () => <WelcomeHero status={fixture.client.status()} width={100} availableRows={28} version="0.3.0" />,
      {client: fixture.client, width: 100, rows: 28},
    );
    try {
      expect(baseline.frame()).toContain('Cosmew v0.3.0');
      expect(baseline.frame()).not.toContain('↑ v');
    } finally {
      await baseline.unmount();
    }

    const full = await renderSolid(
      () => (
        <WelcomeHero
          status={fixture.client.status()}
          width={100}
          availableRows={28}
          version="0.3.0"
          updateAvailable={{currentVersion: '0.3.0', latestVersion: '0.4.0'}}
          onCommand={cmd => commands.push(cmd)}
        />
      ),
      {client: fixture.client, width: 100, rows: 28},
    );
    try {
      const frame = full.frame();
      expect(frame).toContain('Cosmew v0.3.0 · ↑ v0.4.0 (/update)');
      const badgeRow = frame.split('\n').findIndex(line => line.includes('↑ v0.4.0 (/update)'));
      expect(badgeRow).toBeGreaterThanOrEqual(0);
      const badgeLine = frame.split('\n')[badgeRow]!;
      const col = Bun.stringWidth(badgeLine.slice(0, badgeLine.indexOf('↑ v0.4.0')));
      await full.mockMouse.click(col + 2, badgeRow);
      await full.flush();
      expect(commands).toEqual(['/update']);
    } finally {
      await full.unmount();
    }

    const compact = await renderSolid(
      () => (
        <WelcomeHero
          status={fixture.client.status()}
          width={68}
          availableRows={16}
          version="0.3.0"
          updateAvailable={{currentVersion: '0.3.0', latestVersion: '0.4.0'}}
        />
      ),
      {client: fixture.client, width: 68, rows: 16},
    );
    try {
      expect(compact.frame()).toContain('Cosmew v0.3.0 · ↑ v0.4.0');
    } finally {
      await compact.unmount();
    }

    const minimal = await renderSolid(
      () => (
        <Welcome
          status={fixture.client.status()}
          width={48}
          version="0.3.0"
          updateAvailable={{currentVersion: '0.3.0', latestVersion: '0.4.0'}}
        />
      ),
      {client: fixture.client, width: 48, rows: 10},
    );
    try {
      expect(minimal.frame()).toContain('↑ v0.4.0');
    } finally {
      await minimal.unmount();
    }
  });
});

describe('Shell production update notification lifecycle', () => {
  async function createReadyApp() {
    const fixture = dialogFixture({
      validateAccount: async () => ({models: 1, validation: 'fixture'}),
      startSession: () => ({id: 'update-session', selection, messages: []}),
    });
    fixture.client.trustWorkspace();
    fixture.client.setToolsEnabled(true);
    const themeEngine = new ThemeEngine({env: {NO_COLOR: '1'}, systemDarkPreference: true});
    await themeEngine.initialize();
    return {fixture, themeEngine};
  }

  test('shows cached update immediately on startup, survives /clear, and transitions to restart banner on /update', async () => {
    const {fixture, themeEngine} = await createReadyApp();
    let runCalls = 0;
    const view = await renderSolid(
      () => (
        <SolidApp
          client={fixture.client}
          themeEngine={themeEngine}
          displayMode="fullscreen"
          initialUpdateCheck={{
            currentVersion: '0.3.0',
            latestVersion: '0.4.0',
            updateAvailable: true,
            installMethod: 'npm',
          }}
          runUpdate={async () => {
            runCalls++;
            return {
              status: 'updated',
              currentVersion: '0.3.0',
              targetVersion: '0.4.0',
              installMethod: 'npm',
              restartRequired: true,
              message: 'Updated Cosmew from v0.3.0 to v0.4.0 via npm. Restart Cosmew to use the new version.',
            };
          }}
        />
      ),
      {client: fixture.client, themeEngine, width: 110, rows: 34},
    );
    try {
      await waitForFrame({lastFrame: view.frame}, frame => frame.includes('↑ Update available: v0.3.0 → v0.4.0'));
      expect(view.frame()).toContain('↑ v0.4.0 (/update)');

      // Clearing the session resets transient notices but keeps the persistent update banner.
      await view.press('/clear\r');
      await waitForFrame({lastFrame: view.frame}, frame => frame.includes('Started a fresh conversation'));
      expect(view.frame()).toContain('↑ Update available: v0.3.0 → v0.4.0');

      // Running /update updates the persistent banner to the restart confirmation state.
      await view.press('/update\r');
      await waitForFrame({lastFrame: view.frame}, frame =>
        frame.includes('✓ Updated to v0.4.0 · restart Cosmew to apply'),
      );
      expect(runCalls).toBe(1);
      expect(view.frame()).not.toContain('↑ Update available:');
    } finally {
      await view.unmount();
    }
  });

  test('shows persistent banner after background check, allows dismissal, and re-shows on explicit /update check', async () => {
    const {fixture, themeEngine} = await createReadyApp();
    let checkCalls = 0;
    const view = await renderSolid(
      () => (
        <SolidApp
          client={fixture.client}
          themeEngine={themeEngine}
          displayMode="fullscreen"
          updateCheckDelayMs={15}
          checkForUpdate={async () => {
            checkCalls++;
            return {
              currentVersion: '0.3.0',
              latestVersion: '0.5.0',
              updateAvailable: true,
              installMethod: 'standalone',
            };
          }}
        />
      ),
      {client: fixture.client, themeEngine, width: 110, rows: 34},
    );
    try {
      await waitForFrame({lastFrame: view.frame}, frame => frame.includes('↑ Update available: v0.3.0 → v0.5.0'));
      expect(checkCalls).toBe(1);

      // Dismiss the banner via mouse click on ×.
      const lines = view.frame().split('\n');
      const row = lines.findIndex(line => line.includes('↑ Update available: v0.3.0 → v0.5.0'));
      expect(row).toBeGreaterThanOrEqual(0);
      const dismissCol = Bun.stringWidth(lines[row]!.slice(0, lines[row]!.indexOf('×')));
      await view.mockMouse.click(dismissCol, row);
      await waitForFrame({lastFrame: view.frame}, frame => !frame.includes('↑ Update available:'));

      // Explicit /update check brings the banner back for the user.
      await view.press('/update check\r');
      await waitForFrame({lastFrame: view.frame}, frame => frame.includes('↑ Update available: v0.3.0 → v0.5.0'));
      expect(checkCalls).toBe(2);
    } finally {
      await view.unmount();
    }
  });

  test('displays persistent update banner cleanly in Inline mode footer', async () => {
    const {fixture, themeEngine} = await createReadyApp();
    const view = await renderSolid(
      () => (
        <SolidApp
          client={fixture.client}
          themeEngine={themeEngine}
          displayMode="inline"
          initialUpdateCheck={{
            currentVersion: '0.3.0',
            latestVersion: '0.4.0',
            updateAvailable: true,
            installMethod: 'npm',
          }}
        />
      ),
      {client: fixture.client, themeEngine, width: 100, rows: 24},
    );
    try {
      await waitForFrame({lastFrame: view.frame}, frame => frame.includes('↑ Update available: v0.3.0 → v0.4.0'));
      expect(view.frame()).toContain('/update');
    } finally {
      await view.unmount();
    }
  });
});
