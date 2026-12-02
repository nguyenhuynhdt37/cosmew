import {
  recoveredVerification,
  isBlockingVerificationQaFailure,
  type RecoveredConversation,
  type SessionSummary,
  type ToolPort,
  type VerificationCriterion,
  type VerificationEvidence,
} from '@cosmew/contracts';
import type {FutrynBackendPorts} from '@cosmew/sdk';
import type {WorkspaceFingerprint, WorkspaceFingerprintPort} from '@cosmew/workspace';

type FreshnessCheck = NonNullable<FutrynBackendPorts['checkVerificationFreshness']>;
type Recheck = NonNullable<FutrynBackendPorts['recheckVerification']>;
type ReadOracle = NonNullable<ToolPort['verificationOracle']>;

export function sessionVerification(recovery?: RecoveredConversation): SessionSummary['verification'] {
  const verdict = recoveredVerification(recovery);
  if (!verdict) return;
  const {mode, status, passed, required, stopReason} = verdict;
  return {mode, status, passed, required, stopReason};
}

function comparable(sample: WorkspaceFingerprint) {
  return sample.coverage === 'complete' || sample.coverage === 'partial';
}

export function createVerificationSessionChecks(
  fingerprint: () => WorkspaceFingerprintPort,
  readOracle: ReadOracle,
  invoke: ToolPort['invoke'],
): {checkFreshness: FreshnessCheck; recheck: Recheck} {
  const capture = (paths: string[], signal: AbortSignal) =>
    fingerprint().capture(paths, readOracle, AbortSignal.any([signal, AbortSignal.timeout(1500)]));

  return {
    async checkFreshness(input, signal) {
      if (input.hasRuntimeEvidence) return 'changed';
      if (!input.workspaceDigest) return 'unavailable';
      const current = await capture(input.pinnedOracles, signal);
      if (signal.aborted || !comparable(current) || (input.coverage && input.coverage !== current.coverage))
        return 'unavailable';
      return current.digest === input.workspaceDigest ? 'current' : 'changed';
    },

    async recheck({verdict: prior, criterionId}, signal = new AbortController().signal) {
      const verdict = structuredClone(prior);
      const qaBlocked = isBlockingVerificationQaFailure(prior.exploratory);
      const candidates = verdict.criteria.filter(
        c =>
          c.binding &&
          typeof c.commands?.[0] === 'string' &&
          !c.runtime &&
          !c.writePath &&
          !c.writePaths?.length &&
          !c.unresolvedProse &&
          !c.modelProposedCheck &&
          (c.commandGroups?.length ?? 1) === 1 &&
          (criterionId === undefined || c.id === criterionId),
      );
      if (!candidates.length)
        return {verdict, ran: 0, skippedReason: 'No standalone mechanical command is available. Use /verify rerun.'};

      const pinnedPaths = [...new Set(verdict.criteria.flatMap(c => c.oracles.filter(o => o.digest).map(o => o.path)))];
      const initial = await capture(pinnedPaths, signal);
      signal.throwIfAborted();
      let latest = initial;
      const workspaceChanged = !comparable(initial) || initial.digest !== prior.workspaceDigest;
      const newEvidence: VerificationEvidence[] = [];
      const checked = new Set<string>();
      const replacedEvidence = new Set<string>();
      const markChecked = (criterion: VerificationCriterion) => {
        checked.add(criterion.id);
        for (const id of criterion.evidenceIds) replacedEvidence.add(id);
      };
      let ran = 0;
      let skippedReason: string | undefined;
      for (const criterion of candidates) {
        signal.throwIfAborted();
        const command = criterion.commands![0]!;
        const checkOracles = async () => {
          let trusted = criterion.oracles.length > 0 || (!workspaceChanged && initial.coverage === 'complete');
          for (const oracle of criterion.oracles) {
            const current = oracle.digest && (await readOracle(oracle.path, signal));
            if (current && (current.digest !== oracle.digest || current.canonicalPath !== oracle.canonicalPath))
              oracle.status = 'modified';
            if (oracle.status === 'modified' || !current) trusted = false;
          }
          signal.throwIfAborted();
          return trusted;
        };
        if (!(await checkOracles())) {
          markChecked(criterion);
          criterion.evidenceIds = [];
          criterion.status = 'unknown';
          criterion.reason = 'A verification oracle changed or could not be confirmed.';
          skippedReason = 'A verification oracle changed or could not be confirmed. Use /verify rerun.';
          continue;
        }
        const id = crypto.randomUUID();
        const result = await invoke(
          {id, name: 'exec_command', input: {cmd: command, yield_time_ms: 120_000, timeout_ms: 120_000}},
          signal,
          undefined,
          undefined,
          {propose: async () => false},
        );
        signal.throwIfAborted();
        if (result.status !== 'ok') {
          skippedReason = 'The command was blocked or unavailable under the current tool policy. Use /verify rerun.';
          continue;
        }
        ran++;
        markChecked(criterion);
        latest = await capture(pinnedPaths, signal);
        const stable = comparable(initial) && comparable(latest) && initial.digest === latest.digest;
        const trusted = await checkOracles();
        const probe = result.verification?.probe;
        const observation = probe?.kind === 'command' ? probe.observation : undefined;
        const tests = observation?.tests;
        const empty = tests && tests.passed === 0 && tests.failed === 0;
        const status =
          result.exitCode == null || !stable || !trusted
            ? 'unknown'
            : result.exitCode !== 0 || tests?.failed || observation?.runtimeErrors?.length
              ? 'fail'
              : empty
                ? 'unknown'
                : 'pass';
        const reason = !trusted
          ? 'A verification oracle changed during the check.'
          : !stable
            ? 'The workspace could not be confirmed unchanged during the check.'
            : result.exitCode == null
              ? 'The command did not return a completed exit code.'
              : result.exitCode !== 0
                ? `The command exited with code ${result.exitCode}.`
                : tests?.failed
                  ? `The test runner reported ${tests.failed} failed tests.`
                  : observation?.runtimeErrors?.length
                    ? 'The command reported a runtime error.'
                    : empty
                      ? 'No tests executed.'
                      : 'The command exited with code 0.';
        Object.assign(criterion, {status, reason, evidenceIds: [id]});
        delete criterion.flaky;
        delete criterion.authorizedTestEdits;
        newEvidence.push({
          id,
          callId: result.callId,
          kind: 'check',
          generation: prior.generation,
          stale: !stable,
          status,
          reason,
          command,
          ...(result.exitCode == null ? {} : {exitCode: result.exitCode}),
          ...(result.evidenceDigest ? {digest: result.evidenceDigest} : {}),
          ...(result.evidenceOutputId ? {outputId: result.evidenceOutputId} : {}),
          ...(probe ? {probe} : {}),
        });
        if (!stable) break;
      }
      if (!ran && !checked.size) return {verdict: prior, ran, skippedReason};

      const changedDuringCheck = initial.digest !== latest.digest;
      const invalidate = workspaceChanged || changedDuringCheck;
      const runtime = new Set(prior.evidence.filter(e => e.probe && e.probe.kind !== 'command').map(e => e.id));
      const stale = (c: VerificationCriterion) =>
        !checked.has(c.id) && (invalidate || c.evidenceIds.some(id => runtime.has(id)));
      for (const c of verdict.criteria) {
        if (stale(c)) {
          c.status = 'unknown';
          c.reason = 'The recorded evidence requires a fresh check.';
        }
      }
      verdict.evidence = [
        ...verdict.evidence.map(e =>
          invalidate || runtime.has(e.id) || replacedEvidence.has(e.id) ? {...e, stale: true} : e,
        ),
        ...newEvidence,
      ];
      const binding = verdict.criteria.filter(c => c.binding);
      verdict.passed = binding.filter(c => c.status === 'pass').length;
      verdict.status = binding.some(c => c.status === 'fail')
        ? 'fail'
        : binding.some(c => c.status === 'blocked')
          ? 'blocked'
          : verdict.required > 0 && verdict.passed === verdict.required
            ? 'pass'
            : 'unknown';
      if (qaBlocked && !invalidate) {
        verdict.status = 'fail';
        skippedReason ??= 'An unresolved QA finding requires a full review. Use /verify rerun.';
      } else {
        if (qaBlocked && verdict.status === 'pass') {
          verdict.status = 'unknown';
          skippedReason ??= 'The workspace changed since QA reported a failure. Use /verify rerun.';
        }
        delete verdict.exploratory;
      }
      verdict.stopReason = verdict.status === 'pass' ? 'verified' : 'reported';
      delete verdict.diagnostic;
      delete verdict.reviewer;
      if (ran) {
        verdict.workspaceCoverage = latest.coverage;
        if (comparable(latest)) verdict.workspaceDigest = latest.digest;
        else delete verdict.workspaceDigest;
      }
      return {
        verdict,
        ran,
        skippedReason,
        ...(ran
          ? {freshness: comparable(latest) ? 'current' : 'unavailable'}
          : workspaceChanged
            ? {freshness: comparable(initial) ? 'changed' : 'unavailable'}
            : {}),
      };
    },
  };
}
