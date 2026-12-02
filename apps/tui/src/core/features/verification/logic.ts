import {
  formatResumeVerificationNotice,
  projectVerificationCheckStatus,
  type SessionSummary,
  type VerificationCriterion,
  type VerificationFreshness,
  type VerificationOptions,
  type VerificationQaBrowser,
  type VerificationQaFinding,
  type VerificationQaModel,
  type VerificationRoundDelta,
  type VerificationSnapshot,
  type VerificationVerdict,
} from '@cosmew/contracts';

const RERUN_CRITERIA_LIMIT = 12;
const RERUN_ID_LIMIT = 128;
const RESUME_HINT = / Use \/verify check for mechanical checks or \/verify rerun for a full review\.$/;

const single = (text: string, limit = Number.POSITIVE_INFINITY) => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat;
};

const safeCriterionId = (id: string) =>
  id
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, RERUN_ID_LIMIT);

/** `Status: ✔ 3/3 · current` / `Status: ↻ re-check · The workspace changed since the last verification.` */
export function verificationStatusLine(snapshot: VerificationSnapshot): string {
  const status = projectVerificationCheckStatus(snapshot);
  const detail =
    status.state === 'verified' || status.state === 'unmet'
      ? snapshot.freshness === 'current'
        ? 'current'
        : status.detail
      : status.detail;
  return `Status: ${status.shortLabel} · ${detail}`;
}

/** Only options that differ from the built-in behavior are shown; undefined keeps the line hidden. */
export function verificationOptionsLine(options: VerificationOptions | undefined): string | undefined {
  if (!options) return undefined;
  const parts = [
    options.maxCorrectionRounds !== undefined ? `max rounds ${options.maxCorrectionRounds}` : undefined,
    options.exploratory !== undefined ? `exploratory ${options.exploratory ? 'on' : 'off'}` : undefined,
    options.independentReview !== undefined ? `review ${options.independentReview ? 'on' : 'off'}` : undefined,
    options.qaSubagent !== undefined ? `qa=${options.qaSubagent}` : undefined,
    options.qaBlocking !== undefined ? `blocking=${options.qaBlocking ? 'on' : 'off'}` : undefined,
    options.isolateProbesToQa !== undefined ? `isolate=${options.isolateProbesToQa ? 'on' : 'off'}` : undefined,
    options.qaModel ? `qaModel=${verificationQaModelLabel(options.qaModel)}` : undefined,
    options.qaBrowser ? verificationBrowserSummary(options.qaBrowser) : undefined,
  ].filter(Boolean);
  return parts.length ? `Options: ${parts.join(' · ')}` : undefined;
}

export function verificationBrowserSummary(browser: VerificationQaBrowser): string {
  const {
    server,
    engine,
    headless,
    baseUrl,
    cdpEndpoint,
    viewports,
    executablePath,
    profileMode,
    ignoreHttpsErrors,
    device,
  } = browser;
  const safe = (value: string) => single(value.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' '), 160);
  const urlLabel = (url: string) => safe(url.split(/[?#]/, 1)[0]!);
  const launch = headless === undefined ? '' : headless ? '(headless)' : '(headed)';
  return [
    `browser=${safe(server && server !== 'auto' ? `${server}/${engine ?? 'auto'}` : (engine ?? 'auto'))}${launch}`,
    baseUrl && `url=${urlLabel(baseUrl)}`,
    cdpEndpoint && `cdp=${urlLabel(cdpEndpoint)}`,
    viewports?.length && `viewports=${viewports.map(({width, height}) => `${width}x${height}`).join(',')}`,
    executablePath && `executable=${safe(executablePath)}`,
    profileMode && `profile=${safe(profileMode)}`,
    ignoreHttpsErrors !== undefined && `https-errors=${ignoreHttpsErrors ? 'on' : 'off'}`,
    device && `device=${safe(device)}`,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** `accountId:modelId`, or the bare model ID when the QA model follows the session account. */
export function verificationQaModelLabel(model: VerificationQaModel): string {
  return single(model.accountId ? `${model.accountId}:${model.modelId}` : model.modelId, 120);
}

/** `QA Subagent: probing step 2/6 · browser_click — Clicking checkout button` while a QA run is live. */
export function verificationQaActivityLine(verdict: VerificationVerdict | null | undefined): string | undefined {
  const activity = verdict?.stopReason === 'in_progress' ? verdict.qaActivity : undefined;
  if (!activity) return undefined;
  const tool = activity.tool ? single(activity.tool, 40) : '';
  const detail = activity.detail ? single(activity.detail, 160) : '';
  return `QA Subagent: ${activity.phase} step ${activity.step}/${activity.maxSteps}${tool ? ` · ${tool}` : ''}${detail ? ` — ${detail}` : ''}`;
}

/** `src/cart.ts:42 · evidence ev-3` for a QA finding; empty when the finding cites neither. */
export function verificationQaFindingLocation(finding: VerificationQaFinding): string {
  const file = finding.file ?? finding.candidateModule;
  return [
    file ? `${single(file, 200)}${finding.line !== undefined ? `:${finding.line}` : ''}` : undefined,
    finding.evidenceId ? `evidence ${single(finding.evidenceId, 160)}` : undefined,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** `Progress: R0 0/2 → R1 1/2 → R2 2/2`, shown once a turn has at least two rounds. */
export function verificationProgressLine(rounds: readonly VerificationRoundDelta[] | undefined): string | undefined {
  if (!rounds || rounds.length < 2) return undefined;
  return `Progress: ${rounds.map(round => `R${round.round} ${round.passed}/${round.required}`).join(' → ')}`;
}

/** Notice for a freshness check that settled after a resume; undefined when nothing needs attention. */
export function verificationDriftNotice(freshness: VerificationFreshness | undefined): string | undefined {
  if (freshness === 'changed')
    return 'The workspace changed after the last verification of this session. Run /verify check for mechanical checks or /verify rerun for a full review.';
  if (freshness === 'unavailable')
    return 'Could not confirm that the last verification still applies to this workspace. Run /verify check or /verify rerun.';
  return undefined;
}

/** One line for `/verify status`: checked or not, met or not, and whether it is still fresh. */
export function verificationStatusNotice(snapshot: VerificationSnapshot): string {
  const status = projectVerificationCheckStatus(snapshot);
  const prefix = `Verification ${snapshot.mode}`;
  if (status.state === 'unchecked') {
    const resumed = formatResumeVerificationNotice(snapshot);
    return resumed ? `${prefix} · not checked · ${resumed}` : `${prefix} · not checked yet in this session.`;
  }
  const summary = formatResumeVerificationNotice(snapshot) ?? status.detail;
  const freshness = snapshot.freshness ? ` · workspace ${snapshot.freshness}` : '';
  return `${prefix} · ${status.shortLabel}${freshness} · ${status.needsAction ? summary : summary.replace(RESUME_HINT, '')}`;
}

/** Compact `/sessions` detail line, e.g. `Verification: strict · pass (2/2)`. */
export function sessionVerificationLine(verification: SessionSummary['verification']): string | undefined {
  if (!verification) return undefined;
  const stopped =
    verification.stopReason === 'interrupted' || verification.stopReason === 'cancelled'
      ? ` · ${verification.stopReason}`
      : '';
  return `Verification: ${verification.mode} · ${verification.status} (${verification.passed}/${verification.required})${stopped}`;
}

function rerunTargets(snapshot: VerificationSnapshot, criterionId?: string): VerificationCriterion[] | string {
  const verdict = snapshot.verdict;
  const binding = verdict?.criteria.filter(criterion => criterion.binding) ?? [];
  if (criterionId !== undefined) {
    const found = binding.find(criterion => criterion.id === criterionId);
    if (found) return [found];
    if (verdict?.criteria.some(criterion => criterion.id === criterionId))
      return `Criterion "${criterionId}" is a model proposal, not a binding user requirement.`;
    return `Unknown verification criterion "${criterionId}". Open /verify to see criterion ids.`;
  }
  const unmet = binding.filter(criterion => criterion.status !== 'pass');
  return unmet.length ? unmet : binding;
}

/** A concise follow-up turn that asks the agent to re-establish fresh evidence. String errors are user notices. */
export function verificationRerunPrompt(
  snapshot: VerificationSnapshot,
  criterionId?: string,
): {prompt: string} | {error: string} {
  if (snapshot.mode === 'off')
    return {error: 'Verification is off for this session. Use /verify light|strict|adaptive before /verify rerun.'};
  const targets = rerunTargets(snapshot, criterionId);
  if (typeof targets === 'string') return {error: targets};
  const status = projectVerificationCheckStatus(snapshot);
  const verdict = snapshot.verdict;
  // The status projection can display a model-written QA summary. Only use host facts in a rerun prompt.
  const reason =
    status.state === 'needs_recheck'
      ? ` ${status.detail}`
      : verdict && status.state === 'unmet'
        ? ` ${verdict.passed}/${verdict.required} criteria passed.`
        : '';
  const qa = verdict?.exploratory;
  const incompleteQa =
    qa?.status === 'unknown' ||
    qa?.scenariosRun === 0 ||
    (verdict && ['budget', 'unavailable', 'interrupted', 'cancelled'].includes(verdict.stopReason));
  const qaInstructions = [
    'Run verify_qa when available. For web apps, start a loopback dev/preview server if needed.',
    "Clearly explain the verification and QA results and any findings in the user's language, using the original request or conversation as a guide.",
  ];
  const lines = targets
    .slice(0, RERUN_CRITERIA_LIMIT)
    .map(criterion => `- [${safeCriterionId(criterion.id) || 'criterion'}] (last status: ${criterion.status})`);
  const more = targets.length > RERUN_CRITERIA_LIMIT ? [`- …and ${targets.length - RERUN_CRITERIA_LIMIT} more`] : [];
  return {
    prompt: [
      targets.length
        ? `Re-verify the previous request in this session.${reason}`
        : 'Re-verify the current changes in this session.',
      ...(incompleteQa
        ? [
            'The previous verification or QA run was incomplete or encountered an error. Retry QA with fresh observations.',
          ]
        : []),
      targets.length
        ? 'Re-check these binding acceptance criteria with fresh evidence against the current codebase and fix any issues found:'
        : 'Verify the current changes with fresh evidence and fix any real issues found.',
      ...lines,
      ...more,
      ...qaInstructions,
    ].join('\n'),
  };
}

const evidenceIcons = {pass: '✔', fail: '✗', unknown: '◌', blocked: '⚠'} as const;

/** Full report of the session verification snapshot for `/verify report [md|json]`. */
export function verificationReport(snapshot: VerificationSnapshot, format: 'md' | 'json'): string {
  const status = projectVerificationCheckStatus(snapshot);
  if (format === 'json')
    return JSON.stringify(
      {
        mode: snapshot.mode,
        settingsMode: snapshot.settingsMode,
        check: status,
        ...(snapshot.freshness ? {freshness: snapshot.freshness} : {}),
        ...(snapshot.resumedFromMode ? {resumedFromMode: snapshot.resumedFromMode} : {}),
        ...(snapshot.options ? {options: snapshot.options} : {}),
        ...(snapshot.rounds ? {rounds: snapshot.rounds} : {}),
        ...verificationQaJson(snapshot),
        verdict: snapshot.verdict,
      },
      null,
      2,
    );
  const verdict = snapshot.verdict;
  const out = [
    '# Verification report',
    '',
    `- Mode: ${snapshot.mode} (default ${snapshot.settingsMode}${snapshot.resumedFromMode ? `, resumed from ${snapshot.resumedFromMode}` : ''})`,
    `- ${verificationStatusLine(snapshot)}`,
  ];
  if (snapshot.freshness) out.push(`- Freshness: ${snapshot.freshness}`);
  const options = verificationOptionsLine(snapshot.options);
  if (options) out.push(`- ${options}`);
  if (!verdict) {
    out.push('', 'No verdict for this session yet.');
    return out.join('\n');
  }
  out.push(
    `- Verdict: ${verdict.status} · ${verdict.stopReason} · ${verdict.passed}/${verdict.required} user requirements passed (${verdict.mode})`,
    `- Turn: ${verdict.turnId}`,
  );
  if (verdict.correctionRounds !== undefined)
    out.push(
      `- Rounds: ${verdict.correctionRounds}${verdict.maxCorrectionRounds !== undefined ? `/${verdict.maxCorrectionRounds}` : ''}`,
    );
  const progress = verificationProgressLine(snapshot.rounds);
  if (progress) out.push(`- ${progress}`);
  out.push(
    `- Budget: ${verdict.budget.used.steps} extra requests · ${verdict.budget.used.toolCalls} extra tool calls · ${verdict.budget.used.tokens} reported tokens`,
  );
  if (verdict.criteria.length) {
    const evidence = new Map(verdict.evidence.map(item => [item.id, item]));
    out.push('', '## Criteria');
    for (const criterion of verdict.criteria) {
      out.push(
        '',
        `### ${evidenceIcons[criterion.status]} ${single(criterion.text)} (\`${criterion.id}\`)`,
        `- ${criterion.binding ? 'Requirement' : 'Proposal from'} ${criterion.sourceId} · ${criterion.status}`,
      );
      if (criterion.reason) out.push(`- Reason: ${single(criterion.reason)}`);
      for (const id of criterion.evidenceIds) {
        const item = evidence.get(id);
        if (!item) continue;
        out.push(
          `- Evidence ${evidenceIcons[item.status]}${item.probe ? ` ${item.probe.kind}` : ''}${item.stale ? ' (outdated)' : ''}${item.flaky ? ' (flaky)' : ''}: ${single(item.reason)}`,
        );
      }
      for (const oracle of criterion.oracles)
        if (oracle.status !== 'pinned') out.push(`- Oracle ${oracle.path}: ${oracle.status}`);
    }
  }
  if (verdict.diagnostic) {
    const {symptoms, candidateModules} = verdict.diagnostic;
    if (symptoms.length) out.push('', '## Observed evidence', ...symptoms.map(symptom => `- ${single(symptom)}`));
    if (candidateModules.length) out.push('', '## Candidate modules', ...candidateModules.map(path => `- ${path}`));
  }
  if (verdict.reviewer)
    out.push(
      '',
      '## Independent review',
      `- ${verdict.reviewer.status}: ${single(verdict.reviewer.summary)}`,
      ...(verdict.reviewer.note ? [`- Note: ${single(verdict.reviewer.note)}`] : []),
    );
  const activity = verificationQaActivityLine(verdict);
  if (verdict.exploratory || activity) out.push('', '## Exploratory verification');
  if (activity) out.push(`- ${activity}`);
  if (verdict.exploratory) {
    const {mode, blocking, findings} = verdict.exploratory;
    const qa = [
      mode ? `QA ${mode}` : undefined,
      blocking !== undefined ? (blocking ? 'blocking' : 'advisory') : undefined,
    ]
      .filter(Boolean)
      .join(', ');
    out.push(
      `- ${verdict.exploratory.status} (${verdict.exploratory.scenariosRun}/${verdict.exploratory.scenariosPlanned} scenarios${qa ? `, ${qa}` : ''}): ${single(verdict.exploratory.summary)}`,
    );
    if (findings?.length)
      out.push(
        '',
        '### QA findings',
        ...findings.map(finding => {
          const location = verificationQaFindingLocation(finding);
          return `- [${finding.severity}] ${single(finding.scenario)}: ${single(finding.symptom)}${location ? ` (${location})` : ''}`;
        }),
      );
  }
  return out.join('\n');
}

/** QA settings and findings, surfaced on their own so JSON consumers need not dig through the verdict. */
function verificationQaJson(snapshot: VerificationSnapshot) {
  const options = snapshot.options;
  const exploratory = snapshot.verdict?.exploratory;
  const activity = snapshot.verdict?.stopReason === 'in_progress' ? snapshot.verdict.qaActivity : undefined;
  const qa = {
    ...(options?.qaSubagent !== undefined ? {qaSubagent: options.qaSubagent} : {}),
    ...(options?.qaBlocking !== undefined ? {qaBlocking: options.qaBlocking} : {}),
    ...(options?.qaModel ? {qaModel: options.qaModel} : {}),
    ...(options?.qaBrowser ? {browser: options.qaBrowser} : {}),
    ...(options?.isolateProbesToQa !== undefined ? {isolateProbesToQa: options.isolateProbesToQa} : {}),
    ...(exploratory?.mode ? {mode: exploratory.mode} : {}),
    ...(exploratory?.blocking !== undefined ? {blocking: exploratory.blocking} : {}),
    ...(activity ? {activity} : {}),
    ...(exploratory?.findings?.length ? {findings: exploratory.findings} : {}),
  };
  return Object.keys(qa).length ? {qa} : {};
}
