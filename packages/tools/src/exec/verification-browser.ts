import {browserProbeTool, type VerificationProbe} from '@cosmew/contracts';
import type {ToolOutput} from '../context';
import {probeDigest, probeText} from '../handlers/verification-probes';

function pageURL(raw: unknown): URL | undefined {
  if (typeof raw !== 'string' || raw.length > 2048) return;
  try {
    const url = new URL(raw);
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && url.href.length <= 2048)
      return url;
  } catch {
    // An absent or malformed URL cannot establish page provenance.
  }
}

type Navigation = {url: URL; callId: string; identity: string | undefined};
export class BrowserObservations {
  // Current focus belongs to the server connection, which can be shared between Cosmew sessions.
  private readonly current = new Map<string, Navigation & {sessionId: string}>();
  private readonly inFlight = new Map<string, {overlap: boolean; count: number}>();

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
    if (target) return JSON.stringify([tool, identity, target.url?.href]);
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
    const {browser, url} = resolved;
    const target = {
      server: browser.server,
      tool,
      sessionId,
      ...(url && redact(url.href) === url.href ? {url: url.href, origin: url.origin} : {}),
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
    redact: (text: string) => string,
    enabled: boolean,
  ) {
    const browser = browserProbeTool(tool);
    const server = browser?.server ?? /^mcp__([\w-]{1,32})__/.exec(tool)?.[1];
    if (!server) return;
    const pending = this.inFlight.get(server) ?? {overlap: false, count: 0};
    if (++pending.count > 1) pending.overlap = true;
    this.inFlight.set(server, pending);
    const prior = this.current.get(server);
    const priorOwned = prior && prior.identity === identity && prior.sessionId === sessionId ? prior : undefined;
    const navigation = browser?.action === 'navigate' ? pageURL((input as {url?: unknown} | null)?.url) : undefined;
    // Other MCP tools can change focus or navigate, including Javascript evaluation.
    if (!browser || browser.action === 'navigate' || !enabled) this.current.delete(server);
    return (output?: ToolOutput): VerificationProbe | undefined => {
      if (--pending.count === 0) this.inFlight.delete(server);
      if (!enabled || !browser || !output) return;
      const observed = output.status === 'ok';
      const raw = probeText(redact, output.content, 24000);
      const safeURL = navigation && redact(navigation.href) === navigation.href ? navigation : undefined;
      const priorNav = !pending.overlap && priorOwned ? priorOwned : undefined;
      const url = browser.action === 'navigate' ? safeURL : priorNav?.url;
      // These are report formats, not executable page content. Require the bound URL as
      // well as a concrete URL report before letting a snapshot attest a page's text.
      const reportedURL =
        /^\s*- Page URL: (\S+)\s*$/m.exec(raw)?.[1] ?? /^\s*\d+: (https?:\/\/\S+) \[selected\]\s*$/m.exec(raw)?.[1];
      const urlConfirmed = !!url && pageURL(reportedURL)?.href === url.href && !pending.overlap;
      if (safeURL && sessionId && observed && !pending.overlap) {
        if (!this.current.has(server) && this.current.size >= 64)
          this.current.delete(this.current.keys().next().value!);
        this.current.set(server, {url: safeURL, callId, identity, sessionId});
      }
      const target = {
        server,
        tool,
        sessionId,
        ...(url ? {url: url.href, origin: url.origin} : {}),
        ...(priorNav && browser.action !== 'navigate' ? {navigationCallId: priorNav.callId} : {}),
      };
      const observation = {action: browser.action, observed, urlConfirmed};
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
