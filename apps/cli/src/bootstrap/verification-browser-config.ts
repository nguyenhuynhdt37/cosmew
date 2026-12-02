import {existsSync, lstatSync, realpathSync} from 'node:fs';
import {homedir} from 'node:os';
import {join, win32} from 'node:path';
import {
  browserProbeTool,
  validMcpServerName,
  verificationQaBrowserSchema,
  type VerificationBrowserConfigResult,
  type VerificationBrowserServer,
  type VerificationQaBrowser,
} from '@cosmew/contracts';
import type {McpServerSpec} from '@cosmew/mcp';
import type {McpManager} from './mcp-manager';

type BrowserKind = VerificationBrowserServer['kind'];
type ApplyResult = Omit<VerificationBrowserConfigResult, 'snapshot'>;

export function verificationBrowserKind(spec: McpServerSpec): BrowserKind {
  const labels = spec.transport === 'stdio' ? [spec.command, ...spec.args, spec.name] : [spec.url, spec.name];
  for (const label of labels) {
    if (label.startsWith('-')) continue;
    if (/(?:^|[/\\])(?:playwright(?:-mcp)?|@playwright\/mcp)(?:@[^/\\]+|\.cmd|\.js|\.exe)?(?:$|[/?#])/i.test(label))
      return 'playwright';
    if (/(?:^|[/\\])chrome-devtools(?:-mcp)?(?:@[^/\\]+|\.cmd|\.js|\.exe)?(?:$|[/?#])/i.test(label))
      return 'chrome-devtools';
    if (
      /(?:^|[/\\])(?:mcp-server-puppeteer|server-puppeteer|puppeteer(?:-mcp)?)(?:@[^/\\]+|\.cmd|\.js|\.exe)?(?:$|[/?#])/i.test(
        label,
      )
    )
      return 'puppeteer';
  }
  return 'other';
}

export function listVerificationBrowserServers(manager: McpManager): VerificationBrowserServer[] {
  const tools = manager.hub.tools();
  const live = manager.hub.snapshot().servers;
  return manager.userSpecs().flatMap(spec => {
    const kind = verificationBrowserKind(spec);
    const browserTools = tools.filter(tool => browserProbeTool(tool.name)?.server === spec.name);
    if (kind === 'other' && !browserTools.length) return [];
    const observed = live.find(server => server.name === spec.name);
    return [
      {
        name: spec.name,
        kind,
        connected: spec.enabled !== false && observed?.state === 'connected',
        toolCount: spec.enabled === false ? 0 : (observed?.tools ?? 0),
      },
    ];
  });
}

export function installedBrowserExecutable(engine: 'brave' | 'arc'): string | undefined {
  const home = homedir();
  const local = process.env.LOCALAPPDATA ?? win32.join(home, 'AppData', 'Local');
  const programs = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], local].filter(
    (directory): directory is string => !!directory && win32.isAbsolute(directory),
  );
  const candidates =
    process.platform === 'darwin'
      ? ['/Applications', join(home, 'Applications')].map(directory =>
          join(
            directory,
            engine === 'brave' ? 'Brave Browser.app/Contents/MacOS/Brave Browser' : 'Arc.app/Contents/MacOS/Arc',
          ),
        )
      : process.platform === 'win32'
        ? engine === 'brave'
          ? programs.map(directory =>
              win32.join(directory, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
            )
          : [win32.join(local, 'Microsoft', 'WindowsApps', 'Arc.exe'), win32.join(local, 'Programs', 'Arc', 'Arc.exe')]
        : process.platform === 'linux'
          ? engine === 'brave'
            ? [
                '/usr/bin/brave-browser',
                '/usr/bin/brave',
                '/opt/brave.com/brave/brave-browser',
                '/snap/bin/brave',
                '/usr/local/bin/brave-browser',
              ]
            : ['/usr/bin/arc-browser', '/opt/arc/arc', '/usr/local/bin/arc-browser']
          : [];
  return candidates.find(path => existsSync(path));
}

const PLAYWRIGHT_VALUES = new Set([
  '--browser',
  '--executable-path',
  '--user-data-dir',
  '--cdp-endpoint',
  '--viewport-size',
  '--device',
  '--endpoint',
]);
const PLAYWRIGHT_SWITCHES = new Set(['--headless', '--isolated', '--ignore-https-errors', '--extension']);
const CHROME_VALUES = new Set([
  '--channel',
  '--executablePath',
  '--executable-path',
  '-e',
  '--userDataDir',
  '--user-data-dir',
  '--browserUrl',
  '--browser-url',
  '-u',
  '--wsEndpoint',
  '--ws-endpoint',
  '-w',
  '--viewport',
]);
const CHROME_SWITCHES = new Set([
  '--headless',
  '--isolated',
  '--acceptInsecureCerts',
  '--accept-insecure-certs',
  '--autoConnect',
  '--auto-connect',
]);

function withoutManagedFlags(
  args: readonly string[],
  values: ReadonlySet<string>,
  switches: ReadonlySet<string>,
): string[] {
  const next: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    const key = arg.split('=', 1)[0]!;
    const flag = key.replace(/^--no-/, '--');
    if (!values.has(key) && !switches.has(flag)) {
      next.push(arg);
      continue;
    }
    const following = args[index + 1];
    if (
      arg === key &&
      following !== undefined &&
      ((values.has(key) && !following.startsWith('-')) || (switches.has(flag) && /^(?:true|false)$/.test(following)))
    )
      index++;
  }
  return next;
}

function managedProfile(stateDirectory: string, server: string): string {
  const root = join(realpathSync(stateDirectory), 'browser-profiles');
  const profile = join(root, server);
  for (const directory of [root, profile]) {
    const entry = lstatSync(directory, {throwIfNoEntry: false});
    if (entry && (!entry.isDirectory() || entry.isSymbolicLink()))
      throw new Error('The Cosmew browser profile path must be a real directory.');
  }
  return profile;
}

export function buildVerificationBrowserArgs(
  spec: Extract<McpServerSpec, {transport: 'stdio'}>,
  raw: VerificationQaBrowser,
  stateDirectory: string,
  findExecutable = installedBrowserExecutable,
): string[] {
  const config = verificationQaBrowserSchema.parse(raw);
  const {engine = 'auto', cdpEndpoint, profileMode = 'isolated', headless, ignoreHttpsErrors, device} = config;
  if (!validMcpServerName(spec.name)) throw new Error('Invalid browser MCP server name.');
  const kind = verificationBrowserKind(spec);
  if (kind !== 'playwright' && kind !== 'chrome-devtools')
    throw new Error('This server does not support Cosmew-managed launch flags. Configure its launch settings in MCP.');
  if (spec.args.some(arg => /^--(?:config|watchConfig|watch-config)(?:=|$)/.test(arg)))
    throw new Error('Remove the browser adapter configuration-file flags before applying launch settings.');
  if (
    kind === 'playwright' &&
    ['EXTENSION', 'ENDPOINT', 'CDP_ENDPOINT', 'CONFIG', 'USER_DATA_DIR', 'ISOLATED'].some(
      suffix =>
        Object.hasOwn(spec.env, 'PLAYWRIGHT_MCP_' + suffix) || Object.hasOwn(process.env, 'PLAYWRIGHT_MCP_' + suffix),
    )
  )
    throw new Error(
      'Remove Playwright MCP connection and profile environment overrides before applying launch settings.',
    );
  const executable =
    config.executablePath ?? (engine === 'brave' || engine === 'arc' ? findExecutable(engine) : undefined);
  if ((engine === 'brave' || engine === 'arc') && !executable)
    throw new Error(`Browser ${engine} was not found. Set an absolute executablePath.`);
  if (cdpEndpoint && (engine === 'firefox' || engine === 'webkit'))
    throw new Error('A CDP endpoint requires a Chromium-family browser.');
  const viewport = config.viewports?.[0];
  const size = viewport && `${viewport.width}x${viewport.height}`;
  const profile = profileMode === 'persistent' ? managedProfile(stateDirectory, spec.name) : undefined;
  if (kind === 'playwright') {
    const args = withoutManagedFlags(spec.args, PLAYWRIGHT_VALUES, PLAYWRIGHT_SWITCHES);
    // A custom executable from the Chromium family uses Playwright's Chromium launcher.
    const browser = engine === 'brave' || engine === 'arc' ? 'chromium' : engine;
    if (browser !== 'auto') args.push('--browser', browser);
    if (executable) args.push('--executable-path', executable);
    if (headless) args.push('--headless');
    args.push(...(profile ? ['--user-data-dir', profile] : ['--isolated']));
    if (cdpEndpoint) args.push('--cdp-endpoint', cdpEndpoint);
    if (size) args.push('--viewport-size', size);
    if (ignoreHttpsErrors) args.push('--ignore-https-errors');
    if (device) args.push('--device', device);
    return args;
  }
  if (engine === 'firefox' || engine === 'webkit' || (engine === 'msedge' && !executable))
    throw new Error('This engine requires Playwright MCP or a compatible Chromium executable.');
  if (device) throw new Error('Device presets require Playwright MCP. Chrome DevTools supports explicit viewports.');
  if (
    spec.args.some(
      arg =>
        /(?:^|[=\s])--(?:user-data-dir|profile-directory)(?:[=\s]|$)/i.test(arg) && !arg.startsWith('--user-data-dir'),
    )
  )
    throw new Error('Remove nested Chrome profile flags before applying launch settings.');
  const args = withoutManagedFlags(spec.args, CHROME_VALUES, CHROME_SWITCHES);
  const channel = {chrome: 'stable', 'chrome-beta': 'beta', 'chrome-canary': 'canary'} as const;
  if (!executable && (engine === 'chrome' || engine === 'chrome-beta' || engine === 'chrome-canary'))
    args.push('--channel', channel[engine]);
  if (executable) args.push('--executablePath', executable);
  if (headless) args.push('--headless');
  args.push('--autoConnect=false', ...(profile ? ['--userDataDir', profile] : ['--isolated']));
  if (cdpEndpoint) args.push(/^wss?:/i.test(cdpEndpoint) ? '--wsEndpoint' : '--browserUrl', cdpEndpoint);
  if (size) args.push('--viewport', size);
  if (ignoreHttpsErrors) args.push('--acceptInsecureCerts');
  return args;
}

export async function applyVerificationBrowserConfig(
  manager: McpManager,
  stateDirectory: string,
  raw: VerificationQaBrowser,
  overrideServer?: string,
): Promise<ApplyResult> {
  const parsed = verificationQaBrowserSchema.safeParse(raw);
  if (!parsed.success) return {applied: false, message: 'Invalid QA browser configuration.'};
  const requested = overrideServer ?? parsed.data.server;
  if (requested !== undefined && !validMcpServerName(requested))
    return {applied: false, message: 'Invalid browser MCP server name.'};
  const specs = manager.userSpecs();
  const candidates = listVerificationBrowserServers(manager)
    .filter(server => ['playwright', 'chrome-devtools'].includes(server.kind))
    .filter(server =>
      specs.some(spec => spec.name === server.name && spec.transport === 'stdio' && spec.enabled !== false),
    );
  const server =
    requested && requested !== 'auto' ? requested : (candidates.find(item => item.connected) ?? candidates[0])?.name;
  if (!server)
    return {
      applied: false,
      message: 'Configure an enabled Playwright or Chrome DevTools stdio server in user MCP settings.',
    };
  const spec = specs.find(value => value.name === server);
  if (spec?.transport !== 'stdio' || spec.enabled === false)
    return {applied: false, server, message: 'Select an enabled stdio server from user MCP settings.'};
  let args: string[];
  try {
    args = buildVerificationBrowserArgs(spec, parsed.data, stateDirectory);
  } catch (error) {
    return {
      applied: false,
      server,
      message: error instanceof Error ? error.message : 'Could not prepare browser launch settings.',
    };
  }
  const connected = await manager.updateUserStdioArgs(spec, args);
  return {
    applied: true,
    server,
    message: connected
      ? 'Browser launch settings saved and the MCP server reconnected.'
      : 'Browser launch settings saved. The MCP server could not connect. See /mcp for its status.',
  };
}
