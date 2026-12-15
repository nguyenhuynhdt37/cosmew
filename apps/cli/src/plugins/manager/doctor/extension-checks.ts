import {lstatSync} from 'node:fs';
import type {InstalledPluginView, McpManagedServer, PluginDoctorCheck} from '@cosmew/contracts';
import {isPlainObject, type LoadedPluginEntry} from '../../types';

const SHELL_BUILTINS = new Set(
  ': . [ alias bg break builtin cd command continue echo eval exec exit export false fc fg for getopts hash if jobs kill local printf pwd read readonly return set shift source test times trap true type ulimit umask unalias unset wait while'.split(
    ' ',
  ),
);

function readQuotedSegment(input: string, start: number): {text: string; nextIdx: number} {
  const quote = input[start]!;
  let idx = start + 1;
  let text = '';
  while (idx < input.length && input[idx] !== quote) {
    if (quote === '"' && input[idx] === '\\' && idx + 1 < input.length) idx++;
    text += input[idx]!;
    idx++;
  }
  if (idx < input.length && input[idx] === quote) idx++;
  return {text, nextIdx: idx};
}

function readNextShellToken(input: string, start: number): {token: string; nextIdx: number} | undefined {
  let idx = start;
  while (idx < input.length && /\s/.test(input[idx]!)) idx++;
  if (idx >= input.length) return undefined;
  let token = '';
  while (idx < input.length && !/\s/.test(input[idx]!)) {
    const ch = input[idx]!;
    if (ch === '"' || ch === "'") {
      const seg = readQuotedSegment(input, idx);
      token += seg.text;
      idx = seg.nextIdx;
    } else if (ch === '\\' && idx + 1 < input.length) {
      token += input[idx + 1]!;
      idx += 2;
    } else {
      token += ch;
      idx++;
    }
  }
  return {token, nextIdx: idx};
}

export function extractCommandBinary(rawCommand: string): string | undefined {
  const trimmed = rawCommand.trim();
  if (!trimmed) return undefined;
  let idx = 0;
  while (idx < trimmed.length) {
    const next = readNextShellToken(trimmed, idx);
    if (!next) return undefined;
    idx = next.nextIdx;
    if (!next.token || /^[A-Za-z_][A-Za-z0-9_]*=/.test(next.token)) continue;
    return next.token;
  }
  return undefined;
}

export function isBinaryAvailable(binary: string): boolean {
  if (!binary) return false;
  if (SHELL_BUILTINS.has(binary)) return true;
  if (binary.includes('/') || binary.includes('\\')) {
    try {
      const stat = lstatSync(binary);
      return stat.isFile() || stat.isSymbolicLink();
    } catch {
      return false;
    }
  }
  if (typeof Bun !== 'undefined' && typeof Bun.which === 'function') {
    return Boolean(Bun.which(binary));
  }
  return true;
}

export function checkHookBinaries(entry: LoadedPluginEntry, redact: (text: string) => string): PluginDoctorCheck[] {
  const hooks = entry.parsed?.hooks ?? [];
  if (hooks.length === 0) return [];
  const checks: PluginDoctorCheck[] = [];
  hooks.forEach((hook, idx) => {
    if (hook.handlerType && hook.handlerType !== 'command') return;
    const binary = extractCommandBinary(hook.command);
    if (!binary) {
      checks.push({
        id: `hook:${idx}`,
        kind: 'hook',
        status: 'error',
        summary: `Hook ${hook.event} has an empty or unparseable command.`,
      });
      return;
    }
    if (!isBinaryAvailable(binary)) {
      checks.push({
        id: `hook:${idx}`,
        kind: 'hook',
        status: 'error',
        summary: `Hook ${hook.event}: executable "${binary}" not found in PATH.`,
        detail: redact(hook.command.slice(0, 160)),
      });
    }
  });
  if (checks.length === 0) {
    checks.push({
      id: 'hook',
      kind: 'hook',
      status: 'ok',
      summary: `All ${hooks.length} hook executable${hooks.length === 1 ? '' : 's'} available.`,
    });
  }
  return checks;
}

function checkInactiveMcpServer(
  view: InstalledPluginView,
  serverName: string,
  hasLiveMcpList: boolean,
): PluginDoctorCheck {
  if (!view.enabled) {
    return {
      id: `mcp:${serverName}`,
      kind: 'mcp',
      status: 'warn',
      summary: `MCP server "${serverName}" is inactive because plugin is disabled.`,
      quickFix: 'enable',
      targetServer: serverName,
    };
  }
  if (view.trustState !== 'trusted') {
    return {
      id: `mcp:${serverName}`,
      kind: 'mcp',
      status: 'warn',
      summary: `MCP server "${serverName}" is paused awaiting SHA-256 trust approval.`,
      quickFix: 'trust',
      targetServer: serverName,
    };
  }
  return hasLiveMcpList
    ? {
        id: `mcp:${serverName}`,
        kind: 'mcp',
        status: 'warn',
        summary: `MCP server "${serverName}" is not currently loaded in MCP manager.`,
        targetServer: serverName,
      }
    : {
        id: `mcp:${serverName}`,
        kind: 'mcp',
        status: 'ok',
        summary: `MCP server "${serverName}" configured.`,
        targetServer: serverName,
      };
}

function checkLiveMcpServer(
  serverName: string,
  srv: McpManagedServer,
  redact: (text: string) => string,
): PluginDoctorCheck {
  const detail = srv.diagnostic ? {detail: redact(srv.diagnostic)} : {};
  const missingVars = [
    ...(srv.env ?? []).filter(v => v.kind === 'missing'),
    ...(srv.headers ?? []).filter(v => v.kind === 'missing'),
  ];
  if (missingVars.length > 0) {
    return {
      id: `mcp:${serverName}`,
      kind: 'mcp',
      status: 'error',
      summary: `MCP server "${serverName}" is missing required env/headers: ${missingVars.map(v => v.key).join(', ')}.`,
      ...detail,
      quickFix: 'mcp-env',
      targetServer: serverName,
    };
  }
  if (srv.connection === 'needs-auth' || srv.auth.state === 'needs-login' || srv.auth.state === 'expired') {
    return {
      id: `mcp:${serverName}`,
      kind: 'mcp',
      status: 'warn',
      summary: `MCP server "${serverName}" requires authentication.`,
      ...detail,
      quickFix: 'mcp-auth',
      targetServer: serverName,
    };
  }
  if (srv.connection === 'failed') {
    return {
      id: `mcp:${serverName}`,
      kind: 'mcp',
      status: 'error',
      summary: `MCP server "${serverName}" failed to connect.`,
      ...detail,
      targetServer: serverName,
    };
  }
  if (srv.connection === 'disabled' || !srv.enabled) {
    return {
      id: `mcp:${serverName}`,
      kind: 'mcp',
      status: 'warn',
      summary: `MCP server "${serverName}" is disabled.`,
      targetServer: serverName,
    };
  }
  return {
    id: `mcp:${serverName}`,
    kind: 'mcp',
    status: 'ok',
    summary: `MCP server "${serverName}" is ${srv.connection} (${srv.toolCount} tool${srv.toolCount === 1 ? '' : 's'}).`,
    targetServer: serverName,
  };
}

export function checkMcpServers(
  view: InstalledPluginView,
  hasLiveMcpList: boolean,
  mcpByName: ReadonlyMap<string, McpManagedServer>,
  redact: (text: string) => string,
): PluginDoctorCheck[] {
  return (view.mcpServerNames ?? []).map(serverName => {
    const srv = hasLiveMcpList ? mcpByName.get(serverName) : undefined;
    return srv ? checkLiveMcpServer(serverName, srv, redact) : checkInactiveMcpServer(view, serverName, hasLiveMcpList);
  });
}

export function checkLspBinaries(entry: LoadedPluginEntry): PluginDoctorCheck[] {
  const lspNames = entry.view.lspServers ?? [];
  return lspNames.map(lspName => {
    const spec = entry.parsed?.rawLspServers[lspName];
    const rawCmd = isPlainObject(spec) && typeof spec.command === 'string' ? spec.command.trim() : '';
    if (!rawCmd) {
      return {
        id: `lsp:${lspName}`,
        kind: 'lsp',
        status: 'warn',
        summary: `LSP server "${lspName}" does not specify a command.`,
      };
    }
    const binary = extractCommandBinary(rawCmd) ?? rawCmd;
    return isBinaryAvailable(binary)
      ? {
          id: `lsp:${lspName}`,
          kind: 'lsp',
          status: 'ok',
          summary: `LSP server "${lspName}": executable "${binary}" available.`,
        }
      : {
          id: `lsp:${lspName}`,
          kind: 'lsp',
          status: 'error',
          summary: `LSP server "${lspName}": executable "${binary}" not found in PATH.`,
        };
  });
}
