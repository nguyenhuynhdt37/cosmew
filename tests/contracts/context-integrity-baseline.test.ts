import {beforeAll, describe, expect, test} from 'bun:test';
import {contextIntegrityScenarios, measureContextIntegrity} from '../fixtures/context-integrity';

for (const scenario of contextIntegrityScenarios) {
  describe(scenario.id, () => {
    let row: Awaited<ReturnType<typeof measureContextIntegrity>>;
    beforeAll(async () => {
      row = await measureContextIntegrity(scenario);
    });

    test(scenario.description, () => {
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
