import type {PluginManagementAction} from '@cosmew/contracts';
import {formatPluginDoctorCheck} from '../../features/plugins/doctor-copy';
import {formatPluginResult} from '../../features/plugins/presentation';
import {commandTranslator} from './helpers';
import type {CommandAction, CommandHost} from './types';

const PLUGIN_TRUST_LABELS = {
  'no-exec': 'không có mã thực thi',
  trusted: 'đã tin cậy',
  untrusted: 'chờ phê duyệt',
  'trust-changed': 'mã đã thay đổi',
};

function reportPluginsReloaded(host: CommandHost, count: number, untrusted: number) {
  host.notice(
    commandTranslator(host)(
      `Reloaded ${count} plugin${count === 1 ? '' : 's'}${untrusted ? ` (${untrusted} awaiting SHA-256 trust)` : ''}.`,
      `Đã tải lại ${count} plugin${untrusted ? ` (${untrusted} đang chờ phê duyệt mã SHA-256)` : ''}.`,
    ),
  );
}

interface QuotedToken {
  value: string;
  quoted: boolean;
}

function tokenizeQuotedArgs(raw: string): {tokens: QuotedToken[]; unclosedQuote?: string} {
  const tokens: QuotedToken[] = [];
  let current = '';
  let inToken = false;
  let wasQuoted = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < raw.length) {
        const next = raw[i + 1]!;
        if (next === '"' || next === '\\') {
          current += next;
          i++;
          continue;
        }
      }
      if (ch === quote) {
        quote = null;
        continue;
      }
      current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      inToken = true;
      wasQuoted = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (inToken) {
        tokens.push({value: current, quoted: wasQuoted});
        current = '';
        inToken = false;
        wasQuoted = false;
      }
      continue;
    }
    current += ch;
    inToken = true;
  }
  if (quote) return {tokens, unclosedQuote: quote};
  if (inToken) tokens.push({value: current, quoted: wasQuoted});
  return {tokens};
}

async function handleMarketplaceSubcommand(
  host: CommandHost,
  restTokens: string[],
  reportAction: (action: PluginManagementAction) => Promise<void>,
): Promise<void> {
  const tr = commandTranslator(host);
  if (restTokens.length === 0) {
    host.open('plugins', 'marketplaces');
    return;
  }
  const sub = (restTokens[0] ?? 'list').toLowerCase();
  const mktArg = restTokens.slice(1).join(' ').trim();
  if (sub === 'list') {
    const list = host.client.plugins().marketplaces ?? [];
    host.notice(
      list.length === 0
        ? tr(
            'No marketplaces registered. Use /plugin marketplace add <owner/repo|path>.',
            'Chưa đăng ký kho plugin nào. Dùng /plugin marketplace add <owner/repo|path>.',
          )
        : list
            .map(
              m =>
                `${m.name} [${m.format}] (${m.plugins
                  .map(p => p.name)
                  .slice(0, 6)
                  .join(', ')}${m.plugins.length > 6 ? ', …' : ''})`,
            )
            .join(' · '),
    );
    return;
  }
  if (sub === 'add' && mktArg) return reportAction({type: 'marketplace_add', source: mktArg});
  if ((sub === 'remove' || sub === 'rm') && mktArg) return reportAction({type: 'marketplace_remove', name: mktArg});
  if (sub === 'refresh' || sub === 'update') {
    return reportAction({type: 'marketplace_refresh', ...(mktArg ? {name: mktArg} : {})});
  }
  host.notice(
    `${tr('Usage', 'Cách dùng')}: /plugin marketplaces · /plugin marketplace list | add <owner/repo|path> | remove <name> | refresh [name]`,
  );
}

async function handleInstallSubcommand(
  host: CommandHost,
  rawRest: string,
  reportAction: (action: PluginManagementAction) => Promise<void>,
): Promise<void> {
  const tr = commandTranslator(host);
  if (!rawRest) {
    host.open('plugins', 'install');
    return;
  }
  const installUsage = `${tr('Usage', 'Cách dùng')}: /plugin install <path|owner/repo|npm:pkg|plugin@marketplace> [--ref REF] [--subpath DIR]`;
  const parsedArgs = tokenizeQuotedArgs(rawRest);
  if (parsedArgs.unclosedQuote) {
    host.notice(
      `${tr('Unclosed quote in /plugin install arguments.', 'Thiếu dấu ngoặc kép hoặc ngoặc đơn đóng trong tham số /plugin install.')} ${installUsage}`,
    );
    return;
  }
  let sourcePath = '';
  let ref: string | undefined;
  let subpath: string | undefined;
  let marketplace: string | undefined;
  const list = parsedArgs.tokens;
  const readFlagValue = (
    inlineValue: string | undefined,
    idx: number,
  ): {value?: string; nextIdx: number; missing: boolean} => {
    if (inlineValue !== undefined) {
      return inlineValue ? {value: inlineValue, nextIdx: idx, missing: false} : {nextIdx: idx, missing: true};
    }
    const nextTok = list[idx + 1];
    if (!nextTok || (!nextTok.quoted && nextTok.value.startsWith('--')) || !nextTok.value) {
      return {nextIdx: idx, missing: true};
    }
    return {value: nextTok.value, nextIdx: idx + 1, missing: false};
  };
  for (let i = 0; i < list.length; i++) {
    const entry = list[i]!;
    const tok = entry.value;
    if (!entry.quoted && tok.startsWith('--')) {
      const eq = tok.indexOf('=');
      const flag = eq >= 0 ? tok.slice(0, eq) : tok;
      const inlineValue = eq >= 0 ? tok.slice(eq + 1) : undefined;
      if (flag === '--ref' || flag === '--branch') {
        const read = readFlagValue(inlineValue, i);
        if (read.missing)
          return host.notice(`${tr('Missing value for', 'Thiếu giá trị cho')} ${flag}. ${installUsage}`);
        ref = read.value;
        i = read.nextIdx;
      } else if (flag === '--subpath' || flag === '--path') {
        const read = readFlagValue(inlineValue, i);
        if (read.missing)
          return host.notice(`${tr('Missing value for', 'Thiếu giá trị cho')} ${flag}. ${installUsage}`);
        subpath = read.value;
        i = read.nextIdx;
      } else if (flag === '--marketplace') {
        const read = readFlagValue(inlineValue, i);
        if (read.missing)
          return host.notice(`${tr('Missing value for', 'Thiếu giá trị cho')} ${flag}. ${installUsage}`);
        marketplace = read.value;
        i = read.nextIdx;
      } else if (flag === '--scope') {
        const read = readFlagValue(inlineValue, i);
        if (read.missing)
          return host.notice(`${tr('Missing value for', 'Thiếu giá trị cho')} ${flag}. ${installUsage}`);
        if (read.value!.toLowerCase() !== 'user') {
          host.notice(
            tr(
              `Unsupported --scope "${read.value}". Cosmew plugins are installed in user scope.`,
              `Không hỗ trợ --scope "${read.value}". Cosmew cài plugin ở phạm vi người dùng.`,
            ),
          );
          return;
        }
        i = read.nextIdx;
      } else {
        host.notice(`${tr('Unknown option', 'Tùy chọn không hợp lệ')} "${flag}". ${installUsage}`);
        return;
      }
    } else if (!sourcePath) {
      sourcePath = tok;
    }
  }
  if (!sourcePath) return host.notice(installUsage);
  if (marketplace && !/[/:@\\]/.test(sourcePath)) sourcePath = `${sourcePath}@${marketplace}`;
  await reportAction({type: 'install', sourcePath, ...(ref ? {ref} : {}), ...(subpath ? {subpath} : {})});
}

export const pluginsCommand: CommandAction = async ({host, args}) => {
  const {client} = host;
  const tr = commandTranslator(host);
  const language = host.uiLanguage ?? 'en';
  const reportAction = async (action: PluginManagementAction) => {
    host.notice(formatPluginResult(action, await client.managePlugin(action, host.signal), language));
  };
  if (!args) return host.open('plugins');
  const tokens = args.trim().split(/\s+/);
  const verb = (tokens[0] ?? '').toLowerCase();
  const restTokens = tokens.slice(1);
  const target = restTokens.join(' ').trim();
  if (verb === 'browse' || verb === 'search' || verb === 'find') {
    host.open('plugins', target ? `browse ${target}` : 'browse');
    return;
  }
  if (verb === 'import') return host.open('plugins', 'import');
  if (verb === 'doctor' || verb === 'check') {
    const action = {type: 'doctor', ...(target ? {id: target} : {})} as const;
    const res = await client.managePlugin(action, host.signal);
    const statusLabels = {healthy: 'hoạt động tốt', warning: 'cảnh báo', error: 'lỗi'};
    if (res.doctor && res.doctor.length > 0) {
      const summary = res.doctor
        .map(report => {
          const icon = report.status === 'healthy' ? '✔' : report.status === 'warning' ? '⚠' : '✖';
          const issues = report.checks.filter(c => c.status !== 'ok').map(c => formatPluginDoctorCheck(c, language));
          return `${icon} ${report.pluginId} (${tr(report.status, statusLabels[report.status])}${issues.length ? `: ${issues.slice(0, 2).join('; ')}` : ''})`;
        })
        .join(' · ');
      host.notice(summary || formatPluginResult(action, res, language));
    } else {
      host.notice(formatPluginResult(action, res, language));
    }
    return;
  }
  if (verb === 'rollback') {
    if (!target) return host.notice(tr('Usage: /plugin rollback <id>', 'Cách dùng: /plugin rollback <id>'));
    return reportAction({type: 'rollback', id: target});
  }
  if (verb === 'list') {
    const snap = client.plugins();
    if (!snap.supported)
      return host.notice(tr('Not implemented: plugin host.', 'Backend này chưa hỗ trợ quản lý plugin.'));
    const mktNote = snap.marketplaces?.length
      ? ` | ${tr('Marketplaces', 'Kho plugin')}: ${snap.marketplaces.map(m => `${m.name}(${m.plugins.length})`).join(', ')}`
      : '';
    if (snap.plugins.length === 0) {
      host.notice(
        tr(
          `No plugins installed in ${snap.directory}. Use /plugin install <path|owner/repo|plugin@marketplace>.${mktNote}`,
          `Chưa có plugin nào trong ${snap.directory}. Dùng /plugin install <path|owner/repo|plugin@marketplace>.${mktNote}`,
        ),
      );
    } else {
      host.notice(
        snap.plugins
          .map(p => {
            const enabled = p.enabled ? tr('on', 'bật') : tr('off', 'tắt');
            return `${p.id}@${p.version} [${enabled}·${tr(p.trustState, PLUGIN_TRUST_LABELS[p.trustState])}]`;
          })
          .join(' · ') + mktNote,
      );
    }
    return;
  }
  if (verb === 'reload') {
    const snap = await client.reloadPlugins(host.signal);
    reportPluginsReloaded(host, snap.plugins.length, snap.untrustedCount);
    return;
  }
  if (verb === 'update') return reportAction({type: 'update', ...(target ? {id: target} : {})});
  if (verb === 'marketplace' || verb === 'marketplaces') {
    return handleMarketplaceSubcommand(host, restTokens, reportAction);
  }
  if (verb === 'install' || verb === 'add') {
    return handleInstallSubcommand(host, args.trim().slice(verb.length).trim(), reportAction);
  }
  if (!target || !['uninstall', 'remove', 'rm', 'enable', 'disable', 'trust', 'revoke', 'untrust'].includes(verb)) {
    host.notice(
      `${tr('Usage', 'Cách dùng')}: /plugin · /plugin browse [query] · /plugin search <query> · /plugin install [spec] · /plugin import · /plugin doctor [id] · /plugin rollback <id> · /plugin list · /plugin update [id] · /plugin marketplaces [list|add|remove|refresh] · /plugin uninstall|enable|disable|trust|revoke <id> · /plugin reload`,
    );
    return;
  }
  if (verb === 'trust') {
    const found = client.plugins().plugins.find(p => p.id === target);
    if (!found) return host.notice(tr(`Plugin "${target}" is not installed.`, `Chưa cài plugin "${target}".`));
    return reportAction({type: 'trust', id: target, hash: found.contentHash});
  }
  const action =
    verb === 'uninstall' || verb === 'remove' || verb === 'rm'
      ? ({type: 'uninstall', id: target} as const)
      : verb === 'enable'
        ? ({type: 'enable', id: target} as const)
        : verb === 'disable'
          ? ({type: 'disable', id: target} as const)
          : ({type: 'revoke', id: target} as const);
  await reportAction(action);
};

export const reloadPluginsCommand: CommandAction = async ({host}) => {
  const snap = await host.client.reloadPlugins(host.signal);
  reportPluginsReloaded(host, snap.plugins.length, snap.untrustedCount);
};
