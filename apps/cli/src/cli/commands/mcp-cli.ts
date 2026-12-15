import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {parseArgs} from 'node:util';
import {FutrynError, type McpManagementAction} from '@cosmew/contracts';
import {terminalText} from '@cosmew/security';
import {MCP_HELP} from '../../help-text';
import {readBoundedMcpFile} from '../../mcp/import';
import {writeMcpNotices} from '../../mcp/user-mcp';
import {readSecretStdin, secretInput} from '../../shared/input';
import {installStdoutEpipeGuard} from '../../shared/startup-error';
import {runMcpImport} from './mcp-cli-import';

export {MCP_HELP};

function invalid(): never {
  throw new FutrynError('INVALID_INPUT');
}

/** Read one bounded regular file without following a final-component symlink. */
export function readMcpLockfile(path: string): unknown {
  return JSON.parse(readBoundedMcpFile(path, 512 * 1024));
}

export function parseMcpCli(argv: string[]) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      tokens: true,
      options: {
        json: {type: 'boolean'},
        help: {type: 'boolean', short: 'h'},
        managed: {type: 'boolean'},
        'bearer-stdin': {type: 'boolean'},
        clear: {type: 'boolean'},
        url: {type: 'string'},
        command: {type: 'string'},
        args: {type: 'string'},
        package: {type: 'string'},
        version: {type: 'string'},
        integrity: {type: 'string'},
        lockfile: {type: 'string'},
        bin: {type: 'string'},
        cursor: {type: 'string'},
        from: {type: 'string'},
        all: {type: 'boolean'},
        yes: {type: 'boolean'},
        'from-stdin': {type: 'boolean'},
        secret: {type: 'boolean'},
      },
    });
  } catch {
    invalid();
  }
  const {values, positionals, tokens} = parsed;
  // Repeated flags are often a typo and must not silently replace an install identity.
  const flags = tokens.filter(token => token.kind === 'option').map(token => token.name);
  if (new Set(flags).size !== flags.length) invalid();
  const command = positionals[0] ?? 'list';
  const name = positionals[1];
  if (values.help) return {command, name, values, action: undefined, envKey: undefined};
  const allowed = new Set(['json', 'help']);
  const permit = (...keys: string[]) => keys.forEach(key => allowed.add(key));
  let action: McpManagementAction | undefined;
  let envKey: string | undefined;
  if (command === 'list') {
    permit('managed');
    if (positionals.length > 1) invalid();
  } else if (command === 'get') {
    if (!name || positionals.length !== 2) invalid();
  } else if (command === 'search') {
    permit('cursor');
    if (!name || positionals.length !== 2) invalid();
    action = {type: 'search', query: name, ...(values.cursor ? {cursor: values.cursor} : {})};
  } else if (command === 'recommended') {
    if (positionals.length !== 1) invalid();
    action = {type: 'recommended'};
  } else if (command === 'import') {
    permit('from', 'all', 'yes');
    if (
      positionals.length !== 1 ||
      (values.from !== undefined &&
        !['claude-code', 'claude-desktop', 'cursor', 'codex', 'vscode', 'gemini', 'opencode'].includes(values.from))
    )
      invalid();
  } else if (command === 'add' && values['from-stdin']) {
    permit('from-stdin', 'yes');
    if (positionals.length !== 1) invalid();
  } else if (command === 'env') {
    permit('secret');
    if (!name || positionals.length > 3) invalid();
    const assignment = positionals[2];
    if (assignment === undefined) {
      if (values.secret) invalid();
    } else {
      const separator = assignment.indexOf('=');
      envKey = separator < 0 ? assignment : assignment.slice(0, separator);
      if (!/^[A-Za-z_][A-Za-z0-9_]{0,64}$/.test(envKey) || envKey === '__proto__') invalid();
      if (values.secret) {
        if (separator >= 0) invalid();
      } else {
        if (separator < 0) invalid();
        action = {type: 'set-env', name, env: {[envKey]: assignment.slice(separator + 1) || null}};
      }
    }
  } else if (command === 'add' || command === 'edit') {
    permit('url', 'command', 'args');
    if (!name) invalid();
    const terminator = tokens.find(token => token.kind === 'option-terminator');
    const trailing = terminator ? argv.slice(terminator.index + 1) : [];
    if (positionals.length !== 2 + trailing.length) invalid();
    if (values.url) {
      if (values.command || values.args || trailing.length) invalid();
      action = {type: command === 'edit' ? 'edit' : 'add', name, config: {transport: 'http', url: values.url}};
    } else {
      if ((trailing.length && (values.command || values.args)) || (!trailing.length && !values.command)) invalid();
      let args: unknown;
      try {
        args = values.args ? JSON.parse(values.args) : trailing.slice(1);
      } catch {
        invalid();
      }
      if (!Array.isArray(args) || args.length > 256 || args.some(arg => typeof arg !== 'string' || arg.length > 8192))
        invalid();
      action = {
        type: command === 'edit' ? 'edit' : 'add',
        name,
        config: {transport: 'stdio', command: trailing[0] ?? values.command!, args},
      };
    }
  } else if (command === 'install') {
    permit('package', 'version', 'integrity', 'lockfile', 'bin');
    if (!name || positionals.length !== 2 || !values.package || !values.version) invalid();
    action = {
      type: 'install',
      name,
      packageName: values.package,
      version: values.version,
      ...(values.integrity ? {integrity: values.integrity} : {}),
      ...(values.bin ? {bin: values.bin} : {}),
      ...(values.lockfile ? {lockfile: readMcpLockfile(values.lockfile)} : {}),
    };
  } else if (command === 'update') {
    permit('version', 'integrity', 'lockfile', 'bin');
    if (!name || positionals.length !== 2 || !values.version) invalid();
    action = {
      type: 'update',
      name,
      version: values.version,
      ...(values.integrity ? {integrity: values.integrity} : {}),
      ...(values.bin ? {bin: values.bin} : {}),
      ...(values.lockfile ? {lockfile: readMcpLockfile(values.lockfile)} : {}),
    };
  } else if (command === 'credentials') {
    permit('bearer-stdin', 'clear');
    if (!name || positionals.length !== 2 || (values.clear && values['bearer-stdin'])) invalid();
    // Secret acquisition happens only after all arguments have passed validation.
  } else if (['login', 'logout', 'enable', 'disable', 'reconnect', 'doctor', 'remove', 'rollback'].includes(command)) {
    if (!name || positionals.length !== 2) invalid();
    action = {
      type: command as 'login' | 'logout' | 'enable' | 'disable' | 'reconnect' | 'doctor' | 'remove' | 'rollback',
      name,
    };
  } else invalid();
  if (Object.keys(values).some(key => !allowed.has(key))) invalid();
  return {command, name, values, action, envKey};
}

/** Redact strings before serialization so quotes/backslashes in credentials cannot corrupt JSON. */
export function safeMcpOutput(value: unknown, redact: (text: string) => string): unknown {
  if (typeof value === 'string') return terminalText(redact(value));
  if (Array.isArray(value)) return value.map(item => safeMcpOutput(item, redact));
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [terminalText(redact(key)), safeMcpOutput(entry, redact)]),
    );
  return value;
}

export async function mcpCli(argv: string[], externalController?: AbortController): Promise<void> {
  const parsed = parseMcpCli(argv);
  const controller = externalController ?? new AbortController();
  const epipe = installStdoutEpipeGuard(controller);
  try {
    if (parsed.values.help) {
      if (!epipe.broken) process.stdout.write(MCP_HELP);
      return;
    }
    const {withApplication} = await import('../../app/app-lifecycle');
    await withApplication({controller, destroyStdinOnInterrupt: true}, async (app, signal) => {
      try {
        let value: unknown;
        if (parsed.command === 'list' && !parsed.values.managed) {
          const report = await app.connectMcp(signal);
          writeMcpNotices(report);
          value = {
            ...report,
            ignoredProjectFiles: [
              join(process.cwd(), '.cosmew', 'mcp.json'),
              join(process.cwd(), '.futryn', 'mcp.json'),
              join(process.cwd(), '.mcp.json'),
            ].filter(path => existsSync(path)),
            note: 'Project MCP files are not started.',
          };
        } else if (parsed.command === 'list' || parsed.command === 'get') {
          const snapshot = await app.mcpManager.snapshot();
          value = parsed.command === 'get' ? snapshot.servers.find(server => server.name === parsed.name) : snapshot;
          if (!value) throw new FutrynError('NOT_FOUND');
        } else if (parsed.command === 'import' || parsed.values['from-stdin']) {
          const report = await runMcpImport(
            action => app.mcpManager.perform(action, signal),
            {
              stdin: Boolean(parsed.values['from-stdin']),
              all: parsed.values.all,
              yes: parsed.values.yes,
              source: parsed.values.from,
            },
            line => process.stderr.write(terminalText(app.redactor.text(line)) + '\n'),
          );
          if (report.failures.length) process.exitCode = 1;
          value = report;
        } else if (parsed.command === 'env' && !parsed.action) {
          const server = (await app.mcpManager.snapshot()).servers.find(item => item.name === parsed.name);
          if (!server) throw new FutrynError('NOT_FOUND');
          if (server.transport !== 'stdio') throw new FutrynError('UNSUPPORTED');
          if (parsed.values.secret && parsed.envKey) {
            const secret = await secretInput(parsed.envKey);
            signal.throwIfAborted();
            if (!secret.trim()) invalid();
            app.redactor.register(secret);
            value = await app.mcpManager.perform(
              {type: 'set-env', name: server.name, env: {[parsed.envKey]: ''}, secrets: {[parsed.envKey]: secret}},
              signal,
            );
          } else {
            value = {name: server.name, env: server.env ?? []};
          }
        } else {
          let action = parsed.action;
          const server =
            (action?.type === 'login' && process.stdin.isTTY) || parsed.command === 'credentials'
              ? (await app.mcpManager.snapshot()).servers.find(item => item.name === parsed.name)
              : undefined;
          if (action?.type === 'login' && server?.auth.method === 'github-pat') {
            const bearer = await secretInput('GitHub personal access token');
            signal.throwIfAborted();
            if (!bearer || bearer.length > 8192 || /[\x00-\x20\x7f]/.test(bearer)) invalid();
            app.redactor.register(bearer);
            action = {...action, bearer};
          } else if (parsed.command === 'credentials') {
            if (!server) throw new FutrynError('NOT_FOUND');
            if (server.transport !== 'http') throw new FutrynError('UNSUPPORTED');
            const bearer = parsed.values.clear
              ? null
              : parsed.values['bearer-stdin']
                ? await readSecretStdin()
                : await secretInput();
            signal.throwIfAborted();
            if (bearer !== null) {
              if (!bearer || bearer.length > 8192 || /[\x00-\x20\x7f]/.test(bearer)) invalid();
              app.redactor.register(bearer);
            }
            action = {
              type: 'credentials',
              name: parsed.name!,
              bearer,
              ...(server.endpoint ? {expectedEndpoint: server.endpoint} : {}),
            };
          }
          value = await app.mcpManager.perform(action!, signal);
        }
        if (!epipe.broken) {
          process.stdout.write(
            JSON.stringify(
              safeMcpOutput(value, text => app.redactor.text(text)),
              null,
              parsed.values.json ? 0 : 2,
            ) + '\n',
          );
        }
      } catch (error) {
        if (epipe.broken) return;
        if (signal.aborted) throw new FutrynError('CANCELLED');
        throw error;
      }
    });
  } finally {
    epipe.dispose();
  }
}
