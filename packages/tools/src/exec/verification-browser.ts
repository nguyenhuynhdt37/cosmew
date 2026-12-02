import {browserProbeTool, type VerificationProbe} from '@cosmew/contracts';
import {isSensitiveConfigKey} from '@cosmew/security';
import type {ToolDispatcherOptions, ToolOutput} from '../context';
import {probeDigest, probeText, redactVerificationTaskLogs} from '../handlers/verification-probes';
import {negativeLayoutDetail, parseDomLayoutIssues} from './visual-inspect';

type BrowserProbe = Extract<VerificationProbe, {kind: 'browser'}>;
type BrowserObservation = BrowserProbe['observation'];
type FailedRequest = NonNullable<BrowserObservation['failedRequests']>[number];
type LayoutIssue = NonNullable<BrowserObservation['layoutIssues']>[number];
type Redact = (text: string) => string;

function pageURL(raw: unknown): URL | undefined {
  if (typeof raw !== 'string' || raw.length > 2048 || /[\s\\]/.test(raw)) return;
  try {
    const url = new URL(raw);
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && url.href.length <= 2048)
      return url;
  } catch {
    // An absent or malformed URL cannot establish page provenance.
  }
}

function safePageURL(raw: unknown, redact: Redact): URL | undefined {
  const url = pageURL(raw);
  if (url && redact(url.href) === url.href) return url;
}

const PAGE_ERROR =
  /\b(?:Uncaught(?: \(in promise\))?(?: \w*Error)?\s*:|Unhandled\s*Promise\s*Rejection|Hydration failed|Minified React error)/i;
const CONSOLE_ERROR =
  /\[(?:error|err|severe)\]|\bconsole\.error\b|^(?:-\s+)?(?:\w*Error):|Failed to load resource|\bReact (?:warning|error)\b|\bWarning: (?:React\b|Each child|Failed prop type|Cannot update a component|Invalid hook call)/i;
const NETWORK_ERROR = /\b(?:net::)?(?:ERR_[A-Z][A-Z0-9_]*|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND)\b/i;
const HTTP_FAILURE =
  /(?:\[(?:(?:failed|success)\s*-\s*)?|\bstatus(?:\s+code)?(?:\s+of|\s*[:=])\s*(?:\[(?:failed\s*-\s*)?)?|\bHTTP(?:\/\d+(?:\.\d+)?)?\s+)([45]\d\d)\b/i;
const HTTP_URL = /https?:\/\/[^\s<>"'`]+/gi;
const SNAPSHOT_SECTION = /^#{2,3}[ \t]+(?:(?:latest )?(?:page )?snapshot|ran playwright code)\s*$/i;
// Playwright also lists the snapshot as the final item of its page state.
const SNAPSHOT_ITEM = /^[ \t]*-[ \t]+Page Snapshot:?[ \t]*$/i;
const REPORT_HEADING = /^#{2,3}[ \t]+\S/;
const METHOD = '(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS|CONNECT|TRACE)';
const REQUEST_METHOD = new RegExp('(?:^|\\s)\\[?' + METHOD + '\\]?(?=\\s|$)', 'i');
const LAYOUT_KIND = /^(?:horizontal_overflow|overlap|clipped_text|broken_image|empty_container)$/;
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
const WILDCARD = new Set(['0.0.0.0', '[::]']);
// Inputs are parsed before they are bounded, so long snapshots cannot push metadata out of view.
const REPORT_INPUT_BYTES = 256 * 1024;
const REPORT_BYTES = 64 * 1024;
const EXCERPT_BYTES = 24000;
const MAX_PREVIOUS_IMAGE = 1024 * 1024;

// Playwright reports a page heading and Chrome DevTools reports the selected page. Keep
// snapshot text and generated code out of the metadata from which we read URLs and errors.
// Snapshot text is untrusted page content. A fence line in it can close the fence early, so a
// snapshot section ends only at a report heading outside its fences, or at the end of the text.
export function browserReport(raw: string) {
  const lines: string[] = [];
  let section = false;
  let fence: string | undefined;
  for (const line of raw.split('\n')) {
    if (fence) {
      if (line.trim() === fence) fence = undefined;
      continue;
    }
    if (REPORT_HEADING.test(line)) section = SNAPSHOT_SECTION.test(line);
    else if (!section && SNAPSHOT_ITEM.test(line)) section = true;
    if (section) fence = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    else lines.push(line);
  }
  return lines.join('\n');
}

function reportedPage(report: string): string | undefined {
  const urls = new Set([
    ...Array.from(report.matchAll(/^[ \t]*(?:- )?Page URL: (\S+)[ \t]*$/gim), match => match[1]!),
    ...Array.from(report.matchAll(/^[ \t]*\d+: (https?:\/\/\S+) \[selected\][ \t]*$/gm), match => match[1]!),
  ]);
  if (urls.size) return urls.size === 1 ? urls.values().next().value : '';
}

function decodeParam(value: string) {
  try {
    return decodeURIComponent(value.replaceAll('+', ' '));
  } catch {
    return value;
  }
}

const isSensitiveUrlParamKey = (key: string) => isSensitiveConfigKey(key) || key.toLowerCase() === 'code';

// Masks each sensitive `key=value` pair and keeps the encoding of the others. Undefined means unchanged.
function redactParams(query: string, redact: Redact): string | undefined {
  let changed = false;
  const pairs = query.split('&').map(pair => {
    const split = pair.indexOf('=');
    const key = split < 0 ? pair : pair.slice(0, split);
    const decoded = decodeParam(key);
    if (redact(decoded) !== decoded) {
      changed = true;
      return '[REDACTED]';
    }
    const value = split < 0 ? undefined : decodeParam(pair.slice(split + 1));
    if (value === undefined || !(isSensitiveUrlParamKey(decoded) || redact(value) !== value)) return pair;
    changed = true;
    return key + '=[REDACTED]';
  });
  return changed ? pairs.join('&') : undefined;
}

/** Masks URL credentials, plus sensitive query parameters, including those of SPA hash routes. */
export function browserRedactor(redact: Redact): Redact {
  return text =>
    redact(text).replace(HTTP_URL, raw => {
      if (!/[?#@]/.test(raw) || !URL.canParse(raw)) return raw;
      const url = new URL(raw);
      const credentials = !!(url.username || url.password);
      let changed = credentials;
      url.username = url.password = '';
      const search = url.search ? redactParams(url.search.slice(1), redact) : undefined;
      if (search !== undefined) {
        url.search = '?' + search;
        changed = true;
      }
      // `#/route?token=…` (SPA routers) or `#access_token=…` (OAuth implicit flow).
      const hash = url.hash.slice(1);
      const query = hash.indexOf('?');
      const route = query >= 0 ? hash.slice(0, query + 1) : hash.includes('=') ? '' : hash;
      const fragment = route === hash ? undefined : redactParams(hash.slice(route.length), redact);
      if (fragment !== undefined) {
        url.hash = route + fragment;
        changed = true;
      }
      if (!changed) return raw;
      return credentials ? url.href.replace(/^(https?:\/\/)/i, '$1[REDACTED]@') : url.href;
    });
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
}

function browserTelemetry(report: string, action: BrowserObservation['action'], tool: string, redact: Redact) {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const failedRequests: FailedRequest[] = [];
  const layoutIssues: LayoutIssue[] = [];
  const add = <T>(items: T[], value: T, limit: number) => {
    if (items.length < limit && !items.some(item => JSON.stringify(item) === JSON.stringify(value))) items.push(value);
  };
  const consoleLine = (line: string, type?: string) => {
    const message = probeText(redact, line.trim(), 240);
    if (!message) return;
    if (type === 'pageerror' || type === 'page_error' || PAGE_ERROR.test(line)) add(pageErrors, message, 8);
    else if (type === 'error' || type === 'severe' || CONSOLE_ERROR.test(line)) add(consoleErrors, message, 12);
  };
  const request = (raw: unknown, method: unknown, status: unknown, error: unknown) => {
    const url = pageURL(raw);
    const code = typeof status === 'number' || typeof status === 'string' ? Number(status) : NaN;
    const failed = Number.isInteger(code) && code >= 400 && code < 600;
    if (!url || (!failed && (typeof error !== 'string' || !error.trim()))) return;
    // Query strings and fragments do not identify the request origin and may contain credentials.
    url.search = '';
    url.hash = '';
    const target: FailedRequest = {
      url: probeText(redact, url.href, 512),
      ...(typeof method === 'string' && /^[A-Za-z]{1,16}$/.test(method) ? {method: method.toUpperCase()} : {}),
      ...(failed ? {status: code} : {}),
      ...(typeof error === 'string' && error ? {error: probeText(redact, error, 160)} : {}),
    };
    // Retain actionable failures when a response also lists many routine 4xx requests.
    if (
      failedRequests.length === 12 &&
      ((target.status ?? 0) >= 500 || target.error) &&
      !failedRequests.some(entry => JSON.stringify(entry) === JSON.stringify(target))
    ) {
      const clientError = failedRequests.findLastIndex(entry => (entry.status ?? 0) < 500 && !entry.error);
      if (clientError >= 0) failedRequests.splice(clientError, 1);
    }
    add(failedRequests, target, 12);
  };
  const layout = (kind: unknown, detail: unknown, viewport: unknown) => {
    if (typeof kind !== 'string' || !LAYOUT_KIND.test(kind) || typeof detail !== 'string') return;
    if (negativeLayoutDetail(detail)) return;
    add(
      layoutIssues,
      {
        kind: kind as LayoutIssue['kind'],
        detail: probeText(redact, detail, 240),
        ...(typeof viewport === 'string' ? {viewport: probeText(redact, viewport, 32)} : {}),
      },
      12,
    );
  };

  const structured = (value: unknown, field = '', depth = 0): void => {
    if (depth > 5) return;
    if (Array.isArray(value)) {
      for (const item of value.slice(0, 64)) structured(item, field, depth + 1);
      return;
    }
    if (typeof value === 'string') {
      if (field === 'pageErrors' || field === 'consoleErrors')
        consoleLine(value, field === 'pageErrors' ? 'pageerror' : 'error');
      return;
    }
    const entry = record(value);
    if (!entry) return;
    const {kind, detail, viewport, url, method, requestMethod, error, errorText, status, statusCode} = entry;
    layout(kind, detail, viewport);
    const requested = record(entry.request);
    request(
      url ?? requested?.url,
      method ?? requestMethod ?? requested?.method,
      status ?? statusCode ?? record(entry.response)?.status,
      error ?? errorText ?? record(entry.failure)?.errorText,
    );
    const message = entry.message ?? entry.text;
    const level = entry.level ?? entry.type;
    if (typeof message === 'string')
      consoleLine(
        message,
        field === 'pageErrors'
          ? 'pageerror'
          : field === 'consoleErrors'
            ? 'error'
            : typeof level === 'string'
              ? level.toLowerCase()
              : undefined,
      );
    for (const key of [
      'result',
      'data',
      'messages',
      'entries',
      'events',
      'consoleErrors',
      'pageErrors',
      'requests',
      'networkRequests',
      'failedRequests',
      'request',
      'layoutIssues',
    ]) {
      if (Object.hasOwn(entry, key)) structured(entry[key], key, depth + 1);
    }
  };

  // MCP structuredContent can follow a human-readable report as a separate JSON document.
  const parseJSON = (candidate: string) => {
    if (!/^[\[{]/.test(candidate)) return false;
    try {
      structured(JSON.parse(candidate));
      return true;
    } catch {
      return false;
    }
  };
  if (!parseJSON(report.trim())) {
    let section = action === 'telemetry' && tool.includes('network_request') ? 'network' : '';
    let requestURL: string | undefined;
    let requestMethod: string | undefined;
    let message: string | undefined;
    let messageType: string | undefined;
    const flushMessage = () => {
      if (message) consoleLine(message, messageType);
      message = messageType = undefined;
    };
    const textReport = report.replace(/^```json[ \t]*\n([\s\S]*?)^```[ \t]*$/gim, (block, json: string) =>
      parseJSON(json.trim()) ? '' : block,
    );
    for (const rawLine of textReport.split('\n')) {
      const line = rawLine.trim();
      if (parseJSON(line)) continue;
      const heading = /^#{2,3}\s+(.*)/.exec(line)?.[1];
      if (heading) flushMessage();
      if (heading && /^(?:network|requests?\b)/i.test(heading)) {
        section = 'network';
        requestURL = /^Request\s+(https?:\/\/\S+)$/i.exec(heading)?.[1];
        requestMethod = undefined;
      } else if (heading && !/^Result$/i.test(heading)) {
        section = /^Console messages?$/i.test(heading) ? 'console' : '';
        requestURL = requestMethod = undefined;
      }
      const diagnostic =
        /^(?:- )?\[?(horizontal_overflow|overlap|clipped_text|broken_image|empty_container)\]?\s*:\s*(.+)$/.exec(line);
      if (diagnostic) layout(diagnostic[1], diagnostic[2], undefined);
      const consoleField = section === 'console' && /^(Message|Type|Level):\s*(.+)$/i.exec(line);
      if (consoleField) {
        if (/^Message$/i.test(consoleField[1]!)) message = consoleField[2];
        else messageType = consoleField[2]?.toLowerCase();
        continue;
      }
      const status = HTTP_FAILURE.exec(line)?.[1];
      const error = NETWORK_ERROR.exec(line)?.[0];
      const method = REQUEST_METHOD.exec(line)?.[1];
      const url = /https?:\/\/[^\s<>"'`]+/.exec(line)?.[0]?.replace(/[),;]+$/, '');
      if (section === 'network' && /^Request Method:/i.test(line)) requestMethod = method;
      if (url && (status || error) && (method || section === 'network' || error))
        request(url, method ?? requestMethod, status, error);
      else if (requestURL && (status || error) && /^Status:/i.test(line))
        request(requestURL, requestMethod, status, error);
      if (section !== 'network' || PAGE_ERROR.test(line) || CONSOLE_ERROR.test(line)) consoleLine(line);
    }
    flushMessage();
  }
  for (const issue of parseDomLayoutIssues(report, redact)) {
    layout(issue.kind, issue.detail, issue.viewport);
  }

  return {
    ...(consoleErrors.length ? {consoleErrors} : {}),
    ...(pageErrors.length ? {pageErrors} : {}),
    ...(failedRequests.length ? {failedRequests} : {}),
    ...(layoutIssues.length ? {layoutIssues} : {}),
  };
}

type Navigation = {
  url: URL;
  callId: string;
  identity: string | undefined;
  sessionId: string;
  actionTrail: string[];
  previousImage?: Uint8Array;
  // An interaction since previousImage. Without one, an unchanged capture proves nothing.
  actedSinceImage?: boolean;
};

interface BrowserObservationHooks {
  inspectScreenshot?(
    output: ToolOutput,
    previous?: Uint8Array,
  ): {visual: BrowserObservation['visual']; image?: Uint8Array};
  serverLogs?(observation: BrowserObservation, url: URL, sessionId: string): string | undefined;
}

type BrowserState = {
  current: Map<string, Navigation>;
  inFlight: Map<string, {overlap: boolean; count: number}>;
};

const browserState = (): BrowserState => ({current: new Map(), inFlight: new Map()});

export class BrowserObservations {
  private static readonly byConnection = new WeakMap<object, BrowserState>();

  /**
   * Dispatchers that share an MCP connection share one browser, so they share navigation state.
   * Hooks stay per dispatcher, because server log correlation belongs to its own session.
   */
  static forConnection(connection: object | undefined, hooks: BrowserObservationHooks = {}): BrowserObservations {
    if (!connection) return new BrowserObservations(hooks);
    let state = this.byConnection.get(connection);
    if (!state) {
      state = browserState();
      this.byConnection.set(connection, state);
    }
    return new BrowserObservations(hooks, state);
  }

  // Current focus belongs to the server connection, which can be shared between Cosmew sessions.
  private readonly current: Map<string, Navigation>;
  private readonly inFlight: Map<string, {overlap: boolean; count: number}>;

  constructor(
    private readonly hooks: BrowserObservationHooks = {},
    state: BrowserState = browserState(),
  ) {
    this.current = state.current;
    this.inFlight = state.inFlight;
  }

  private probeTarget(tool: string, input: unknown, identity: string | undefined, sessionId: string | undefined) {
    const browser = browserProbeTool(tool);
    if (!browser) return;
    const prior = this.current.get(browser.server);
    const url =
      browser.action === 'navigate'
        ? pageURL((input as {url?: unknown} | null)?.url)
        : prior && prior.identity === identity && prior.sessionId === sessionId
          ? prior.url
          : undefined;
    return {browser, url};
  }

  targetKey(tool: string, input: unknown, identity: string | undefined, sessionId: string | undefined) {
    const target = this.probeTarget(tool, input, identity, sessionId);
    if (target) return JSON.stringify([tool, identity, sessionId, target.url?.href]);
  }

  denied(
    tool: string,
    input: unknown,
    identity: string | undefined,
    sessionId: string | undefined,
    redact: (text: string) => string,
    denial: {authorizationDenied: string; policyDenied?: string},
  ): VerificationProbe | undefined {
    const resolved = this.probeTarget(tool, input, identity, sessionId);
    if (!resolved) return;
    const {browser} = resolved;
    const url = safePageURL(resolved.url?.href, browserRedactor(redact));
    const target = {
      server: browser.server,
      tool,
      sessionId,
      ...(url ? {url: url.href, origin: url.origin} : {}),
    };
    return {
      kind: 'browser',
      target,
      observation: {action: browser.action, observed: false, urlConfirmed: false},
      excerpt: '',
      digest: probeDigest([target, denial]),
      ...denial,
    };
  }

  begin(
    tool: string,
    callId: string,
    input: unknown,
    identity: string | undefined,
    sessionId: string | undefined,
    redact: Redact,
    enabled: boolean,
  ) {
    const browser = browserProbeTool(tool);
    const server = browser?.server ?? /^mcp__([\w-]{1,32}?)__/.exec(tool)?.[1];
    if (!server) return;
    const pending = this.inFlight.get(server) ?? {overlap: false, count: 0};
    if (++pending.count > 1) pending.overlap = true;
    this.inFlight.set(server, pending);
    const prior = this.current.get(server);
    const owned = prior?.identity === identity && prior?.sessionId === sessionId ? prior : undefined;
    // Unknown tools can change focus or navigate. A competing call or owner also breaks the chain.
    if (!enabled || !browser || browser.action === 'navigate' || !owned || pending.overlap) this.current.delete(server);
    return (output?: ToolOutput): BrowserProbe | undefined => {
      if (--pending.count === 0) this.inFlight.delete(server);
      if (!enabled || !browser) return;
      const {action} = browser;
      if (!output || output.status !== 'ok') {
        // A failed interaction may still have changed the page before the error.
        if (action === 'interact') this.current.delete(server);
        if (!output) return;
      }
      const observed = output.status === 'ok';
      const redactBrowser = browserRedactor(redact);
      const raw = probeText(redactBrowser, output.content, EXCERPT_BYTES);
      // Separate the snapshot first, then bound the metadata that remains.
      const report = probeText(
        text => text,
        browserReport(probeText(text => text, output.content, REPORT_INPUT_BYTES)),
        REPORT_BYTES,
      );
      const reported = reportedPage(report);
      const actual = safePageURL(reported, redactBrowser);
      const name = tool.slice(`mcp__${server}__`.length);
      const args = record(input);
      const history =
        name === 'browser_navigate_back' ||
        (name === 'navigate_page' && ['back', 'forward', 'reload'].includes(String(args?.type)));
      const requested = safePageURL(args?.url, redactBrowser);
      const priorNav = pending.overlap ? undefined : owned;
      const start = action === 'navigate' ? (history ? priorNav?.url : requested) : priorNav?.url;
      const canMove = action === 'navigate' || action === 'interact' || action === 'snapshot';
      const url =
        observed &&
        sessionId &&
        !pending.overlap &&
        start &&
        (reported === undefined || (actual?.origin === start.origin && (canMove || actual.href === start.href)))
          ? (actual ?? start)
          : undefined;
      const urlConfirmed = !!url && !!actual;
      const observation: BrowserObservation = {action, observed, urlConfirmed};
      if (observed) Object.assign(observation, browserTelemetry(report, action, name, redactBrowser));
      if (url && sessionId) {
        const path = action === 'navigate' ? ' ' + (requested ?? url).pathname : '';
        const entry = probeText(
          redact,
          action + path + (action === 'interact' || action === 'telemetry' ? ' ' + name : ''),
          120,
        );
        const previous = action === 'navigate' ? undefined : priorNav;
        const actionTrail = [...(previous?.actionTrail ?? []), entry].slice(-16);
        const navigation: Navigation = {
          url,
          callId: previous?.callId ?? callId,
          identity,
          sessionId,
          actionTrail,
          previousImage: previous?.previousImage,
          actedSinceImage: !!previous?.actedSinceImage || action === 'interact',
        };
        observation.actionTrail = actionTrail;
        if (action === 'screenshot') {
          let image: Uint8Array | undefined;
          try {
            const inspected = this.hooks.inspectScreenshot?.(output, navigation.previousImage);
            if (inspected?.visual) {
              // A diff between two captures with no interaction between them is not an action result.
              if (!navigation.actedSinceImage) delete inspected.visual.unchangedAfterAction;
              observation.visual = inspected.visual;
            }
            if (inspected?.image && inspected.image.byteLength <= MAX_PREVIOUS_IMAGE) image = inspected.image.slice();
          } catch {
            // Inspection is ancillary. A failed inspection cannot attest a visual result.
          }
          // A capture that cannot be retained ends the comparison chain, so the next capture is
          // never diffed against an image from before it.
          navigation.previousImage = image;
          navigation.actedSinceImage = false;
        }
        const logs = this.hooks.serverLogs?.(observation, url, sessionId);
        if (logs) observation.serverLogs = logs;
        if (!this.current.has(server) && this.current.size >= 64)
          this.current.delete(this.current.keys().next().value!);
        this.current.set(server, navigation);
      } else if (reported !== undefined && (!actual || actual.origin !== start?.origin)) {
        this.current.delete(server);
      }
      const target = {
        server,
        tool,
        sessionId,
        ...(url ? {url: url.href, origin: url.origin} : {}),
        ...(url && priorNav && action !== 'navigate' ? {navigationCallId: priorNav.callId} : {}),
      };
      return {
        kind: 'browser',
        target,
        observation,
        digest: probeDigest([target, observation, raw, output.attachments ?? []]),
        excerpt: probeText(text => text, raw),
      };
    };
  }
}

const effectivePort = (url: URL) => url.port || (url.protocol === 'https:' ? '443' : '80');

// `localhost` resolves to either loopback address, so it names the same server as each of them.
function loopbackKeys(url: URL, announced = false): string[] {
  const key = (host: string) => `${url.protocol}//${host}:${effectivePort(url)}`;
  if (url.hostname === 'localhost') return [key('127.0.0.1'), key('[::1]')];
  // A wildcard listener accepts loopback connections on its port.
  if (announced && WILDCARD.has(url.hostname)) return [key('127.0.0.1'), key('[::1]')];
  return LOOPBACK.has(url.hostname) ? [key(url.hostname)] : [];
}

function announcedBrowserUrls(output: string): URL[] {
  return output.split('\n').flatMap(line => {
    // Dev servers often follow the URL with timing or a hint: `Local: http://localhost:3000 (ready in 120ms)`.
    const announcement =
      /^(?:[-➜]\s*)?(?:(?:Local|Server|Ready):|(?:Server (?:is )?)?Listening (?:on|at)|Server running (?:at|on))\s*(https?:\/\/[^\s<>"'`]+)(?:\s.*)?$/i.exec(
        line.trim(),
      );
    const url = pageURL(announcement?.[1]?.replace(/[),.;]+$/, ''));
    return url ? [url] : [];
  });
}

/** Startup hints from owned running tasks. Listener ownership is checked separately by verify_http. */
export function verificationLiveServerUrls(options: ToolDispatcherOptions): readonly string[] {
  const {commands} = options;
  const owner = options.sessionId?.();
  if (!owner || !commands?.verificationTask) return [];
  const urls = new Set<string>();
  try {
    for (const snapshot of commands.backgroundTasks?.() ?? []) {
      if (snapshot.kind !== 'shell' || snapshot.status !== 'running') continue;
      const task = commands.verificationTask(snapshot.id, owner);
      if (!task) continue;
      const redact = browserRedactor(text => redactVerificationTaskLogs(task, text, options.redact));
      const output = probeText(redact, snapshot.outputTail, 8192);
      for (const url of announcedBrowserUrls(output)) {
        if (!LOOPBACK.has(url.hostname)) continue;
        url.search = '';
        url.hash = '';
        if (url.href.length <= 512 && redact(url.href) === url.href) urls.add(url.href);
        if (urls.size >= 8) return [...urls];
      }
    }
  } catch {
    // A runtime may no longer own a task by the time QA prepares its packet.
    return [];
  }
  return [...urls];
}

export function browserServerLogs(
  options: ToolDispatcherOptions,
  observation: BrowserObservation,
  page: URL,
  sessionId: string,
): string | undefined {
  if (!options.commands?.verificationTask || options.sessionId?.() !== sessionId) return;
  const urls = (observation.failedRequests ?? [])
    .filter(request => (request.status ?? 0) >= 500 || request.error)
    .map(request => pageURL(request.url));
  if (observation.pageErrors?.length) urls.push(page);
  const origins = new Set(urls.flatMap(url => (url ? loopbackKeys(url) : [])));
  if (!origins.size) return;
  try {
    const matches = (options.commands.backgroundTasks?.() ?? []).flatMap(snapshot => {
      if (snapshot.kind !== 'shell' || snapshot.status !== 'running') return [];
      const task = options.commands?.verificationTask?.(snapshot.id, sessionId);
      if (
        !task?.readLogs ||
        !announcedBrowserUrls(probeText(options.redact, snapshot.outputTail, 8192)).some(url =>
          loopbackKeys(url, true).some(key => origins.has(key)),
        )
      )
        return [];
      return [{id: snapshot.id, task}];
    });
    if (matches.length !== 1) return;
    const {id, task} = matches[0]!;
    const current = options.commands.verificationTask(id, sessionId);
    if (
      options.sessionId?.() !== sessionId ||
      current?.processId !== task.processId ||
      current.startedAt !== task.startedAt
    )
      return;
    const logs = current.readLogs?.(undefined, 4096);
    const redact = browserRedactor(text => redactVerificationTaskLogs(current, text, options.redact));
    return logs ? probeText(redact, logs) || undefined : undefined;
  } catch {
    // Correlation is optional evidence. Backend inspection failures leave it absent.
  }
}
