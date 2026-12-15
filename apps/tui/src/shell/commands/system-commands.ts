import type {DisplayMode} from '@cosmew/sdk';
import {callClient} from '../../platform/client-call';
import type {CommandAction} from './types';

const activeUpdates = new WeakSet<object>();

export const systemHandlers = {
  doctor: async ({host}) => {
    await host.beforeWork?.();
    host.notice(await host.client.diagnose(host.signal));
  },
  update: async ({host, args}) => {
    const trimmed = (args ?? '').trim();
    const tokens = trimmed ? trimmed.split(/\s+/) : [];
    const checkOnly = tokens.includes('check') || tokens.includes('--check');
    const force = tokens.includes('--force');
    const versionToken = tokens.find(t => !t.startsWith('-') && t !== 'check');
    if (checkOnly) {
      await host.beforeWork?.();
      if (!host.checkForUpdate) {
        host.notice('Update check is unavailable in this host. Run `cosmew update --check` from your terminal.');
        return;
      }
      try {
        const check = await host.checkForUpdate({force: true, signal: host.signal});
        if (!check) {
          host.notice('Could not check for updates. Run `cosmew update --check` from your terminal.');
        } else if (check.updateAvailable) {
          host.notice(
            `Update available: Cosmew v${check.latestVersion} (current v${check.currentVersion}, install: ${check.installMethod}). Run /update to upgrade.`,
          );
        } else {
          host.notice(`Cosmew is up to date (v${check.currentVersion}, install: ${check.installMethod}).`);
        }
      } catch (error) {
        host.notice(`Update check failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      return;
    }
    if (!host.runUpdate) {
      host.notice('Self-update is unavailable in this host. Run `cosmew update` from your terminal.');
      return;
    }
    if (activeUpdates.has(host.client)) {
      host.notice('An update is already in progress. Wait for it to finish before running /update again.');
      return;
    }
    activeUpdates.add(host.client);
    try {
      await host.beforeWork?.();
      const result = await host.runUpdate({
        ...(versionToken ? {targetVersion: versionToken} : {}),
        force,
        signal: host.signal,
      });
      host.notice(result.message);
    } catch (error) {
      host.notice(`Update failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      activeUpdates.delete(host.client);
    }
  },
  backend: ({host, args}) => {
    const backend = host.client.status().executionBackend;
    host.notice(
      args
        ? 'Not implemented: external agent runtimes are unavailable.'
        : backend
          ? `Backend: ${backend.label}. Loop: ${backend.loopOwner}; project tools: ${backend.toolOwner}.`
          : 'No model selected.',
    );
  },
  keybindings: ({host}) => {
    host.open('keybindings');
  },
  skills: ({host}) => {
    host.open('skills');
  },
  view: async ({host, args, typed}) => {
    const current = host.displayMode?.() ?? host.client.userPreferences().displayMode ?? 'fullscreen';
    const raw = args.trim().toLowerCase();
    const resolveTarget = (): DisplayMode | 'status' | 'choose' | 'invalid' => {
      if (typed === '/inline' && !raw) return 'inline';
      if (typed === '/fullscreen' && !raw) return 'fullscreen';
      if (!raw) return 'choose';
      if (raw === 'inline' || raw === 'scrollback') return 'inline';
      if (raw === 'fullscreen' || raw === 'full' || raw === 'workspace') return 'fullscreen';
      if (raw === 'toggle' || raw === 'switch') return current === 'inline' ? 'fullscreen' : 'inline';
      if (raw === 'status') return 'status';
      return 'invalid';
    };
    const target = resolveTarget();
    if (target === 'invalid') {
      host.notice('Usage: /view [inline|fullscreen|toggle|status] · shortcuts: /inline, /fullscreen');
      return;
    }
    if (target === 'status') {
      host.notice(
        `Display mode: ${current === 'inline' ? 'Inline (native terminal scrollback)' : 'Fullscreen (interactive workspace)'}.`,
      );
      return;
    }
    let next: DisplayMode | undefined;
    if (target === 'choose') {
      if (host.choose) {
        const picked = await host.choose('Display mode', [
          {
            id: 'inline',
            label: `${current === 'inline' ? '● ' : '  '}Inline — native terminal scrollback, natural scrolling & copy`,
          },
          {
            id: 'fullscreen',
            label: `${current === 'fullscreen' ? '● ' : '  '}Fullscreen — workspace layout with side diff panel & sticky transcript`,
          },
        ]);
        if (!picked) return;
        next = picked.id === 'inline' ? 'inline' : 'fullscreen';
      } else {
        next = current === 'inline' ? 'fullscreen' : 'inline';
      }
    } else {
      next = target;
    }
    if (!next) return;
    if (host.setDisplayMode) {
      await host.setDisplayMode(next);
    } else {
      await callClient(host.client, 'updateUserPreferences', {displayMode: next});
    }
    host.notice(
      next === 'inline'
        ? 'Switched to Inline mode — history stays in native terminal scrollback (/fullscreen or Alt+V to switch back).'
        : 'Switched to Fullscreen mode — interactive workspace active (/inline or Alt+V to switch back).',
    );
  },
} satisfies Record<string, CommandAction>;
