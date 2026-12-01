import {browserProbeTool, type VerificationProbe} from '@cosmew/contracts';
import {isSensitiveConfigKey} from '@cosmew/security';
import type {ToolDispatcherOptions, ToolOutput} from '../context';
import {probeDigest, probeText, redactVerificationTaskLogs} from '../handlers/verification-probes';
import {diffScreenshots, inspectScreenshot, parseDomLayoutIssues} from './visual-inspect';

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
const SNAPSHOT_SECTION = /^#{2,3} (?:(?:latest )?(?:page )?snapshot|ran playwright code)\s*$/i;
const METHOD = '(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS|CONNECT|TRACE)';
const REQUEST_METHOD = new RegExp('(?:^|\\s)\\[?' + METHOD + '\\]?(?=\\s|$)', 'i');
const LAYOUT_KIND = /^(?:horizontal_overflow|overlap|clipped_text|broken_image|empty_container)$/;
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

// Playwright reports a page heading and Chrome DevTools reports the selected page. Keep
// snapshot text and generated code out of the metadata from which we read URLs and errors.
function browserReport(raw: string) {
  const lines: string[] = [];
  let section = false;
  let fence: string | undefined;
  for (const line of raw.split('\n')) {
    if (fence) {
      if (line.trim() === fence) {
        fence = undefined;
        section = false;
      }
      continue;
    }
    if (/^#{2,3} /.test(line)) section = SNAPSHOT_SECTION.test(line);
    if (section) fence = /^(`{3,}|~{3,})/.exec(line)?.[1];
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

function browserRedactor(redact: Redact): Redact {
  return text =>
    redact(text).replace(HTTP_URL, raw => {
      if (!/[?#]/.test(raw) || !URL.canParse(raw)) return raw;
      const url = new URL(raw);
      for (const name of [...url.searchParams.keys()]) {
        if (isSensitiveConfigKey(name) || url.searchParams.getAll(name).some(value => redact(value) !== value))
          url.searchParams.set(name, '[REDACTED]');
      }
      const fragment = new URLSearchParams(url.hash.slice(1));
      if (
        url.hash.includes('=') &&
        [...fragment].some(([key, value]) => isSensitiveConfigKey(key) || redact(value) !== value)
      )
        url.hash = '[REDACTED]';
      return url.href;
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
};

interface BrowserObservationHooks {
  inspectScreenshot?(
    output: ToolOutput,
    previous?: Uint8Array,
  ): {visual: BrowserObservation['visual']; image?: Uint8Array};
  serverLogs?(observation: BrowserObservation, url: URL, sessionId: string): string | undefined;
}

export class BrowserObservations {
  // Current focus belongs to the server connection, which can be shared between Cosmew sessions.
  private readonly current = new Map<string, Navigation>();
  private readonly inFlight = new Map<string, {overlap: boolean; count: number}>();

  constructor(private readonly hooks: BrowserObservationHooks = {}) {}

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
      const raw = probeText(redactBrowser, output.content, 24000);
      const report = browserReport(probeText(text => text, output.content, 24000));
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
        const navigation = {
          url,
          callId: previous?.callId ?? callId,
          identity,
          sessionId,
          actionTrail,
          previousImage: previous?.previousImage,
        };
        observation.actionTrail = actionTrail;
        if (action === 'screenshot' && this.hooks.inspectScreenshot) {
          try {
            const inspected = this.hooks.inspectScreenshot(output, navigation.previousImage);
            if (inspected.visual) observation.visual = inspected.visual;
            if (inspected.image && inspected.image.byteLength <= 1024 * 1024)
              navigation.previousImage = inspected.image.slice();
          } catch {
            // Inspection is ancillary. A failed inspection cannot attest a visual result.
          }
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

export function browserScreenshotInspection(
  output: ToolOutput,
  previous?: Uint8Array,
): {visual: BrowserObservation['visual']; image?: Uint8Array} {
  const attachment = output.attachments?.find(item => item.mime.startsWith('image/'));
  if (!attachment) return {visual: undefined};
  const bytes = new Uint8Array(Buffer.from(attachment.data, 'base64'));
  const inspected = inspectScreenshot(bytes);
  const diff = previous ? diffScreenshots(previous, bytes) : undefined;
  const visual: BrowserObservation['visual'] = {
    ...(inspected.width === undefined ? {} : {width: inspected.width}),
    ...(inspected.height === undefined ? {} : {height: inspected.height}),
    format: inspected.format,
    decoded: inspected.decoded,
    ...(inspected.blankScreen === undefined ? {} : {blankScreen: inspected.blankScreen}),
    ...(inspected.blankKind ? {blankKind: inspected.blankKind} : {}),
    ...(inspected.dominantColor ? {dominantColor: inspected.dominantColor} : {}),
    ...(diff?.comparable && diff.pixelDiffRatio !== undefined ? {pixelDiffRatio: diff.pixelDiffRatio} : {}),
    ...(diff?.comparable && diff.unchangedAfterAction !== undefined
      ? {unchangedAfterAction: diff.unchangedAfterAction}
      : {}),
    imageDigest: inspected.digest,
  };
  return {visual, image: inspected.decoded ? bytes : undefined};
}

function announcedOrigin(output: string, origins: ReadonlySet<string>) {
  return output.split('\n').some(line => {
    const announcement =
      /^(?:[-➜]\s*)?(?:(?:Local|Server|Ready):|(?:Server (?:is )?)?Listening (?:on|at)|Server running (?:at|on))\s*(https?:\/\/\S+)\s*$/i.exec(
        line.trim(),
      );
    const url = pageURL(announcement?.[1]);
    return url && origins.has(url.origin);
  });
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
  const origins = new Set(urls.flatMap(url => (url && LOOPBACK.has(url.hostname) ? [url.origin] : [])));
  if (!origins.size) return;
  try {
    const matches = (options.commands.backgroundTasks?.() ?? []).flatMap(snapshot => {
      if (snapshot.kind !== 'shell' || snapshot.status !== 'running') return [];
      const task = options.commands?.verificationTask?.(snapshot.id, sessionId);
      if (!task?.readLogs || !announcedOrigin(probeText(options.redact, snapshot.outputTail, 8192), origins)) return [];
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
