import {CosmewError, PERMISSION_MODES, type PermissionMode} from '@cosmew/contracts';
import type {DisplayMode} from '@cosmew/sdk';
import {callClient} from '../../platform/client-call';
import {themeSelection} from '../../theme/resolve';
import {commandTranslator, type CommandAction} from './types';

const activeUpdates = new WeakSet<object>();

export const configHandlers = {
  sandbox: async ({host, args}) => {
    if (!args) host.open('sandbox');
    else if (args === '--help')
      host.notice('Usage: /sandbox · /sandbox exclude "<pattern>". Tabs: Mode | Dependencies | Overrides | Config.');
    else {
      const match = /^exclude\s+(?:"([^"\n]+)"|'([^'\n]+)'|([^"'\n]+))$/.exec(args);
      if (!match) host.notice('Usage: /sandbox exclude "<pattern>"');
      else {
        await callClient(host.client, 'updateSandbox', {excludeCommand: (match[1] ?? match[2] ?? match[3])!.trim()});
        host.notice('Sandbox exclusion saved in user settings.');
      }
    }
  },
  overlay: async ({host, def, args, typed}) => {
    const {client} = host;
    const tr = commandTranslator(host);
    if (def.overlay === 'mcp' && args) {
      const sub = args.trim().toLowerCase();
      if (['installed', 'browse', 'add', 'import'].includes(sub)) host.open('mcp', sub);
      else
        host.notice(
          tr(
            'Usage: /mcp [installed|browse|add|import] · or run cosmew mcp --help for CLI subcommands.',
            'Cách dùng: /mcp [installed|browse|add|import] · xem các lệnh CLI bằng cosmew mcp --help.',
          ),
        );
      return;
    }
    if (def.overlay === 'hooks' && args) {
      const sub = args.trim().toLowerCase();
      if (['configured', 'templates', 'browse', 'search', 'add', 'import', 'events'].includes(sub)) {
        host.open('hooks', sub);
      } else {
        host.notice(
          tr(
            'Usage: /hooks [configured|templates|browse|search|add|import|events]',
            'Cách dùng: /hooks [configured|templates|browse|search|add|import|events]',
          ),
        );
      }
      return;
    }
    if (def.overlay === 'extensions' && args) {
      const sub = args.trim().toLowerCase();
      if (['mcp', 'plugins', 'plugin', 'hooks', 'hook', 'skills', 'skill', 'agents', 'agent'].includes(sub)) {
        host.open('extensions', sub);
      } else {
        host.notice(
          tr(
            'Usage: /extensions [mcp|plugins|hooks|skills|agents]',
            'Cách dùng: /extensions [mcp|plugins|hooks|skills|agents]',
          ),
        );
      }
      return;
    }
    // `/cost` and `/stats` are the Stats tab of the usage panel.
    if (def.overlay === 'settings' && args) {
      if (args === '--help') {
        host.notice(
          'Usage: /config key=value [...]. Supported keys: theme, mode, syntaxHighlighting, sidebar, displayMode.',
        );
        return;
      }
      const pairs = args.split(/\s+/);
      const invalid = pairs.find(pair => !/^[-\w]+=[^=]+$/.test(pair));
      if (invalid) {
        host.notice('Usage: /config key=value [...]');
        return;
      }
      for (const pair of pairs) {
        const equals = pair.indexOf('=');
        const key = pair.slice(0, equals).trim();
        const value = pair.slice(equals + 1).trim();
        try {
          if (key === 'theme' && value) {
            const patch = themeSelection(value);
            if (host.setTheme) await host.setTheme(patch.theme!);
            else await callClient(client, 'updateAppearance', patch);
          } else if (key === 'mode' && ['dark', 'light', 'system'].includes(value))
            await callClient(client, 'updateAppearance', {mode: value as 'dark' | 'light' | 'system'});
          else if (key === 'syntaxHighlighting' || key === 'sidebar') {
            if (!['true', 'false'].includes(value)) throw new CosmewError('INVALID_INPUT');
            await callClient(client, 'updateAppearance', {[key]: value === 'true'});
          } else if (key === 'displayMode') {
            if (value !== 'inline' && value !== 'fullscreen') throw new CosmewError('INVALID_INPUT');
            if (host.setDisplayMode) await host.setDisplayMode(value);
            else await callClient(client, 'updateUserPreferences', {displayMode: value});
          } else {
            host.notice(`Unsupported /config key "${key}". Use /config to inspect supported settings.`);
            continue;
          }
          host.notice(`Updated ${key}.`);
          for (const notice of client.appearanceNotices()) host.notice(notice);
        } catch (error) {
          if (key === 'theme' && error instanceof CosmewError && error.code === 'NOT_FOUND') {
            host.notice(`Unknown theme: ${value}`);
            continue;
          }
          if (error instanceof CosmewError && error.code === 'INVALID_INPUT') {
            host.notice(`Invalid value for /config ${key}.`);
            continue;
          }
          throw error;
        }
      }
    } else {
      const route = def.overlay === 'usage' && (typed === '/cost' || typed === '/stats') ? 'cost' : def.overlay!;
      host.open(route, args || undefined);
    }
  },
  model: async ({host, args}) => {
    const {client} = host;
    if (!args) host.open('models');
    else {
      const before = client.status().activeSessionId;
      const next = await callClient(client, 'selectModel', args);
      if (client.status().activeSessionId !== before) host.reset();
      else host.notice(`Switched model to ${next.modelId}.`);
    }
  },
  fast: async ({host, args}) => {
    const {client} = host;
    const argument = args.trim().toLowerCase();
    if (argument && argument !== 'on' && argument !== 'off' && argument !== 'status') {
      host.notice('Usage: /fast [on|off|status]');
      return;
    }

    const current = client.status();
    const model = current.selection?.modelId ?? 'the active model';
    const supportedOn = '(supported on OpenAI, ChatGPT, and Anthropic models).';
    if (argument === 'status') {
      host.notice(
        !current.fastModeSupported
          ? `Fast mode: unavailable for ${model} ${supportedOn}`
          : current.fastMode
            ? 'Fast mode: on (⚡ ~2× speed & usage · session only).'
            : 'Fast mode: off.',
      );
      return;
    }
    if (host.busy()) {
      host.notice('Cannot change fast mode while a turn is running.');
      return;
    }
    const next = argument === '' ? !current.fastMode : argument === 'on';
    if (next && !current.fastModeSupported) {
      host.notice(`Fast mode is not supported for ${model} ${supportedOn}`);
      return;
    }
    await callClient(client, 'setFastMode', next);
    host.notice(next ? 'Fast mode on (⚡ ~2× speed & usage · session only).' : 'Fast mode off.');
  },
  effort: async ({host, args}) => {
    const {client} = host;
    if (!args) host.open('effort');
    else if (args === 'status')
      host.notice(
        `Effort: ${client.status().reasoningEffort ?? 'provider default'}. Available: ${(client.status().activeModel?.reasoningEfforts ?? []).join(', ')}.`,
      );
    else if (args === 'auto' || args === 'default') await callClient(client, 'setReasoningEffort', 'default');
    else if (client.status().activeModel?.reasoningEfforts?.includes(args as never))
      await callClient(client, 'setReasoningEffort', args as never);
    else host.notice('Effort unavailable. Use /effort to choose an advertised level.');
  },
  permissions: async ({host, args}) => {
    const {client} = host;
    if (!args) {
      host.open('permissions');
      return;
    }
    const mode = PERMISSION_MODES.find(
      item =>
        item.toLowerCase() === args.toLowerCase() ||
        (item === 'acceptEdits' && args.toLowerCase() === 'accept-edits') ||
        (item === 'bypassPermissions' && args.toLowerCase() === 'bypass'),
    );
    if (!mode) host.notice('Usage: /permissions [default|acceptEdits|plan|bypassPermissions]');
    else if (mode === 'bypassPermissions' && !client.status().bypassAvailable)
      host.notice('bypassPermissions is available only when Cosmew starts with --dangerously-skip-permissions.');
    else await callClient(client, 'setPermissionMode', mode as PermissionMode);
  },
  autocompact: async ({host, args}) => {
    const {client} = host;
    const normalized = args?.toLowerCase();
    if (!normalized) {
      const next = !client.userPreferences().autoCompact;
      await callClient(client, 'updateUserPreferences', {autoCompact: next});
      host.notice(`Auto-compact is now ${next ? 'on' : 'off'}.`);
      return;
    }
    if (normalized === 'status') {
      const current = client.userPreferences().autoCompact;
      host.notice(`Auto-compact is currently ${current ? 'on' : 'off'}.`);
      return;
    }
    if (normalized === 'on' || normalized === 'true' || normalized === '1') {
      await callClient(client, 'updateUserPreferences', {autoCompact: true});
      host.notice('Auto-compact is now on.');
      return;
    }
    if (normalized === 'off' || normalized === 'false' || normalized === '0') {
      await callClient(client, 'updateUserPreferences', {autoCompact: false});
      host.notice('Auto-compact is now off.');
      return;
    }
    host.notice('Usage: /autocompact [on|off|status]');
  },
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
