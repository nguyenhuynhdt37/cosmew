import {beforeAll, describe, expect, test} from 'bun:test';
import {contextIntegrityScenarios, measureContextIntegrity} from '../fixtures/context-integrity';

// Flip each entry to a plain test after R05 satisfies the wire oracle.
const expectedFailures = new Set([
  'C01', // C01: both early constraints disappear after compaction.
  'C02', // C02: the failed check disappears and the handoff claims success.
  'C03', // C03: the superseded requirement remains as a standalone user message.
  'C06', // C06: the target receives a partial request instead of a typed refusal.
  'C01-long', // C01-long: the last clause is clipped.
  'C02-fallback-long', // C02-fallback-long: the diagnostic is clipped.
  'C01-resume', // C01-resume: reopening restores the lossy checkpoint.
  'C02-resume', // C02-resume: reopening restores the contradictory handoff.
]);

for (const scenario of contextIntegrityScenarios) {
  describe(scenario.id, () => {
    let row: Awaited<ReturnType<typeof measureContextIntegrity>>;
    // Fixture and path assertions run outside Bun's expected-failure inversion.
    beforeAll(async () => {
      row = await measureContextIntegrity(scenario);
    });

    const acceptance = expectedFailures.has(scenario.id) ? test.failing : test;
    acceptance(scenario.description, () => {
      if (scenario.mustRefuse) {
        expect(row.finalOutcome).toBe('CONTEXT_LIMIT');
        return;
      }
      expect({
        missing: row.missing,
        staleOrWrongEvidence: row.staleOrWrongEvidence,
        supersededRequirementsInFinalRequest: row.supersededRequirementsInFinalRequest,
      }).toEqual({
        missing: [],
        staleOrWrongEvidence: [],
        supersededRequirementsInFinalRequest: [],
      });
    });
  });
}
