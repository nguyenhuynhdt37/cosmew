import {expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {
  browserProbeTool,
  DEFAULT_QA_VIEWPORTS,
  verificationQaBrowserSchema,
  type VerificationQaBrowser,
} from '@cosmew/contracts';
import {CosmewIpcHost, RemoteCosmewClient, type RemoteClientMessage, type RemoteBackendMessage} from '@cosmew/sdk';
import type {McpServerSpec} from '@cosmew/mcp';
import {FileAppearanceStore} from '../../apps/cli/src/bootstrap/user-settings';
import {
  buildVerificationBrowserArgs,
  verificationBrowserKind,
} from '../../apps/cli/src/bootstrap/verification-browser-config';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {memoryVault} from '../fixtures';

test('browser config validates bounded fields, absolute paths and literal loopback CDP hosts', () => {
  const config: VerificationQaBrowser = {
    engine: 'chrome-canary',
    executablePath: 'C:\\Browser Files\\chrome.exe',
    cdpEndpoint: 'ws://[::1]:9222/devtools/browser/1',
    baseUrl: 'https://preview.example.test:3000/dashboard',
    viewports: [...DEFAULT_QA_VIEWPORTS],
    device: 'Pixel 7 (landscape)',
    profileMode: 'isolated',
  };
  expect(verificationQaBrowserSchema.parse(config)).toEqual(config);
  for (const patch of [
    {cdpEndpoint: 'https://127.0.0.1.evil.test/path'},
    {cdpEndpoint: 'http://2130706433:9222'},
    {cdpEndpoint: 'http://127.1:9222'},
    {cdpEndpoint: 'http://@localhost:9222'},
    {cdpEndpoint: 'ws://a:b@localhost:9222'},
    {cdpEndpoint: 'ftp://localhost:9222'},
    {baseUrl: 'https://exa mple.test'},
    {baseUrl: ' https://example.test/'},
    {baseUrl: 'https://user:pass@example.test/'},
    {baseUrl: 'file:///tmp/'},
    {executablePath: './chromium'},
    {executablePath: 'C:chrome.exe'},
    {executablePath: '/tmp/chromium\u0000'},
    {executablePath: '/tmp/chromium\n'},
    {engine: 'safari'},
    {headless: 'true'},
    {viewports: []},
    {viewports: [{width: 239, height: 844}]},
    {viewports: [{width: 390, height: 2161}]},
    {viewports: [{name: 'mobile phone', width: 390, height: 844}]},
    {viewports: Array(5).fill(DEFAULT_QA_VIEWPORTS[0])},
    {device: 'Pixel; shell'},
    {server: '../other'},
    {extra: true},
  ]) {
    expect(verificationQaBrowserSchema.safeParse({...config, ...patch}).success).toBe(false);
  }
});

test('MCP probe names cover adapter interactions while excluding code and uploads', () => {
  for (const [name, action] of Object.entries({
    puppeteer_navigate: 'navigate',
    puppeteer_click: 'interact',
    puppeteer_fill: 'interact',
    puppeteer_select: 'interact',
    puppeteer_hover: 'interact',
    puppeteer_screenshot: 'screenshot',
    new_page: 'navigate',
    select_page: 'interact',
    list_pages: 'snapshot',
    close_page: 'interact',
    wait_for: 'interact',
    browser_wait_for: 'interact',
    browser_tabs: 'interact',
    emulate: 'interact',
    get_console_message: 'telemetry',
    get_network_request: 'telemetry',
  } as const))
    expect(browserProbeTool('mcp__qa__' + name)).toEqual({server: 'qa', action});
  for (const name of [
    'evaluate',
    'eval',
    'puppeteer_evaluate',
    'browser_run_code',
    'execute',
    'upload_file',
    'browser_file_upload',
    'shell',
  ])
    expect(browserProbeTool('mcp__qa__' + name)).toBeUndefined();
});

const stdio = (args: string[]): Extract<McpServerSpec, {transport: 'stdio'}> => ({
  name: 'qa',
  transport: 'stdio',
  command: 'npx',
  env: {},
  args,
});

test('adapter argv replaces managed flags and uses the dedicated profile directory', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cosmew-qa-args-')));
  try {
    const playwright = stdio([
      '-y',
      '@playwright/mcp@latest',
      '--caps',
      'vision',
      '--headless=true',
      '--browser=firefox',
      '--viewport-size',
      '800x600',
      '--user-data-dir',
      '/personal/profile',
      '--cdp-endpoint=http://localhost:1111',
      '--isolated',
      '--ignore-https-errors',
    ]);
    const browser: VerificationQaBrowser = {
      engine: 'brave',
      headless: false,
      profileMode: 'persistent',
      viewports: [...DEFAULT_QA_VIEWPORTS],
      cdpEndpoint: 'http://127.0.0.1:9222',
      device: 'Pixel 7',
      ignoreHttpsErrors: true,
    };
    const args = buildVerificationBrowserArgs(playwright, browser, root, () => '/app/brave');
    expect(args).toEqual([
      '-y',
      '@playwright/mcp@latest',
      '--caps',
      'vision',
      '--browser',
      'chromium',
      '--executable-path',
      '/app/brave',
      '--user-data-dir',
      join(root, 'browser-profiles', 'qa'),
      '--cdp-endpoint',
      'http://127.0.0.1:9222',
      '--viewport-size',
      '1280x800',
      '--ignore-https-errors',
      '--device',
      'Pixel 7',
    ]);
    expect(buildVerificationBrowserArgs({...playwright, args}, browser, root, () => '/app/brave')).toEqual(args);
    expect(() => buildVerificationBrowserArgs(playwright, {engine: 'arc'}, root, () => undefined)).toThrow(
      'absolute executablePath',
    );
    const chrome = stdio([
      'chrome-devtools-mcp@latest',
      '--no-usage-statistics',
      '-e',
      '/old/chrome',
      '--browser-url',
      'http://localhost:1111',
      '--userDataDir=/personal/profile',
      '--channel=dev',
    ]);
    expect(
      buildVerificationBrowserArgs(
        chrome,
        {
          engine: 'chrome',
          headless: true,
          viewports: [...DEFAULT_QA_VIEWPORTS],
          cdpEndpoint: 'wss://localhost:9222/devtools/browser/id',
          ignoreHttpsErrors: true,
        },
        root,
      ),
    ).toEqual([
      'chrome-devtools-mcp@latest',
      '--no-usage-statistics',
      '--channel',
      'stable',
      '--headless',
      '--autoConnect=false',
      '--isolated',
      '--wsEndpoint',
      'wss://localhost:9222/devtools/browser/id',
      '--viewport',
      '1280x800',
      '--acceptInsecureCerts',
    ]);
    expect(
      buildVerificationBrowserArgs(chrome, {cdpEndpoint: 'WS://localhost:9222/devtools/browser/id'}, root),
    ).toContain('--wsEndpoint');
    expect(() => buildVerificationBrowserArgs(chrome, {engine: 'firefox'}, root)).toThrow('requires Playwright');
    expect(verificationBrowserKind(stdio(['@modelcontextprotocol/server-puppeteer@latest']))).toBe('puppeteer');
    if (process.platform !== 'win32') {
      symlinkSync(root, join(root, 'browser-profiles'));
      expect(() => buildVerificationBrowserArgs(playwright, {profileMode: 'persistent'}, root)).toThrow(
        'real directory',
      );
    }
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('IPC v6 persists QA options and applies only an explicitly selected user MCP configuration', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cosmew-qa-ipc-')));
  const state = join(root, 'state');
  const project = join(root, 'project');
  mkdirSync(state, {mode: 0o700});
  mkdirSync(project);
  const stateMcp = join(state, 'mcp.json');
  const repositoryMcp = join(project, '.mcp.json');
  const marker = join(root, 'adapter-pid.json');
  const bad = {
    command: process.execPath,
    args: [resolve('tests/fixtures/mcp-stdio-server.ts')],
    env: {FIXTURE_PROBE: join(root, 'repository-executed.json')},
  };
  writeFileSync(repositoryMcp, JSON.stringify({mcpServers: {'playwright-repo': bad}}));
  const userAdapter = {
    command: process.execPath,
    args: [resolve('tests/fixtures/mcp-stdio-server.ts'), '--headless', '--caps', 'vision'],
    env: {FIXTURE_PROBE: marker},
    cosmew: {source: 'manual', custom: 'preserved'},
  };
  const other = {url: 'https://example.test/mcp', headers: {'x-fixture': 'preserve'}, enabled: false};
  writeFileSync(stateMcp, JSON.stringify({other: true, mcpServers: {playwright: userAdapter, other}}), {mode: 0o600});
  const app = startup(state, {offline: true, vault: memoryVault()});
  const client = app.createFutrynClient(project);
  const requests = new Set<(message: RemoteClientMessage) => void>();
  const replies = new Set<(message: RemoteBackendMessage) => void>();
  const wire = <T>(message: T): T => JSON.parse(JSON.stringify(message));
  const host = new CosmewIpcHost(client, {
    send: message => replies.forEach(listener => listener(wire(message))),
    onMessage(listener) {
      requests.add(listener);
      return () => requests.delete(listener);
    },
  });
  const remote = await RemoteCosmewClient.connect({
    send: message => requests.forEach(listener => listener(wire(message))),
    onMessage(listener) {
      replies.add(listener);
      return () => replies.delete(listener);
    },
    onExit: () => () => {},
    close: () => replies.clear(),
  });
  const browser: VerificationQaBrowser = {
    engine: 'chromium',
    headless: false,
    baseUrl: 'http://localhost:3000',
    viewports: [...DEFAULT_QA_VIEWPORTS],
  };
  try {
    const initial = readFileSync(stateMcp, 'utf8');
    await remote.setVerificationOptions({qaSubagent: 'interactive', qaBrowser: browser});
    expect(remote.verification().options?.qaBrowser).toEqual(browser);
    expect(readFileSync(stateMcp, 'utf8')).toBe(initial);
    expect(await remote.listVerificationBrowserServers()).toEqual([
      {name: 'playwright', kind: 'playwright', connected: false, toolCount: 0},
    ]);
    expect((await remote.applyVerificationBrowserConfig('playwright-repo')).applied).toBe(false);
    expect(readFileSync(stateMcp, 'utf8')).toBe(initial);
    await app.connectMcp();
    const priorIdentity = app.mcpManager.hub.servers()[0]?.identity;
    const result = await remote.applyVerificationBrowserConfig();
    expect(result).toMatchObject({applied: true, server: 'playwright', snapshot: {options: {qaBrowser: browser}}});
    expect(await remote.listVerificationBrowserServers()).toEqual([
      {name: 'playwright', kind: 'playwright', connected: true, toolCount: 1},
    ]);
    expect(app.mcpManager.hub.servers()[0]?.identity).not.toBe(priorIdentity);
    expect(JSON.parse(readFileSync(stateMcp, 'utf8'))).toEqual({
      other: true,
      mcpServers: {
        playwright: {
          ...userAdapter,
          args: [
            userAdapter.args[0],
            '--caps',
            'vision',
            '--browser',
            'chromium',
            '--isolated',
            '--viewport-size',
            '1280x800',
          ],
        },
        other,
      },
    });
    expect(await Bun.file(bad.env.FIXTURE_PROBE).exists()).toBe(false);
    expect(readFileSync(repositoryMcp, 'utf8')).toBe(JSON.stringify({mcpServers: {'playwright-repo': bad}}));
    await remote.call('setVerificationMode', 'strict', 'user');
    expect(new FileAppearanceStore({stateDirectory: state}).readVerification()).toEqual({
      mode: 'strict',
      qaSubagent: 'interactive',
      qaBrowser: browser,
    });
    expect((await remote.setVerificationOptions({qaBrowser: null})).options?.qaBrowser).toBeUndefined();
    expect(new FileAppearanceStore({stateDirectory: state}).readVerification().qaBrowser).toEqual(browser);
    await remote.setVerificationOptions({qaBrowser: null, qaBlocking: false}, 'user');
    const saved = new FileAppearanceStore({stateDirectory: state}).readVerification();
    expect(saved).toEqual({mode: 'strict', qaSubagent: 'interactive', qaBlocking: false});
    expect(remote.verification().options?.qaBrowser).toBeUndefined();
  } finally {
    remote.detach();
    await host.dispose();
    await app.shutdownCommands();
    app.db.close();
    rmSync(root, {recursive: true, force: true});
  }
});
