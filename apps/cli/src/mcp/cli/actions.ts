import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {FutrynError, type McpManagementAction} from '@cosmew/contracts';
import {terminalText} from '@cosmew/security';
import type {Application} from '../../bootstrap/startup';
import {readSecretStdin, secretInput} from '../../shared/input';
import {writeMcpNotices} from '../user-mcp';
import {runMcpImport} from './import';
import {invalidMcpInput, type ParsedMcpCli} from './parse';

function validateBearerSecret(bearer: string): void {
  if (!bearer || bearer.length > 8192 || /[\x00-\x20\x7f]/.test(bearer)) invalidMcpInput();
}

async function runConnectedList(app: Application, signal: AbortSignal): Promise<unknown> {
  const report = await app.connectMcp(signal);
  writeMcpNotices(report);
  return {
    ...report,
    ignoredProjectFiles: [
      join(process.cwd(), '.cosmew', 'mcp.json'),
      join(process.cwd(), '.futryn', 'mcp.json'),
      join(process.cwd(), '.mcp.json'),
    ].filter(path => existsSync(path)),
    note: 'Project MCP files are not started.',
  };
}

async function runEnvInspectOrSecret(app: Application, parsed: ParsedMcpCli, signal: AbortSignal): Promise<unknown> {
  const server = (await app.mcpManager.snapshot()).servers.find(item => item.name === parsed.name);
  if (!server) throw new FutrynError('NOT_FOUND');
  if (server.transport !== 'stdio') throw new FutrynError('UNSUPPORTED');
  if (!parsed.values.secret || !parsed.envKey) return {name: server.name, env: server.env ?? []};
  const secret = await secretInput(parsed.envKey);
  signal.throwIfAborted();
  if (!secret.trim()) invalidMcpInput();
  app.redactor.register(secret);
  return app.mcpManager.perform(
    {type: 'set-env', name: server.name, env: {[parsed.envKey]: ''}, secrets: {[parsed.envKey]: secret}},
    signal,
  );
}

async function resolveActionWithSecrets(
  app: Application,
  parsed: ParsedMcpCli,
  signal: AbortSignal,
): Promise<McpManagementAction> {
  let action = parsed.action;
  const needsServer = (action?.type === 'login' && process.stdin.isTTY) || parsed.command === 'credentials';
  const server = needsServer
    ? (await app.mcpManager.snapshot()).servers.find(item => item.name === parsed.name)
    : undefined;

  if (action?.type === 'login' && server?.auth.method === 'github-pat') {
    const bearer = await secretInput('GitHub personal access token');
    signal.throwIfAborted();
    validateBearerSecret(bearer);
    app.redactor.register(bearer);
    return {...action, bearer};
  }
  if (parsed.command === 'credentials') {
    if (!server) throw new FutrynError('NOT_FOUND');
    if (server.transport !== 'http') throw new FutrynError('UNSUPPORTED');
    const bearer = parsed.values.clear
      ? null
      : parsed.values['bearer-stdin']
        ? await readSecretStdin()
        : await secretInput();
    signal.throwIfAborted();
    if (bearer !== null) {
      validateBearerSecret(bearer);
      app.redactor.register(bearer);
    }
    return {
      type: 'credentials',
      name: parsed.name!,
      bearer,
      ...(server.endpoint ? {expectedEndpoint: server.endpoint} : {}),
    };
  }
  return action!;
}

/** Dispatches a validated MCP CLI command against the running Application and returns its output payload. */
export async function executeMcpCliCommand(
  app: Application,
  parsed: ParsedMcpCli,
  signal: AbortSignal,
): Promise<unknown> {
  if (parsed.command === 'list' && !parsed.values.managed) return runConnectedList(app, signal);
  if (parsed.command === 'list' || parsed.command === 'get') {
    const snapshot = await app.mcpManager.snapshot();
    const value = parsed.command === 'get' ? snapshot.servers.find(server => server.name === parsed.name) : snapshot;
    if (!value) throw new FutrynError('NOT_FOUND');
    return value;
  }
  if (parsed.command === 'import' || parsed.values['from-stdin']) {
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
    return report;
  }
  if (parsed.command === 'env' && !parsed.action) return runEnvInspectOrSecret(app, parsed, signal);
  const action = await resolveActionWithSecrets(app, parsed, signal);
  return app.mcpManager.perform(action, signal);
}
