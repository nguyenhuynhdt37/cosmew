import {CosmewError, PERMISSION_MODES, type PermissionMode} from '@cosmew/contracts';
import {imageSourceLabel} from '../../features/models/image-model-logic';
import {formatWebSearchStatusNotice} from '../../features/web-search/main';
import {callClient} from '../../platform/client-call';
import {themeSelection} from '../../theme/resolve';
import {commandTranslator} from './helpers';
import type {CommandAction, CommandHost} from './types';
import {handleVoiceOverlay} from './voice-command';

async function handleWebSearchOverlay(
  host: CommandHost,
  args: string,
  tr: (en: string, vi: string) => string,
): Promise<void> {
  const {client} = host;
  const sub = args.trim().toLowerCase();
  if (sub === 'status') {
    host.notice(formatWebSearchStatusNotice(client.webSearchStatus(), tr));
    return;
  }
  if (sub === 'auto' || sub === 'clear') {
    const next = await callClient(client, 'updateWebSearch', {preference: 'auto'});
    host.notice(formatWebSearchStatusNotice(next, tr));
    return;
  }
  if (sub === 'test') {
    const result = await callClient(client, 'testWebSearch', undefined, host.signal);
    host.notice(result.message);
    return;
  }
  if (sub === '--help' || sub === 'help') {
    host.notice(
      tr(
        'Usage: /search [status|auto|test|<filter>] · Alias: /web-search',
        'Cách dùng: /search [status|auto|test|<bộ lọc>] · Lệnh tắt: /web-search',
      ),
    );
    return;
  }
  host.open('web-search', args.trim() || undefined);
}

async function handleImageModelOverlay(
  host: CommandHost,
  args: string,
  tr: (en: string, vi: string) => string,
): Promise<void> {
  const {client} = host;
  const sub = args.trim().toLowerCase();
  if (sub === 'clear' || sub === 'auto') {
    const next = await callClient(client, 'selectImageModel', null);
    const target = next.resolved
      ? `${next.resolved.candidate.accountAlias} · ${next.resolved.candidate.modelId}`
      : tr('none available', 'chưa có mô hình khả dụng');
    host.notice(
      tr(
        `Image model reset to automatic 4-tier priority (${target}).`,
        `Đã chuyển mô hình tạo ảnh về tự động theo ưu tiên 4 tầng (${target}).`,
      ),
    );
    return;
  }
  if (sub === 'status') {
    const current = client.imageModelStatus();
    host.notice(
      current.resolved
        ? tr(
            `Image model: ${current.resolved.candidate.accountAlias} · ${current.resolved.candidate.modelId} (${imageSourceLabel(current.resolved.source, tr)}, ${current.candidates.length} candidates).`,
            `Mô hình tạo ảnh: ${current.resolved.candidate.accountAlias} · ${current.resolved.candidate.modelId} (${imageSourceLabel(current.resolved.source, tr)}, ${current.candidates.length} ứng viên).`,
          )
        : tr(
            'Image model: none. Run /connect to sign in to an image-capable provider.',
            'Mô hình tạo ảnh: chưa có. Chạy /connect để đăng nhập nhà cung cấp hỗ trợ tạo ảnh.',
          ),
    );
    return;
  }
  if (sub === '--help' || sub === 'help') {
    host.notice(
      tr(
        'Usage: /image-model [auto|clear|status|<filter>] · Alias: /imgmodel',
        'Cách dùng: /image-model [auto|clear|status|<bộ lọc>] · Lệnh tắt: /imgmodel',
      ),
    );
    return;
  }
  host.open('image-models', args.trim() || undefined);
}

async function handleSettingsOverlay(host: CommandHost, args: string): Promise<void> {
  const {client} = host;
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
}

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
    const tr = commandTranslator(host);
    if (def.overlay === 'image-models') {
      await handleImageModelOverlay(host, args, tr);
      return;
    }
    if (def.overlay === 'web-search') {
      await handleWebSearchOverlay(host, args, tr);
      return;
    }
    if (def.overlay === 'voice') {
      await handleVoiceOverlay(host, args, tr);
      return;
    }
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
    // `/cost` và `/stats` là tab Stats của bảng mức sử dụng.
    if (def.overlay === 'settings' && args) {
      await handleSettingsOverlay(host, args);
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
} satisfies Record<string, CommandAction>;
