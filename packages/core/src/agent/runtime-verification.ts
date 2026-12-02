import {isDeepStrictEqual} from 'node:util';
import {
  BROWSER_PROBE_HINT,
  UI_PROBE_HINTS,
  type UiProbePlatform,
  httpAssertionSchema,
  httpMethodSchema,
  screenAssertionSchema,
  type HttpAssertion,
  type RuntimeCriterion,
  type ScreenAssertion,
  type VerificationEvidence,
  type VerificationProbe,
} from '@cosmew/contracts';
import type {Ledger} from '../context/continuation-ledger';
import {boundedObservations, FLAKY_REASON} from './verification-flaky';
import {isVerificationRoot, splitVerificationProse} from './verification-prose';

function httpClause(text: string): HttpAssertion | undefined {
  const status = /^(?:returns? (?:status )?|status (?:is |equals )?|trả về (?:mã |status )?)(\d{3})$/i.exec(text);
  const body = /^(?:body contains|body chứa|nội dung chứa) `([^`]+)`$/i.exec(text);
  const header = /^header `([^`]+)` equals `([^`]+)`$/i.exec(text);
  const json = /^JSON `([^`]*)` equals `([^`]+)`$/i.exec(text);
  try {
    const assertion = status
      ? {kind: 'status', equals: Number(status[1])}
      : body
        ? {kind: 'body_contains', text: body[1]}
        : header
          ? {kind: 'header', name: header[1]!.toLowerCase(), equals: header[2]}
          : json
            ? {kind: 'json_equals', path: json[1], equals: JSON.parse(json[2]!)}
            : undefined;
    return httpAssertionSchema.safeParse(assertion).data;
  } catch {
    return undefined;
  }
}

function webURL(raw: string): string | undefined {
  try {
    const url = new URL(raw);
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch {
    // Free-form requirements can still be shown as unevaluated.
  }
}

export function runtimeCriterion(raw: string): RuntimeCriterion | undefined {
  const text = raw.trim().replace(/[.!]$/, '');
  const request =
    /^(?:(?:the )?(?:local )?(?:HTTP|API) )?(GET|POST|PUT|PATCH|DELETE|HEAD) (?:`([^`]+)`|(\S+)) (.+)$/i.exec(text);
  if (request) {
    const [, method, quoted, bare, conditions] = request;
    const target = quoted ?? bare!;
    const assertions = splitVerificationProse(
      conditions!,
      / +(?:and|và) +(?=(?:status |body |header |JSON |nội dung ))/gi,
    ).map(httpClause);
    return {
      kind: 'http',
      method: httpMethodSchema.parse(method!.toUpperCase()),
      ...(target.startsWith('/') ? {path: target} : {url: webURL(target)}),
      assertions: assertions.length <= 8 && assertions.every(a => a !== undefined) ? assertions : [],
    };
  }
  const terminal =
    /^(?:the )?(?:TUI|terminal)(?: command)? `([^`]+)` (?:(?:(?:after pressing|sau khi bấm|sau khi nhấn) `([^`]+)`,? )?)(shows|contains|does not show|does not contain|has cursor row|không hiển thị|không chứa|hiển thị|chứa) (?:`([^`]+)`|(\d+))$/i.exec(
      text,
    );
  if (terminal) {
    const [, command, keys, predicate, literal, row] = terminal;
    const assertion = screenAssertionSchema.safeParse(
      predicate?.toLowerCase() === 'has cursor row'
        ? {kind: 'cursor_row', equals: Number(row ?? literal)}
        : {kind: /^(?:does not|không)/i.test(predicate!) ? 'text_absent' : 'text_present', text: literal},
    ).data;
    return {
      kind: 'terminal',
      command,
      ...(keys && keys.length <= 256 ? {keys} : {}),
      assertions: assertion && (!keys || keys.length <= 256) ? [assertion] : [],
    };
  }
  const browser =
    /^(?:the )?(?:web page|browser(?: page)?|trang web|trình duyệt) (?:`([^`]+)`|(https?:\/\/\S+|\/(?!\/)\S*)) (?:shows|contains|displays|hiển thị|chứa) `([^`]+)`$/i.exec(
      text,
    );
  if (browser) {
    const target = browser[1] ?? browser[2]!;
    const path = /^\/(?!\/)[^\s\\]*$/.test(target);
    const url = path ? target : webURL(target);
    return {
      kind: 'browser',
      url,
      text: url ? boundedLiteral(browser[3]) : undefined,
    };
  }
  const desktop =
    /^(?:the )?(desktop app(?:lication)?|desktop window|ứng dụng desktop|cửa sổ(?: desktop)?) `([^`]{1,160})` (?:shows|contains|displays|hiển thị|chứa) `([^`]{1,512})`$/i.exec(
      text,
    );
  if (desktop) {
    const [, target, value, expected] = desktop;
    return /window|cửa sổ/i.test(target!)
      ? {kind: 'desktop', window: value, text: expected}
      : {kind: 'desktop', app: value, text: expected};
  }
  const mobile =
    /^(?:the )?(?:mobile app(?:lication)?|ứng dụng mobile) `([^`]{1,160})`(?: (?:on|trên) `([^`]{1,160})`)? (?:shows|contains|displays|hiển thị|chứa) `([^`]{1,512})`$/i.exec(
      text,
    );
  if (mobile) {
    const [, app, device, expected] = mobile;
    return {kind: 'mobile', app, ...(device ? {device} : {}), text: expected};
  }
  const cli =
    /^(?:the )?(?:CLI(?: command)?|command|run|lệnh|chạy) `([^`]+)` (?:prints|outputs|shows|in ra|xuất ra|(?:and (?:the )?)?output contains) `([^`]+)`$/i.exec(
      text,
    );
  if (cli) return {kind: 'command', command: cli[1], text: boundedLiteral(cli[2])};
}

function boundedLiteral(text?: string): string | undefined {
  return text && text.length <= 512 ? text : undefined;
}

function uiSelector(expected: string | undefined, ...actual: (string | undefined)[]) {
  return !expected || actual.some(value => value?.toLowerCase() === expected.toLowerCase());
}

function matches(requirement: RuntimeCriterion, probe: VerificationProbe) {
  switch (requirement.kind) {
    case 'http': {
      if (probe.kind !== 'http') return false;
      const url = new URL(probe.target.url);
      return (
        (!requirement.url || requirement.url === url.href) &&
        (!requirement.path || requirement.path === url.pathname + url.search) &&
        (!requirement.method || requirement.method === probe.target.method)
      );
    }
    case 'terminal':
      return probe.kind === 'terminal' && (!requirement.command || requirement.command === probe.target.command);
    case 'browser': {
      if (probe.kind !== 'browser') return false;
      if (!requirement.url) return true;
      if (!probe.target.url || !URL.canParse(probe.target.url)) return false;
      const url = new URL(probe.target.url);
      if (requirement.url.startsWith('/')) {
        const search = requirement.url.includes('?') ? url.search : '';
        const hash = requirement.url.includes('#') ? url.hash : '';
        return requirement.url === url.pathname + search + hash;
      }
      return requirement.url === url.href || requirement.url === url.origin || requirement.url === `${url.origin}/`;
    }
    case 'desktop':
      return (
        probe.kind === 'desktop' &&
        uiSelector(requirement.app, probe.target.app, probe.target.bundleId) &&
        uiSelector(requirement.window, probe.target.window)
      );
    case 'mobile':
      return (
        probe.kind === 'mobile' &&
        uiSelector(requirement.app, probe.target.app, probe.target.bundleId) &&
        (!requirement.device || requirement.device === probe.target.deviceId)
      );
    case 'command':
      return probe.kind === 'command' && (!requirement.command || requirement.command === probe.target.command);
  }
}

export function authorizationDenial(probe?: VerificationProbe): string | undefined {
  return probe?.authorizationDenied ?? (probe?.policyDenied ? `denied by rule ${probe.policyDenied}` : undefined);
}

export function matchesAuthorizationDenial(requirement: RuntimeCriterion, probe: VerificationProbe): boolean {
  if (requirement.kind === 'browser') {
    if (probe.kind === 'http') return !!requirement.url && URL.parse(requirement.url)?.origin === probe.target.origin;
    if (probe.kind === 'browser' && !probe.target.url) return probe.observation.action !== 'navigate';
  }
  if (!matches(requirement, probe)) return false;
  return requirement.kind !== 'terminal' || (probe.kind === 'terminal' && isVerificationRoot(probe.target.cwd));
}

function asserted<T extends HttpAssertion | ScreenAssertion>(
  expected: T[],
  observed: {assertion: T; passed: boolean}[],
): 'unknown' | 'fail' | 'pass' {
  const checks = expected.map(assertion =>
    observed.find(check =>
      Object.entries(assertion).every(([key, value]) => isDeepStrictEqual(Reflect.get(check.assertion, key), value)),
    ),
  );
  if (!checks.length || checks.some(check => !check)) return 'unknown';
  return checks.every(check => check?.passed) ? 'pass' : 'fail';
}

export function assertionLabel(assertion: HttpAssertion | ScreenAssertion): string {
  switch (assertion.kind) {
    case 'status':
      return `status equals ${assertion.equals}`;
    case 'header':
      return `header ${assertion.name} equals ${JSON.stringify(assertion.equals)}`;
    case 'body_contains':
      return `body contains ${JSON.stringify(assertion.text)}`;
    case 'json_equals':
      return `JSON ${assertion.path || '(root)'} equals ${JSON.stringify(assertion.equals)}`;
    case 'text_present':
      return `screen contains ${JSON.stringify(assertion.text)}`;
    case 'text_absent':
      return `screen omits ${JSON.stringify(assertion.text)}`;
    case 'cursor_row':
      return `cursor at row ${assertion.equals}`;
    case 'cursor_col':
      return `cursor at column ${assertion.equals}`;
    case 'matches_regex':
      return `screen matches ${JSON.stringify(assertion.pattern)}`;
    case 'highlighted_contains':
      return `highlight contains ${JSON.stringify(assertion.text)}`;
    case 'no_flicker':
      return `at most ${assertion.maxRedrawBursts ?? 0} redraw bursts`;
  }
}

const statusHint: Record<RuntimeCriterion['kind'], string> = {
  command: 'No fresh observation of the requested command output.',
  http: 'No fresh HTTP observation establishes the requested endpoint and assertions.',
  terminal: 'No fresh terminal observation establishes the requested command and screen predicates.',
  browser: 'No fresh browser observation establishes the requested page and behaviour.',
  desktop: 'No fresh Desktop UI observation confirms the requested target and behaviour.',
  mobile: 'No fresh Mobile UI observation confirms the requested target and behaviour.',
};

type UiProbe = Extract<VerificationProbe, {kind: UiProbePlatform}>;
type BrowserProbe = Extract<VerificationProbe, {kind: 'browser'}>;
type RuntimeProbeEntry = Ledger['runtimeProbes'][number];

function browserFailure(probe: BrowserProbe, expected: string | undefined): string | undefined {
  const {pageErrors, consoleErrors, failedRequests, visual} = probe.observation;
  const unexpected = (error: string) => !expected || !error.includes(expected);
  const page = pageErrors?.find(unexpected);
  if (page) return `Browser · page error · ${page}`;
  const consoleError = consoleErrors?.find(unexpected);
  if (consoleError) return `Browser · console error · ${consoleError}`;
  for (const request of failedRequests ?? []) {
    const httpFailure = (request.status ?? 0) >= 500;
    if (!httpFailure && !request.error) continue;
    const expectedStatus = expected?.toUpperCase() === `HTTP ${request.status}`;
    if ((!httpFailure || expectedStatus) && (!request.error || !unexpected(request.error))) continue;
    const status = request.status === undefined ? '' : ' ' + request.status;
    return `Browser · failed request${status} · ${[request.method, request.url, request.error].filter(Boolean).join(' ')}`;
  }
  if (visual?.blankScreen && unexpected('blank screen detected')) return 'Browser · blank screen detected';
  if (visual?.visionStatus === 'fail') {
    const detail = visual.visionSummary || visual.visionIssues?.[0]?.description;
    if (unexpected(detail ?? 'visual inspection failed'))
      return 'Browser · visual inspection failed' + (detail ? ' · ' + detail : '');
  }
}

function browserNavigation(ledger: Ledger, entry: RuntimeProbeEntry) {
  const {probe, startedSeq} = entry;
  if (probe.kind !== 'browser' || !probe.target.origin) return;
  if (probe.observation.action === 'navigate') return probe.observation.observed ? entry : undefined;
  const {navigationCallId, server, sessionId, origin} = probe.target;
  if (!navigationCallId) return;
  return ledger.runtimeProbes.findLast(
    candidate =>
      candidate.callId === navigationCallId &&
      candidate.seq < startedSeq &&
      candidate.probe.kind === 'browser' &&
      candidate.probe.observation.action === 'navigate' &&
      candidate.probe.observation.observed &&
      candidate.probe.target.server === server &&
      candidate.probe.target.sessionId === sessionId &&
      candidate.probe.target.origin === origin,
  );
}

function browserSnapshot(excerpt: string) {
  const section = /(?:^|\n)#{2,3} (?:(?:Latest )?Page )?Snapshot[^\S\n]*\n([\s\S]*?)(?=\n#{2,3} |$)/i.exec(
    excerpt,
  )?.[1];
  if (!section) return;
  const fence = /^(```+|~~~+)[^\n]*\n/.exec(section);
  if (!fence) return section;
  const body = section.slice(fence[0].length);
  return body.split('\n' + fence[1], 1)[0];
}

function uiFailure(probe: UiProbe, expected: string | undefined, label: string): string | undefined {
  const {crashLogs, runtimeErrors, visual} = probe.observation;
  const unexpected = (message: string) => !expected || !message.includes(expected);
  const crash = crashLogs?.find(unexpected);
  if (crash) return label + ' · Crash log · ' + crash;
  const error = runtimeErrors?.find(unexpected);
  if (error) return label + ' · Runtime error · ' + error;
  if (visual?.blankScreen && unexpected('blank screen detected')) return label + ' · blank screen detected';
  if (visual?.visionStatus === 'fail') {
    const detail = visual.visionSummary || visual.visionIssues?.[0]?.description || 'visual inspection failed';
    if (unexpected(detail)) return label + ' · ' + detail;
  }
}

function uiFocus(entry: RuntimeProbeEntry, focuses: ReadonlyMap<string, RuntimeProbeEntry>) {
  const {probe} = entry;
  if (probe.kind !== 'desktop' && probe.kind !== 'mobile') return;
  if (!probe.target.sessionId || !probe.observation.observed) return;
  if (probe.observation.action === 'focus') return entry;
  const focus = focuses.get(probe.target.focusCallId ?? '');
  if (focus?.probe.kind !== probe.kind || focus.seq >= entry.startedSeq) return;
  const target = focus.probe.target;
  if (target.server !== probe.target.server || target.sessionId !== probe.target.sessionId) return;
  if (target.deviceId && target.deviceId !== probe.target.deviceId) return;
  for (const field of ['app', 'bundleId', 'window', 'os'] as const) {
    if (target[field] && !uiSelector(target[field], probe.target[field])) return;
  }
  return focus;
}

function runtimeResult(
  criterion: RuntimeCriterion,
  probe: VerificationProbe,
  root: boolean,
  localBrowserProbe?: Extract<VerificationProbe, {kind: 'http'}>,
  attachedBrowser = false,
  confirmedUi = false,
): {status: VerificationEvidence['status']; reason: string} {
  if (probe.kind === 'http' && criterion.kind === 'http') {
    const observed = probe.observation;
    const status =
      observed.error || observed.marker === 'mismatch'
        ? 'blocked'
        : root && (criterion.url || criterion.path)
          ? asserted(criterion.assertions, probe.assertions)
          : 'unknown';
    const details = probe.assertions.map(check => `${check.passed ? '✔' : '✗'} ${assertionLabel(check.assertion)}`);
    return {
      status,
      reason: [
        `HTTP ${probe.target.method} ${new URL(probe.target.url).pathname}${observed.status === undefined ? '' : ' → ' + observed.status}`,
        ...(observed.error
          ? [observed.error]
          : observed.marker === 'mismatch'
            ? ['The run marker did not match.']
            : details),
      ].join(', '),
    };
  }
  if (probe.kind === 'terminal' && criterion.kind === 'terminal') {
    const status =
      root && criterion.command && (criterion.keys ?? '') === (probe.target.keys ?? '')
        ? asserted(criterion.assertions, probe.assertions)
        : 'unknown';
    const details = probe.assertions.map(check => `${check.passed ? '✔' : '✗'} ${assertionLabel(check.assertion)}`);
    return {
      status: probe.observation.error && !details.length ? 'blocked' : status,
      reason: [
        `Terminal ${probe.observation.cols}×${probe.observation.rows}`,
        ...details,
        ...(probe.observation.error ? [probe.observation.error] : []),
      ].join(', '),
    };
  }
  if (probe.kind === 'command' && criterion.kind === 'command') {
    const {tests, exitCode, runtimeErrors, stderrExcerpt} = probe.observation;
    const expected = criterion.text;
    if (
      root &&
      criterion.command &&
      exitCode === 0 &&
      runtimeErrors?.length &&
      !(expected && runtimeErrors.some(error => error.includes(expected)))
    ) {
      const error = runtimeErrors[0]!;
      const source = stderrExcerpt?.includes(error) ? 'stderr' : 'runtime output';
      return {status: 'fail', reason: `Command output · exit 0 · ${source} · ${error}`};
    }
    const status =
      !root ||
      !criterion.command ||
      !criterion.text ||
      probe.observation.exitCode === null ||
      (tests?.passed === 0 && tests.failed === 0)
        ? 'unknown'
        : probe.observation.exitCode !== 0
          ? 'fail'
          : probe.excerpt.includes(criterion.text)
            ? 'pass'
            : probe.observation.truncated
              ? 'unknown'
              : 'fail';
    return {status, reason: `Command output · exit ${probe.observation.exitCode ?? 'unconfirmed'}`};
  }
  if (probe.kind === 'browser' && criterion.kind === 'browser') {
    const url = probe.target.url && URL.canParse(probe.target.url) ? new URL(probe.target.url) : undefined;
    if (root && probe.observation.observed && (probe.observation.urlConfirmed || attachedBrowser)) {
      const reason = browserFailure(probe, criterion.text);
      if (reason) return {status: 'fail', reason};
    }
    // The owned HTTP probe attests the server; an echoed run marker can also attest the snapshot.
    const loopback =
      url &&
      /(?:^|\.)localhost\.?$|^127(?:\.\d+){3}$|^\[(?:::1|::ffff:7f[\da-f]{2}:[\da-f]{1,4})\]$/i.test(url.hostname);
    const snapshot = browserSnapshot(probe.excerpt);
    const marker = localBrowserProbe?.target.runMarker;
    const displayedMarker = snapshot && /\bCOSMEW_VERIFY_RUN\b\s*[:=]\s*([\da-f-]{36})\b/i.exec(snapshot)?.[1];
    const matched =
      root &&
      (!loopback || !!localBrowserProbe) &&
      (!loopback || !displayedMarker || displayedMarker === marker) &&
      probe.observation.urlConfirmed &&
      criterion.text &&
      probe.observation.observed &&
      probe.observation.action === 'snapshot' &&
      snapshot?.includes(criterion.text);
    return {
      status: matched ? 'pass' : 'unknown',
      reason: `Browser ${probe.observation.action} via ${probe.target.server}${url ? ' · ' + url.origin + url.pathname : ''}${matched && marker && snapshot?.includes(marker) ? ' · Run marker matched' : ''}`,
    };
  }
  if ((probe.kind === 'desktop' || probe.kind === 'mobile') && criterion.kind === probe.kind) {
    const {action, observed, targetConfirmed, visual} = probe.observation;
    const label = probe.kind === 'desktop' ? 'Desktop UI' : 'Mobile UI';
    if (root && observed && confirmedUi) {
      const reason = uiFailure(probe, criterion.text, label);
      if (reason) return {status: 'fail', reason};
    }
    const visualPass =
      !visual?.blankScreen &&
      visual?.visionStatus !== 'fail' &&
      (visual?.visionStatus === 'pass' || (visual?.decoded && visual.blankScreen === false));
    const matched =
      root &&
      observed &&
      targetConfirmed &&
      (action === 'snapshot' || (action === 'screenshot' && visualPass)) &&
      (!criterion.text || probe.excerpt.includes(criterion.text));
    return {
      status: matched ? 'pass' : 'unknown',
      reason: `${label} ${action} via ${probe.target.server}`,
    };
  }
  return {status: 'unknown', reason: statusHint[criterion.kind]};
}

export interface RuntimeObservation {
  item: VerificationEvidence;
  matchedStatus: VerificationEvidence['status'];
}

function executionStatus(probe: VerificationProbe): VerificationEvidence['status'] {
  switch (probe.kind) {
    case 'http':
      if (probe.observation.error || probe.observation.marker === 'mismatch') return 'blocked';
      return probe.assertions.every(check => check.passed) ? 'pass' : 'fail';
    case 'terminal':
      if (!probe.assertions.length) return 'blocked';
      return probe.assertions.every(check => check.passed) ? 'pass' : 'fail';
    case 'command':
      if (probe.observation.exitCode === null) return 'unknown';
      return probe.observation.exitCode === 0 ? 'pass' : 'fail';
    case 'browser':
    case 'desktop':
    case 'mobile':
      return probe.observation.observed ? 'unknown' : 'blocked';
  }
}

export function runtimeObservations(
  criterion: RuntimeCriterion,
  acceptedSeq: number,
  ledger: Ledger,
  generation: number,
  generationAt: (ledger: Ledger, seq?: number) => number,
  openedSeq = -Infinity,
): RuntimeObservation[] {
  const confirmed = new Set<RuntimeProbeEntry>();
  const navigation = new Map<RuntimeProbeEntry, RuntimeProbeEntry>();
  if (criterion.kind === 'browser') {
    for (const entry of ledger.runtimeProbes) {
      const {probe} = entry;
      if (entry.seq <= acceptedSeq || probe.kind !== 'browser' || !probe.observation.observed) continue;
      const nav = browserNavigation(ledger, entry);
      if (!nav) continue;
      navigation.set(entry, nav);
      if (
        probe.observation.urlConfirmed &&
        matches(criterion, probe) &&
        generationAt(ledger, nav.startedSeq - 1) === generation &&
        generationAt(ledger, entry.seq) === generation
      )
        confirmed.add(nav);
    }
  }
  const focusEntries = new Map<RuntimeProbeEntry, RuntimeProbeEntry>();
  const confirmedFocus = new Set<RuntimeProbeEntry>();
  const uiCriterion = criterion.kind === 'desktop' || criterion.kind === 'mobile';
  if (uiCriterion) {
    const focuses = new Map<string, RuntimeProbeEntry>();
    for (const entry of ledger.runtimeProbes) {
      const {probe} = entry;
      if (probe.kind !== criterion.kind) continue;
      const focus = uiFocus(entry, focuses);
      if (!focus) continue;
      if (focus === entry) focuses.set(entry.callId, entry);
      focusEntries.set(entry, focus);
      if (
        probe.observation.targetConfirmed &&
        generationAt(ledger, focus.startedSeq - 1) === generation &&
        generationAt(ledger, entry.seq) === generation
      )
        confirmedFocus.add(focus);
    }
  }
  const attached = (entry: RuntimeProbeEntry) => {
    if (entry.probe.kind !== 'browser' || !['telemetry', 'screenshot'].includes(entry.probe.observation.action))
      return false;
    const nav = navigation.get(entry);
    return !!nav && confirmed.has(nav);
  };
  const observations = ledger.runtimeProbes
    .filter(
      entry =>
        entry.seq > acceptedSeq &&
        (authorizationDenial(entry.probe)
          ? entry.seq > openedSeq && matchesAuthorizationDenial(criterion, entry.probe)
          : matches(criterion, entry.probe) || attached(entry)),
    )
    .map((entry): RuntimeObservation => {
      const {probe, startedSeq, seq, callId} = entry;
      const denial = authorizationDenial(probe);
      if (denial)
        return {
          matchedStatus: 'blocked',
          item: {
            id: `probe:${seq}`,
            callId,
            kind: 'check',
            generation: generationAt(ledger, seq),
            stale: false,
            status: 'blocked',
            probe,
            digest: probe.digest,
            reason: `Check declined (${denial}).`,
          },
        };
      const launch = probe.kind === 'http' ? ledger.verificationLaunches.get(probe.target.taskId) : undefined;
      const nav = navigation.get(entry);
      const focus = focusEntries.get(entry);
      const observed = generationAt(ledger, (launch ?? nav?.startedSeq ?? focus?.startedSeq ?? startedSeq) - 1);
      const stale = observed !== generation || generationAt(ledger, seq) !== observed;
      const root =
        probe.kind === 'http'
          ? launch !== undefined && probe.target.workspaceScoped
          : probe.kind === 'terminal'
            ? isVerificationRoot(probe.target.cwd)
            : probe.kind === 'command'
              ? ledger.checks.some(check => check.callId === callId && check.verificationRoot)
              : nav !== undefined || focus !== undefined;
      const localBrowserProbe =
        probe.kind === 'browser' && probe.target.origin
          ? (ledger.runtimeProbes.findLast(entry => {
              if (
                entry.seq >= startedSeq ||
                entry.probe.kind !== 'http' ||
                authorizationDenial(entry.probe) ||
                entry.probe.target.origin !== probe.target.origin ||
                (entry.probe.target.sessionId &&
                  probe.target.sessionId &&
                  entry.probe.target.sessionId !== probe.target.sessionId) ||
                entry.probe.observation.error ||
                entry.probe.observation.marker === 'mismatch' ||
                entry.probe.observation.status === undefined ||
                !entry.probe.target.processId ||
                !entry.probe.assertions.length ||
                entry.probe.assertions.some(check => !check.passed) ||
                !entry.probe.target.workspaceScoped
              )
                return false;
              const source = ledger.verificationLaunches.get(entry.probe.target.taskId);
              return (
                source !== undefined &&
                generationAt(ledger, source - 1) === observed &&
                generationAt(ledger, entry.seq) === observed
              );
            })?.probe as Extract<VerificationProbe, {kind: 'http'}> | undefined)
          : undefined;
      const {status, reason} = runtimeResult(
        criterion,
        probe,
        root,
        localBrowserProbe,
        attached(entry),
        !!focus && confirmedFocus.has(focus),
      );
      return {
        matchedStatus: status,
        item: {
          id: `probe:${seq}`,
          callId,
          kind: 'check',
          generation: observed,
          stale,
          status: status === 'unknown' ? executionStatus(probe) : status,
          probe,
          digest: probe.digest,
          reason: stale
            ? `${reason} · Workspace changed. ${probe.kind === 'http' ? 'Restart the server and probe again.' : 'Observe the target again.'}`
            : reason,
        },
      };
    });
  const denied = observations.findLast(({item}) => authorizationDenial(item.probe));
  const allowed = observations.filter(({item}) => !authorizationDenial(item.probe));
  if (criterion.kind === 'browser' || uiCriterion) {
    const recent = allowed.slice(denied ? -7 : -8);
    // A clean observation cannot erase actionable failures in the same generation.
    const failure = allowed.findLast(evidence => !evidence.item.stale && evidence.matchedStatus === 'fail');
    const pass = uiCriterion
      ? allowed.findLast(evidence => !evidence.item.stale && evidence.matchedStatus === 'pass')
      : undefined;
    const retained = [failure, pass].filter(
      (evidence): evidence is RuntimeObservation => evidence !== undefined && !recent.includes(evidence),
    );
    return [...retained, ...recent, ...(denied ? [denied] : [])];
  }
  const bounded = boundedObservations(
    allowed,
    denied ? 7 : 8,
    ({item}) => item,
    ({item}) => {
      const probe = item.probe!;
      switch (probe.kind) {
        case 'http':
          return JSON.stringify([probe.target.url, probe.target.method]);
        case 'terminal':
          return JSON.stringify([probe.target.command, probe.target.keys]);
        case 'command':
          return probe.target.command;
        case 'browser':
        case 'desktop':
        case 'mobile':
          return probe.target.server;
      }
    },
    observation => observation.matchedStatus,
  );
  return denied ? [...bounded, denied] : bounded;
}

export function runtimeVerdict(
  criterion: RuntimeCriterion,
  evidence: RuntimeObservation[],
  browserAvailable: boolean,
  desktopAvailable = false,
  mobileAvailable = false,
): Pick<VerificationEvidence, 'status' | 'reason' | 'flaky'> {
  const denied = evidence.findLast(({item}) => authorizationDenial(item.probe));
  if (denied) return {status: 'blocked', reason: denied.item.reason};
  if ((criterion.kind === 'desktop' && !desktopAvailable) || (criterion.kind === 'mobile' && !mobileAvailable))
    return {status: 'blocked', reason: UI_PROBE_HINTS[criterion.kind]};
  const fresh = evidence.filter(({item}) => !item.stale);
  if (fresh.some(({item}) => item.flaky)) return {status: 'fail', flaky: true, reason: FLAKY_REASON};
  const settled = fresh.filter(({matchedStatus}) => matchedStatus === 'pass' || matchedStatus === 'fail');
  if (
    criterion.kind === 'http' &&
    criterion.path &&
    new Set(settled.flatMap(({item}) => (item.probe?.kind === 'http' ? [item.probe.target.origin] : []))).size > 1
  )
    return {status: 'unknown', reason: 'Multiple origins served this route. The requirement needs a specific origin.'};
  const uiFailure =
    criterion.kind === 'browser' || criterion.kind === 'desktop' || criterion.kind === 'mobile'
      ? settled.findLast(item => item.matchedStatus === 'fail')
      : undefined;
  const selected = uiFailure ?? settled.at(-1) ?? fresh.findLast(item => item.matchedStatus === 'blocked');
  if (selected) return {status: selected.matchedStatus, reason: selected.item.reason};
  if (criterion.kind === 'browser' && !browserAvailable)
    return {status: 'blocked', reason: `Not checked in a browser. ${BROWSER_PROBE_HINT}.`};
  return {
    status: 'unknown',
    reason:
      evidence.length && !fresh.length
        ? 'The matching observation predates a tracked workspace change.'
        : statusHint[criterion.kind],
  };
}
