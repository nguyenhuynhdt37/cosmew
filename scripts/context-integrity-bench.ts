import {contextIntegrityScenarios, measureContextIntegrity} from '../tests/fixtures/context-integrity';

type ScenarioMetrics = Awaited<ReturnType<typeof measureContextIntegrity>>;
const rows: ScenarioMetrics[] = [];
for (const scenario of contextIntegrityScenarios) {
  const row = await measureContextIntegrity(scenario);
  rows.push(row);
  console.log(JSON.stringify(row));
}

const sum = (field: (row: ScenarioMetrics) => number) => rows.reduce((total, row) => total + field(row), 0);
const requirements = sum(row => row.requirements.required);
const retained = sum(row => row.requirements.present);
const evidence = sum(row => row.evidence.required);
const correct = sum(row => row.evidence.correct);
console.log(
  JSON.stringify({
    totals: {
      scenarios: rows.length,
      passed: rows.filter(row => row.verdict === 'PASS').length,
      requirementRetentionRate: retained / requirements,
      evidenceCorrectnessRate: correct / evidence,
      requirements: {required: requirements, present: retained},
      evidence: {required: evidence, correct},
      inputTokens: sum(row => row.inputTokens),
      serializedLedgerTokens: sum(row => row.serializedLedgerTokens),
      compactions: sum(row => row.compactions),
      ledgerTokens: {
        requiredConstraints: sum(row => row.ledgerTokens.requiredConstraints),
        evidenceDetail: sum(row => row.ledgerTokens.evidenceDetail),
        requirementSource: sum(row => row.ledgerTokens.requirementSource),
      },
    },
  }),
);
