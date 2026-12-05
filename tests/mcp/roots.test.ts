import {afterEach, describe, expect, setDefaultTimeout, test} from 'bun:test';
import {chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {McpClient, McpHub, WebSearchClient, type McpRoot, type McpServerSpec} from '@cosmew/mcp';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {memoryVault} from '../fixtures';

setDefaultTimeout(30_000);

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

async function until(check: () => Promise<boolean> | boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await Bun.sleep(20);
  }
  throw new Error('Timed out waiting for condition');
}

function writeStdioRootsServer(dir: string): string {
  const scriptPath = join(dir, 'roots-mcp-server.ts');
  const source = `
import readline from 'node:readline';

let initCapabilities: unknown = null;
let listChangedCount = 0;
let nextRequestId = 1000;
const pending = new Map<number, (result: unknown) => void>();

const rl = readline.createInterface({input: process.stdin, crlfDelay: Infinity});
const send = (msg: unknown) => process.stdout.write(JSON.stringify(msg) + '\\n');

function requestRoots(): Promise<unknown> {
  const id = ++nextRequestId;
  return new Promise(resolve => {
    pending.set(id, resolve);
    send({jsonrpc: '2.0', id, method: 'roots/list'});
  });
}

rl.on('line', line => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (typeof msg.id === 'number' && !msg.method && pending.has(msg.id)) {
    const resolve = pending.get(msg.id)!;
    pending.delete(msg.id);
    resolve(msg.result ?? msg.error);
    return;
  }
  const {id, method, params} = msg;
  if (method === 'initialize') {
    initCapabilities = params?.capabilities ?? {};
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: params?.protocolVersion ?? '2025-03-26',
        capabilities: {tools: {}},
        serverInfo: {name: 'roots-stdio-fixture', version: '1.0.0'},
      },
    });
    return;
  }
  if (method === 'notifications/initialized') return;
  if (method === 'notifications/roots/list_changed') {
    listChangedCount++;
    return;
  }
  if (method === 'tools/list') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        tools: [
          {name: 'read_roots', description: 'Return client capabilities, roots, and notification count', inputSchema: {type: 'object', properties: {}}},
        ],
      },
    });
    return;
  }
  if (method === 'tools/call' && params?.name === 'read_roots') {
    void requestRoots().then(rootsResult => {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                capabilities: initCapabilities,
                listChangedCount,
                rootsResult,
              }),
            },
          ],
        },
      });
    });
    return;
  }
  if (id !== undefined) {
    send({jsonrpc: '2.0', id, error: {code: -32601, message: 'Method not found'}});
  }
});
`;
  writeFileSync(scriptPath, source);
  return scriptPath;
}

describe('MCP roots protocol (roots/list + notifications/roots/list_changed)', () => {
  test('McpClient omits roots capability by default (backward compatible for WebSearchClient)', async () => {
    let seenCapabilities: Record<string, unknown> | undefined;
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(req) {
        if (req.method !== 'POST') return new Response(null, {status: 405});
        const msg = (await req.json()) as {
          id?: number;
          method: string;
          params?: {capabilities?: Record<string, unknown>; protocolVersion?: string};
        };
        if (msg.id === undefined) return new Response(null, {status: 202});
        if (msg.method === 'initialize') {
          seenCapabilities = msg.params?.capabilities;
          return Response.json({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              protocolVersion: msg.params?.protocolVersion ?? '2025-03-26',
              capabilities: {tools: {}},
              serverInfo: {name: 'no-roots-http', version: '1.0.0'},
            },
          });
        }
        return Response.json({jsonrpc: '2.0', id: msg.id, result: {tools: []}});
      },
    });
    cleanups.push(() => server.stop(true));

    const client = new McpClient({
      endpoint: new URL(`http://127.0.0.1:${server.port}/mcp`),
      redact: text => text,
    });
    cleanups.push(() => client.close());
    await client.listTools();
    await client.notifyRootsChanged();
    expect(seenCapabilities).toEqual({});

    // Also verify WebSearchClient itself never advertises roots capability over HTTP.
    let webSearchCaps: Record<string, unknown> | undefined;
    const webSearch = new WebSearchClient({
      keys: {EXA_API_KEY: 'test-exa-key'},
      redact: text => text,
      fetch: Object.assign(
        async (_input: string | URL | Request, init?: RequestInit) => {
          const msg = JSON.parse(String(init?.body ?? '{}')) as {
            id?: number;
            method?: string;
            params?: {capabilities?: Record<string, unknown>; protocolVersion?: string};
          };
          if (msg.id === undefined) return new Response(null, {status: 202});
          if (msg.method === 'initialize') {
            webSearchCaps = msg.params?.capabilities;
            return Response.json({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                protocolVersion: msg.params?.protocolVersion ?? '2025-03-26',
                capabilities: {tools: {}},
                serverInfo: {name: 'exa-mock', version: '1.0.0'},
              },
            });
          }
          return Response.json({
            jsonrpc: '2.0',
            id: msg.id,
            result: {content: [{type: 'text', text: 'URL: https://example.com\nTitle: Example'}]},
          });
        },
        {preconnect: () => {}},
      ) as typeof fetch,
    });
    cleanups.push(() => webSearch.close());
    await webSearch.search('cosmew mcp roots', 1);
    expect(webSearchCaps).toEqual({});
  });

  test('McpHub advertises roots capability, serves roots/list, and sends list_changed on both HTTP and Stdio servers', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cosmew-mcp-roots-'));
    cleanups.push(() => rmSync(dir, {recursive: true, force: true}));
    const scriptPath = writeStdioRootsServer(dir);

    let currentRoots: McpRoot[] = [{uri: 'file:///workspace/one', name: 'one'}];
    let httpCapabilities: Record<string, unknown> | undefined;
    let httpListChangedCount = 0;
    let httpNextId = 500;
    const pendingHttpRoots = new Map<number, (result: unknown) => void>();

    const httpServer = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(req) {
        if (req.method !== 'POST') return new Response(null, {status: 405});
        const msg = (await req.json()) as {
          id?: number;
          method?: string;
          params?: {capabilities?: Record<string, unknown>; protocolVersion?: string; name?: string};
          result?: unknown;
          error?: unknown;
        };
        if (typeof msg.id === 'number' && !msg.method && pendingHttpRoots.has(msg.id)) {
          const resolve = pendingHttpRoots.get(msg.id)!;
          pendingHttpRoots.delete(msg.id);
          resolve(msg.result ?? msg.error);
          return new Response(null, {status: 202});
        }
        if (msg.id === undefined) {
          if (msg.method === 'notifications/roots/list_changed') httpListChangedCount++;
          return new Response(null, {status: 202});
        }
        if (msg.method === 'initialize') {
          httpCapabilities = msg.params?.capabilities;
          return Response.json(
            {
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                protocolVersion: msg.params?.protocolVersion ?? '2025-03-26',
                capabilities: {tools: {}},
                serverInfo: {name: 'roots-http-fixture', version: '1.0.0'},
              },
            },
            {headers: {'mcp-session-id': 'roots-http-session'}},
          );
        }
        if (msg.method === 'tools/list') {
          return Response.json({
            jsonrpc: '2.0',
            id: msg.id,
            result: {tools: [{name: 'read_roots', inputSchema: {type: 'object', properties: {}}}]},
          });
        }
        if (msg.method === 'tools/call' && msg.params?.name === 'read_roots') {
          const rootsReqId = ++httpNextId;
          const rootsPromise = new Promise<unknown>(resolve => pendingHttpRoots.set(rootsReqId, resolve));
          const encoder = new TextEncoder();
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                encoder.encode(
                  `event: message\ndata: ${JSON.stringify({jsonrpc: '2.0', id: rootsReqId, method: 'roots/list'})}\n\n`,
                ),
              );
              void rootsPromise.then(rootsResult => {
                controller.enqueue(
                  encoder.encode(
                    `event: message\ndata: ${JSON.stringify({
                      jsonrpc: '2.0',
                      id: msg.id,
                      result: {
                        content: [
                          {
                            type: 'text',
                            text: JSON.stringify({
                              capabilities: httpCapabilities,
                              listChangedCount: httpListChangedCount,
                              rootsResult,
                            }),
                          },
                        ],
                      },
                    })}\n\n`,
                  ),
                );
                controller.close();
              });
            },
          });
          return new Response(stream, {
            status: 200,
            headers: {'content-type': 'text/event-stream'},
          });
        }
        return Response.json({jsonrpc: '2.0', id: msg.id, error: {code: -32601, message: 'Method not found'}});
      },
    });
    cleanups.push(() => httpServer.stop(true));

    const specs: McpServerSpec[] = [
      {name: 'stdio_srv', transport: 'stdio', command: process.execPath, args: [scriptPath], env: {}},
      {name: 'http_srv', transport: 'http', url: `http://127.0.0.1:${httpServer.port}/mcp`, headers: {}},
    ];
    const hub = new McpHub(specs, {
      configPath: join(dir, 'mcp.json'),
      redact: text => text,
      roots: () => currentRoots,
    });
    cleanups.push(() => hub.close());

    const snap = await hub.connect();
    expect(snap.servers.every(s => s.state === 'connected')).toBe(true);

    const stdioBefore = JSON.parse((await hub.call('mcp__stdio_srv__read_roots', {})) as string);
    const httpBefore = JSON.parse((await hub.call('mcp__http_srv__read_roots', {})) as string);
    expect(stdioBefore.capabilities).toEqual({roots: {listChanged: true}});
    expect(httpBefore.capabilities).toEqual({roots: {listChanged: true}});
    expect(stdioBefore.rootsResult).toEqual({roots: currentRoots});
    expect(httpBefore.rootsResult).toEqual({roots: currentRoots});

    currentRoots = [
      {uri: 'file:///workspace/one', name: 'one'},
      {uri: 'file:///workspace/two', name: 'two'},
    ];
    await hub.notifyRootsChanged();

    await until(async () => {
      const stdioAfter = JSON.parse((await hub.call('mcp__stdio_srv__read_roots', {})) as string);
      const httpAfter = JSON.parse((await hub.call('mcp__http_srv__read_roots', {})) as string);
      return (
        stdioAfter.listChangedCount >= 1 &&
        httpAfter.listChangedCount >= 1 &&
        stdioAfter.rootsResult.roots.length === 2 &&
        httpAfter.rootsResult.roots.length === 2
      );
    });

    const stdioAfter = JSON.parse((await hub.call('mcp__stdio_srv__read_roots', {})) as string);
    const httpAfter = JSON.parse((await hub.call('mcp__http_srv__read_roots', {})) as string);
    expect(stdioAfter.rootsResult).toEqual({roots: currentRoots});
    expect(httpAfter.rootsResult).toEqual({roots: currentRoots});
  });

  test('startup filters untrusted repo directories, .git, state dir, and ~/.ssh, and notifies on trusted /add-dir & settings approval', async () => {
    const baseDir = mkdtempSync(join(tmpdir(), 'cosmew-startup-roots-'));
    const fakeHome = join(baseDir, 'home');
    const stateDir = join(fakeHome, '.cosmew');
    const sshDir = join(fakeHome, '.ssh');
    const workspace = join(baseDir, 'workspace');
    const untrustedRepoDir = join(baseDir, 'untrusted-repo-dir');
    const trustedRepoDir = join(baseDir, 'trusted-repo-dir');
    const addDirExtra = join(baseDir, 'manual-extra');
    const sshSymlink = join(workspace, 'ssh-link');

    mkdirSync(stateDir, {recursive: true, mode: 0o700});
    chmodSync(stateDir, 0o700);
    mkdirSync(sshDir, {recursive: true});
    mkdirSync(join(workspace, '.git'), {recursive: true});
    mkdirSync(join(workspace, '.cosmew'), {recursive: true});
    mkdirSync(untrustedRepoDir, {recursive: true});
    mkdirSync(trustedRepoDir, {recursive: true});
    mkdirSync(addDirExtra, {recursive: true});
    symlinkSync(sshDir, sshSymlink);

    const prevHome = process.env.HOME;
    process.env.HOME = fakeHome;
    cleanups.push(() => {
      if (prevHome === undefined) delete process.env.HOME;
      else process.env.HOME = prevHome;
      rmSync(baseDir, {recursive: true, force: true});
    });

    // Write untrusted project settings containing valid, sensitive, missing, and non-directory entries.
    const missingDir = join(baseDir, 'does-not-exist');
    const regularFile = join(baseDir, 'not-a-dir.txt');
    writeFileSync(regularFile, 'plain file');
    const projectSettingsPath = join(workspace, '.cosmew', 'settings.json');
    writeFileSync(
      projectSettingsPath,
      JSON.stringify({
        permissions: {
          additionalDirectories: [untrustedRepoDir, sshDir, stateDir, join(workspace, '.git'), missingDir, regularFile],
        },
      }),
    );

    const scriptPath = writeStdioRootsServer(baseDir);
    const app = startup(stateDir, {vault: memoryVault(), skillsHome: fakeHome, memoriesHome: fakeHome});
    cleanups.push(async () => {
      await app.shutdownCommands();
      app.db.close();
    });

    const client = app.createFutrynClient(workspace);
    await client.manageMcp({
      type: 'add',
      name: 'roots_probe',
      config: {transport: 'stdio', command: process.execPath, args: [scriptPath]},
    });

    const canonicalWorkspaceUri = pathToFileURL(realpathSync.native(workspace)).href;
    const canonicalAddDirUri = pathToFileURL(realpathSync.native(addDirExtra)).href;
    const canonicalUntrustedRepoUri = pathToFileURL(realpathSync.native(untrustedRepoDir)).href;
    const canonicalSshUri = pathToFileURL(realpathSync.native(sshDir)).href;
    const canonicalStateUri = pathToFileURL(realpathSync.native(stateDir)).href;
    const canonicalGitUri = pathToFileURL(realpathSync.native(join(workspace, '.git'))).href;

    const readProbe = async () => {
      const raw = await app.mcpManager.hub.call('mcp__roots_probe__read_roots', {});
      return JSON.parse(raw as string) as {
        capabilities: Record<string, unknown>;
        listChangedCount: number;
        rootsResult: {roots: McpRoot[]};
      };
    };

    const initial = await readProbe();
    expect(initial.capabilities).toMatchObject({roots: {listChanged: true}});
    expect(initial.rootsResult.roots.map(r => r.uri)).toEqual([canonicalWorkspaceUri]);

    // Even if a symlink pointing to ~/.ssh is added via /add-dir, sensitive filtering excludes it.
    client.addAdditionalDirectory(sshSymlink);
    expect(() => client.addAdditionalDirectory(join(workspace, '.git'))).toThrow();
    expect(() => client.addAdditionalDirectory(stateDir)).toThrow();
    const afterSensitiveAttempt = await readProbe();
    expect(afterSensitiveAttempt.rootsResult.roots.map(r => r.uri)).toEqual([canonicalWorkspaceUri]);
    expect(afterSensitiveAttempt.rootsResult.roots.map(r => r.uri)).not.toContain(canonicalSshUri);

    // Adding a safe directory via /add-dir emits notifications/roots/list_changed and exposes it.
    client.addAdditionalDirectory(addDirExtra);
    await until(async () => {
      const snap = await readProbe();
      return snap.listChangedCount >= 1 && snap.rootsResult.roots.some(r => r.uri === canonicalAddDirUri);
    });
    const afterAddDir = await readProbe();
    expect(afterAddDir.rootsResult.roots.map(r => r.uri)).toEqual([canonicalWorkspaceUri, canonicalAddDirUri]);

    // Approving project settings trusts untrustedRepoDir, while still blocking ~/.ssh, stateDir, and .git.
    const countBeforeTrust = afterAddDir.listChangedCount;
    const canonicalProjectSettingsPath = realpathSync.native(projectSettingsPath);
    client.approvePendingSettings(canonicalProjectSettingsPath, true);
    await until(async () => {
      const snap = await readProbe();
      return (
        snap.listChangedCount > countBeforeTrust &&
        snap.rootsResult.roots.some(r => r.uri === canonicalUntrustedRepoUri)
      );
    });
    const afterTrust = await readProbe();
    const finalUris = afterTrust.rootsResult.roots.map(r => r.uri);
    expect(finalUris).toContain(canonicalWorkspaceUri);
    expect(finalUris).toContain(canonicalAddDirUri);
    expect(finalUris).toContain(canonicalUntrustedRepoUri);
    expect(finalUris).not.toContain(canonicalSshUri);
    expect(finalUris).not.toContain(canonicalStateUri);
    expect(finalUris).not.toContain(canonicalGitUri);
    expect(finalUris).not.toContain(pathToFileURL(regularFile).href);

    // Revoking trust (or mutating settings hash) drops untrustedRepoDir and emits list_changed.
    const countBeforeRevoke = afterTrust.listChangedCount;
    app.settings.update(s => {
      delete s.trustedProjectSettings;
    });
    expect(client.permissionSettings().additionalDirectories).not.toContain(untrustedRepoDir);
    await until(async () => {
      const snap = await readProbe();
      return (
        snap.listChangedCount > countBeforeRevoke &&
        !snap.rootsResult.roots.some(r => r.uri === canonicalUntrustedRepoUri)
      );
    });
    const afterRevoke = await readProbe();
    expect(afterRevoke.rootsResult.roots.map(r => r.uri)).toEqual([canonicalWorkspaceUri, canonicalAddDirUri]);
  });
});
