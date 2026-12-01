import {isDeepStrictEqual} from 'node:util';
import {
  BROWSER_PROBE_HINT,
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
    /^(?:the )?(?:web page|browser(?: page)?|trang web|trình duyệt) (?:`([^`]+)`|(https?:\/\/\S+)) (?:shows|contains|displays|hiển thị|chứa) `([^`]+)`$/i.exec(
      text,
    );
  if (browser) return {kind: 'browser', url: webURL(browser[1] ?? browser[2]!), text: boundedLiteral(browser[3])};
  const cli =
    /^(?:the )?(?:CLI(?: command)?|command|run|lệnh|chạy) `([^`]+)` (?:prints|outputs|shows|in ra|xuất ra|(?:and (?:the )?)?output contains) `([^`]+)`$/i.exec(
      text,
    );
  if (cli) return {kind: 'command', command: cli[1], text: boundedLiteral(cli[2])};
}

function boundedLiteral(text?: string): string | undefined {
  return text && text.length <= 512 ? text : undefined;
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
    case 'browser':
      return probe.kind === 'browser' && (!requirement.url || requirement.url === probe.target.url);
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
  }
}

const statusHint: Record<RuntimeCriterion['kind'], string> = {
  command: 'No fresh observation of the requested command output.',
  http: 'No fresh HTTP observation establishes the requested endpoint and assertions.',
  terminal: 'No fresh terminal observation establishes the requested command and screen predicates.',
  browser: 'No fresh browser observation establishes the requested page and behaviour.',
};

function runtimeResult(
  criterion: RuntimeCriterion,
  probe: VerificationProbe,
  root: boolean,
  localBrowserProbe?: Extract<VerificationProbe, {kind: 'http'}>,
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
    const tests = probe.observation.tests;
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
    const url = probe.target.url ? new URL(probe.target.url) : undefined;
    // The owned HTTP probe attests the server; an echoed run marker can also attest the snapshot.
    const loopback =
      url &&
      /(?:^|\.)localhost\.?$|^127(?:\.\d+){3}$|^\[(?:::1|::ffff:7f[\da-f]{2}:[\da-f]{1,4})\]$/i.test(url.hostname);
    const snapshot = probe.excerpt.split(/(?:^|\n)### (?:Snapshot|Page snapshot)\s*\n/i)[1];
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
  const observations = ledger.runtimeProbes
    .filter(
      entry =>
        entry.seq > acceptedSeq &&
        (authorizationDenial(entry.probe)
          ? entry.seq > openedSeq && matchesAuthorizationDenial(criterion, entry.probe)
          : matches(criterion, entry.probe)),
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
      const navigationId = probe.kind === 'browser' ? probe.target.navigationCallId : undefined;
      const nav = navigationId
        ? ledger.runtimeProbes.findLast(entry => entry.callId === navigationId && entry.seq < startedSeq)
        : undefined;
      const observed = generationAt(ledger, (launch ?? nav?.startedSeq ?? startedSeq) - 1);
      const stale = observed !== generation || generationAt(ledger, seq) !== observed;
      const root =
        probe.kind === 'http'
          ? launch !== undefined && probe.target.workspaceScoped
          : probe.kind === 'terminal'
            ? isVerificationRoot(probe.target.cwd)
            : probe.kind === 'command'
              ? ledger.checks.some(check => check.callId === callId && check.verificationRoot)
              : nav !== undefined;
      const localBrowserProbe =
        probe.kind === 'browser' && probe.target.origin
          ? (ledger.runtimeProbes.findLast(entry => {
              if (
                entry.seq >= startedSeq ||
                entry.probe.kind !== 'http' ||
                authorizationDenial(entry.probe) ||
                entry.probe.target.origin !== probe.target.origin ||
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
      const {status, reason} = runtimeResult(criterion, probe, root, localBrowserProbe);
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
  const bounded = boundedObservations(
    observations.filter(({item}) => !authorizationDenial(item.probe)),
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
          return JSON.stringify([probe.target.server, probe.target.url]);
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
): Pick<VerificationEvidence, 'status' | 'reason' | 'flaky'> {
  const denied = evidence.findLast(({item}) => authorizationDenial(item.probe));
  if (denied) return {status: 'blocked', reason: denied.item.reason};
  const fresh = evidence.filter(({item}) => !item.stale);
  if (fresh.some(({item}) => item.flaky)) return {status: 'fail', flaky: true, reason: FLAKY_REASON};
  const settled = fresh.filter(({matchedStatus}) => matchedStatus === 'pass' || matchedStatus === 'fail');
  if (
    criterion.kind === 'http' &&
    criterion.path &&
    new Set(settled.flatMap(({item}) => (item.probe?.kind === 'http' ? [item.probe.target.origin] : []))).size > 1
  )
    return {status: 'unknown', reason: 'Multiple origins served this route. The requirement needs a specific origin.'};
  const selected = settled.at(-1) ?? fresh.findLast(item => item.matchedStatus === 'blocked');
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
