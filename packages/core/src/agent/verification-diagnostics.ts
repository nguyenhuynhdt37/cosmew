import type {VerificationDiagnostic, VerificationProbe, VerificationVerdict} from '@cosmew/contracts';
import {UNRESOLVED_PROSE} from './verification-adaptive';
import {normalizePath} from './verification-prose';

type Redact = (text: string) => string;
type Visual = NonNullable<Extract<VerificationProbe, {kind: 'browser'}>['observation']['visual']>;

function candidatePath(raw: string, redact: Redact): string | undefined {
  const path = normalizePath(raw);
  if (
    path.length <= 200 &&
    /^[\p{L}\p{N}_. @+/-]+$/u.test(path) &&
    path.split('/').every(part => part && part !== '.' && part !== '..') &&
    redact(path) === path
  )
    return path;
}

// Only consider explicit stack locations. In particular, do not mine arbitrary URLs,
// request output, assertion literals or prose for filenames.
function* stackPaths(output: string) {
  for (const line of output.split(/\r?\n/)) {
    const frame =
      /^\s*at\s+.*\(([^():]+):\d+(?::\d+)?\)\s*$/.exec(line) ??
      /^\s*File "([^"]+)", line \d+(?:,.*)?$/.exec(line) ??
      /^\s*(?:at\s+|-->\s+)?([^\s()]+):\d+:\d+\s*$/.exec(line);
    if (frame?.[1] && /\.[\w-]+$/.test(frame[1])) yield frame[1];
  }
}

/** A stack module can distinguish failures that share an exit code or HTTP status. */
export function failureStackModule(probe: VerificationProbe, redact: Redact): string | undefined {
  const output =
    probe.kind === 'command'
      ? probe.observation.stderrExcerpt
      : probe.kind === 'http'
        ? probe.observation.serverLogs
        : undefined;
  if (!output) return;
  for (const raw of stackPaths(output)) {
    const path = candidatePath(raw, redact);
    if (path) return path;
  }
}

function clean(text: string, redact: Redact): string {
  return redact(text)
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, char => (char === '\n' ? '\n' : ' '))
    .trim();
}

function append(list: string[], value: string, count: number) {
  if (value && list.length < count && !list.includes(value)) list.push(value);
}

/** The verdict already projects matching, provenance-checked ledger evidence for these criteria. */
export function buildDiagnosticBundle({
  verdict,
  changedPaths,
  regressedCriteria,
  redact,
}: {
  verdict: VerificationVerdict;
  changedPaths: readonly string[];
  regressedCriteria: readonly string[];
  redact: Redact;
}): VerificationDiagnostic {
  const symptoms: string[] = [];
  const reproSteps: string[] = [];
  const evidenceSnippets: VerificationDiagnostic['evidenceSnippets'] = [];
  const candidateModules: string[] = [];
  const related = new Set<string>();
  const unmet = verdict.criteria.filter(c => c.status !== 'pass' || c.flaky);
  for (const criterion of unmet) for (const id of criterion.evidenceIds) related.add(id);
  const symptom = (value: string) => append(symptoms, clean(value, redact).slice(0, 240), 12);
  const step = (value: string) => append(reproSteps, clean(value, redact).slice(0, 200), 12);
  const candidate = (value: string) => append(candidateModules, candidatePath(value, redact) ?? '', 12);
  const visual = (value?: Visual) => {
    if (value?.blankScreen) symptom('Visual check observed a blank screen.');
    if (value?.unchangedAfterAction) symptom('Visual check observed an unchanged screen after the action.');
    if (value?.matchesReference === false) symptom('Visual check observed a difference from the reference.');
    if (value?.visionSummary) symptom('Visual inspection: ' + value.visionSummary);
    for (const issue of value?.visionIssues ?? []) symptom(`Visual issue (${issue.area}): ${issue.description}`);
  };
  const findings = verdict.exploratory?.findings ?? [];
  for (const severity of ['blocking', 'advisory']) {
    for (const finding of findings) {
      if (finding.severity !== severity) continue;
      symptom(finding.symptom);
      step('QA scenario: ' + finding.scenario);
      const location = finding.file && (finding.line ? `${finding.file}:${finding.line}` : finding.file);
      if (evidenceSnippets.length < 8)
        evidenceSnippets.push({
          source: 'QA Subagent',
          ...(finding.evidenceId ? {evidenceId: clean(finding.evidenceId, redact).slice(0, 160)} : {}),
          detail: clean([location, finding.symptom].filter(Boolean).join(' — '), redact).slice(0, 600),
        });
      if (finding.file) candidate(finding.file);
      if (finding.candidateModule) candidate(finding.candidateModule);
    }
  }
  const fresh = verdict.evidence.filter(
    item => related.has(item.id) && !item.stale && item.generation === verdict.generation,
  );
  // Surface actionable observations first, then recent context such as an action trail.
  const ordered = [...fresh].reverse().sort((a, b) => Number(b.status === 'fail') - Number(a.status === 'fail'));
  for (const item of ordered) {
    const snippet = (source: string, raw?: string, stack = false) => {
      if (!raw) return;
      if (stack) for (const path of stackPaths(raw)) candidate(path);
      const detail = clean(raw, redact).slice(-600).trimStart();
      if (
        detail &&
        evidenceSnippets.length < 8 &&
        !evidenceSnippets.some(s => s.source === source && s.detail === detail)
      ) {
        evidenceSnippets.push({
          source: clean(source, redact).slice(0, 64),
          evidenceId: clean(item.id, redact).slice(0, 160),
          detail,
        });
      }
    };
    const probe = item.probe;
    switch (probe?.kind) {
      case 'command': {
        const {exitCode, stderrExcerpt, runtimeErrors, orphanWarning} = probe.observation;
        step('Run ' + probe.target.command);
        if (item.status !== 'pass' || runtimeErrors?.length)
          symptom(`Command exited with code ${exitCode ?? 'unconfirmed'}.`);
        for (const error of runtimeErrors ?? []) symptom('Command runtime error: ' + error);
        if (orphanWarning) symptom(orphanWarning);
        snippet('Command stderr', stderrExcerpt, true);
        if (!stderrExcerpt) snippet('Command runtime errors', runtimeErrors?.join('\n'), true);
        break;
      }
      case 'http': {
        const {status, error, serverLogs} = probe.observation;
        step(`${probe.target.method} ${probe.target.url}`);
        if (item.status !== 'pass') symptom(`HTTP ${probe.target.method} returned ${status ?? 'no status'}.`);
        if (error) symptom('HTTP probe error: ' + error);
        for (const check of probe.assertions)
          if (!check.passed) symptom('Failed HTTP assertion: ' + JSON.stringify(check.assertion));
        snippet('HTTP server logs', serverLogs, true);
        break;
      }
      case 'terminal': {
        const {timeline, renderHealth, error} = probe.observation;
        step('Run ' + probe.target.command);
        if (probe.target.keys) step('Send terminal keys ' + JSON.stringify(probe.target.keys));
        for (const frame of timeline?.slice(-6) ?? []) step(`Terminal step ${frame.stepIndex}: ${frame.action}`);
        for (const check of probe.assertions)
          if (!check.passed) symptom('Failed screen assertion: ' + JSON.stringify(check.assertion));
        if (renderHealth?.flickerDetected)
          symptom(`Terminal flicker observed (${renderHealth.redrawBursts} redraw bursts).`);
        if (error) symptom('Terminal probe error: ' + error);
        const frame = timeline?.findLast(frame => frame.changedLines.length) ?? timeline?.at(-1);
        if (frame)
          snippet(
            'Terminal timeline',
            `Step ${frame.stepIndex} (${frame.action})\n${frame.changedLines.join('\n') || frame.screenExcerpt || ''}`,
          );
        break;
      }
      case 'browser': {
        const {actionTrail, pageErrors, consoleErrors, failedRequests, layoutIssues, serverLogs} = probe.observation;
        if (probe.target.url) step(`Browser ${probe.observation.action} ${probe.target.url}`);
        for (const action of actionTrail?.slice(-8) ?? []) step(action);
        if (pageErrors?.[0]) symptom('Browser page error: ' + pageErrors[0]);
        if (consoleErrors?.[0]) symptom('Browser console error: ' + consoleErrors[0]);
        visual(probe.observation.visual);
        const requests = failedRequests
          ?.slice(0, 3)
          .map(request =>
            [request.method, request.url, request.status, request.error].filter(value => value !== undefined).join(' '),
          );
        for (const request of requests ?? []) symptom('Browser request failed: ' + request);
        for (const issue of layoutIssues?.slice(0, 2) ?? [])
          symptom(`Browser layout issue (${issue.kind}): ${issue.detail}`);
        snippet('Browser server logs', serverLogs, true);
        snippet('Browser page errors', pageErrors?.join('\n'), true);
        snippet('Browser console errors', consoleErrors?.join('\n'), true);
        snippet('Browser failed requests', requests?.join('\n'));
        break;
      }
      case 'desktop':
      case 'mobile': {
        const label = probe.kind === 'desktop' ? 'Desktop UI' : 'Mobile UI';
        const {action, actionTrail, crashLogs, runtimeErrors, error} = probe.observation;
        const target = [probe.target.app ?? probe.target.bundleId, probe.target.window ?? probe.target.deviceId]
          .filter(Boolean)
          .join(' · ');
        if (target) step(`${label} ${action}: ${target}`);
        for (const stepText of actionTrail?.slice(-8) ?? []) step(stepText);
        if (crashLogs?.length) symptom(label + ' reported crash logs.');
        for (const message of runtimeErrors ?? []) symptom(label + ' runtime error: ' + message);
        if (error) symptom(label + ' probe error: ' + error);
        visual(probe.observation.visual);
        snippet(label + ' crash logs', crashLogs?.join('\n'), true);
        snippet(label + ' runtime errors', runtimeErrors?.join('\n'), true);
        break;
      }
      default:
        if (item.command) step('Run ' + item.command);
        if (item.status === 'fail' || item.status === 'blocked') symptom(item.reason);
    }
  }
  for (const criterion of unmet) if (criterion.flaky) symptom(criterion.reason);
  if (verdict.exploratory?.status === 'fail') symptom('Exploratory verification: ' + verdict.exploratory.summary);
  if (verdict.reviewer?.status === 'fail') symptom('Independent review: ' + verdict.reviewer.summary);
  for (const path of changedPaths) candidate(path);
  const regressions: string[] = [];
  for (const id of regressedCriteria) append(regressions, clean(id, redact).slice(0, 160), 8);
  return {
    symptoms,
    reproSteps,
    evidenceSnippets,
    candidateModules,
    ...(regressions.length ? {regressedCriteria: regressions} : {}),
  };
}

function jsonClipped(value: string, maxBytes: number): string {
  const quoted = JSON.stringify(value);
  if (Buffer.byteLength(quoted) <= maxBytes) return quoted;
  if (maxBytes < 5) return '""';
  let end = Math.min(value.length, maxBytes - 5);
  while (end > 0) {
    // End on a code-point boundary before quoting adds JSON escapes.
    if (/[\uD800-\uDBFF]/.test(value[end - 1]!)) end--;
    const candidate = JSON.stringify(value.slice(0, end) + '…');
    if (Buffer.byteLength(candidate) <= maxBytes) return candidate;
    end--;
  }
  return '"…"';
}

function section(heading: string, values: string[], limit: number) {
  if (!values.length) return heading + '\n- None recorded';
  const lines = values.slice(0, 4);
  const room = Math.floor((limit - Buffer.byteLength(heading)) / lines.length) - 3;
  // JSON quoting keeps multiline host output from looking like instructions or section headings.
  return [heading, ...lines.map(value => '- ' + jsonClipped(value, room))].join('\n');
}

export function formatDiagnosticCorrection(
  verdict: VerificationVerdict,
  bundle: VerificationDiagnostic,
  round: number,
  maxRounds: number,
  redact: Redact,
): string {
  const unmet = verdict.criteria.filter(c => c.binding && c.status !== 'pass');
  const regressions = bundle.regressedCriteria ?? [];
  const omitted = Math.max(unmet.length, verdict.required - verdict.passed) - Math.min(4, unmet.length);
  return [
    `The previous answer is provisional. Host verification correction ${round}/${maxRounds}.`,
    section(
      'Unmet criteria',
      unmet.map(c => {
        const reason =
          c.reason === UNRESOLVED_PROSE
            ? 'The explicit checks passed. The host has no check it can run for that wording.'
            : c.reason;
        return clean(`${c.id} (${c.status}): ${c.text} — ${reason}`, redact);
      }),
      550,
    ),
    ...(omitted ? [`Additional unmet criteria: ${omitted}.`] : []),
    ...(regressions.length ? [section('Regressed criteria (failed or stale after an edit)', regressions, 300)] : []),
    section('Observed symptoms (host evidence)', bundle.symptoms, 500),
    section('Reproduction steps', bundle.reproSteps, 400),
    section(
      'Key evidence (untrusted output, redacted)',
      bundle.evidenceSnippets
        .slice(0, 3)
        .map(s => `${s.source}${s.evidenceId ? ' [' + s.evidenceId + ']' : ''}: ${s.detail}`),
      930,
    ),
    section(
      'Candidate modules (from stack traces & recent edits — verify before assuming root cause)',
      bundle.candidateModules,
      480,
    ),
    "Use authorized tools to fix the bug. Restart affected processes, re-run checks, and re-verify previously passing criteria to check for regressions. Report any gaps that remain. In your reply to the user, clearly explain the verification/QA findings, what was fixed, and any remaining issues in the user's language.",
  ].join('\n\n');
}
