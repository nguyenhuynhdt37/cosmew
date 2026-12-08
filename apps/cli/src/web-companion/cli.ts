import {realpathSync, statSync} from 'node:fs';
import {resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {withApplication} from '../bootstrap/app-lifecycle';
import {startWebCompanionServer, type WebPermissionMode} from './server';

export const WEB_HELP = `Usage: cosmew web [--port <0..65535>] [--cd <dir>] [--permission-mode default|acceptEdits|plan]

Start the loopback-only (127.0.0.1) Local Web Companion connected to Cosmew's
Application/SDK engine and ToolDispatcher.

Options:
  --port, -p <n>            TCP port on 127.0.0.1 (default: 0 for OS-assigned free port)
  --cd, -C <dir>            Working directory for the session (default: current directory)
  --permission-mode <mode>  Permission mode: default | acceptEdits | plan (bypassPermissions is refused)
  --help, -h                Show this help message
`;

export type ParsedWebCliArgs =
  | {ok: true; help: true}
  | {ok: true; help: false; port: number; workspace: string; permissionMode?: WebPermissionMode}
  | {ok: false; message: string};

const NON_LOOPBACK_FLAG = /^--?(?:host|hostname|bind|listen|public)(?:=|$)/i;
const BYPASS_FLAG = /^--dangerously-skip-permissions(?:=|$)/i;

function resolveWorkspaceDir(raw: string): string | undefined {
  if (!raw.trim() || raw.includes('\0') || raw.length > 4096) return undefined;
  try {
    const resolved = realpathSync.native(resolve(raw));
    if (resolved.length <= 4096 && statSync(resolved).isDirectory()) return resolved;
  } catch {
    return undefined;
  }
  return undefined;
}

export function parseWebCliArgs(args: string[]): ParsedWebCliArgs {
  for (const arg of args) {
    if (arg === '--') break;
    if (NON_LOOPBACK_FLAG.test(arg)) {
      return {
        ok: false,
        message: 'cosmew web binds strictly to loopback (127.0.0.1); non-loopback host options are not allowed.',
      };
    }
    if (BYPASS_FLAG.test(arg)) {
      return {
        ok: false,
        message: 'bypassPermissions is not permitted in cosmew web. Use default, acceptEdits, or plan.',
      };
    }
  }

  let values: Record<string, string | boolean | undefined>;
  try {
    ({values} = parseArgs({
      args,
      strict: true,
      allowPositionals: false,
      options: {
        port: {type: 'string', short: 'p'},
        cd: {type: 'string', short: 'C'},
        'permission-mode': {type: 'string'},
        help: {type: 'boolean', short: 'h'},
      },
    }));
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : 'Invalid arguments for cosmew web.',
    };
  }

  if (values.help === true) return {ok: true, help: true};

  let port = 0;
  if (typeof values.port === 'string') {
    if (!/^\d+$/.test(values.port)) {
      return {ok: false, message: 'Invalid --port value: expected an integer between 0 and 65535.'};
    }
    const parsedPort = Number(values.port);
    if (!Number.isSafeInteger(parsedPort) || parsedPort < 0 || parsedPort > 65535) {
      return {ok: false, message: 'Invalid --port value: expected an integer between 0 and 65535.'};
    }
    port = parsedPort;
  }

  const rawDir = typeof values.cd === 'string' ? values.cd : process.cwd();
  const workspace = resolveWorkspaceDir(rawDir);
  if (!workspace) {
    return {ok: false, message: 'Invalid --cd directory: path must exist and be a directory.'};
  }

  let permissionMode: WebPermissionMode | undefined;
  if (typeof values['permission-mode'] === 'string') {
    const mode = values['permission-mode'];
    if (mode !== 'default' && mode !== 'acceptEdits' && mode !== 'plan') {
      return {
        ok: false,
        message:
          mode === 'bypassPermissions'
            ? 'bypassPermissions is not permitted in cosmew web. Use default, acceptEdits, or plan.'
            : 'Invalid --permission-mode: expected default, acceptEdits, or plan.',
      };
    }
    permissionMode = mode;
  }

  return {ok: true, help: false, port, workspace, permissionMode};
}

export async function webCli(args: string[]): Promise<number> {
  const parsed = parseWebCliArgs(args);
  if (!parsed.ok) {
    process.stderr.write(`Error: ${parsed.message}\n\n${WEB_HELP}`);
    return 64;
  }
  if (parsed.help) {
    process.stdout.write(WEB_HELP);
    return 0;
  }

  try {
    await withApplication(
      {
        redactNotices: true,
        onShutdownError: () => {
          process.stderr.write('Cosmew Web Companion could not release all runtime resources.\n');
        },
      },
      async (app, signal) => {
        const handle = startWebCompanionServer(app, {
          workspace: parsed.workspace,
          port: parsed.port,
          permissionMode: parsed.permissionMode,
          signal,
        });
        process.stdout.write(
          `Cosmew Local Web Companion listening on loopback only (${handle.host}:${handle.port}).\n` +
            `Open: ${handle.url}\n` +
            'Warning: Keep this URL and bearer token secret — anyone with the token can control this local session.\n' +
            'Press Ctrl-C to stop.\n',
        );
        try {
          await handle.closed;
        } finally {
          await handle.close();
        }
      },
    );
    return 0;
  } catch (error) {
    const detail = error instanceof Error && error.message ? `: ${error.message}` : '';
    process.stderr.write(`Cosmew Local Web Companion failed to start${detail}\n`);
    return 1;
  }
}
