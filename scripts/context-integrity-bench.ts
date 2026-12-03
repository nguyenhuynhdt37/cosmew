import {estimateTextTokens} from '@cosmew/contracts';
import {contextIntegrityScenarios, measureContextIntegrity} from '../tests/fixtures/context-integrity';

type ScenarioMetrics = Awaited<ReturnType<typeof measureContextIntegrity>>;
const rows: ScenarioMetrics[] = [];
for (const scenario of contextIntegrityScenarios) {
  let inputTokens = 0;
  let serializedLedgerTokens = 0;
  let detailTokens = 0;
  const integrity = await measureContextIntegrity({
    ...scenario,
    async play(h) {
      const result = await scenario.play(h);
      const {request, evidenceDetail} = result;
      if (request) {
        const messages = request.messages.map(message => JSON.stringify(message));
        inputTokens = estimateTextTokens(JSON.stringify(request.tools ?? []) + '\n' + messages.join('\n'));
        serializedLedgerTokens = estimateTextTokens(
          request.messages
            .filter(message => message.content?.startsWith('[Cosmew continuation ledger'))
            .map(message => JSON.stringify(message))
            .join(''),
        );
      }
      detailTokens = estimateTextTokens(evidenceDetail ?? '');
      return result;
    },
  });
  const row = {
    ...integrity,
    inputTokens,
    serializedLedgerTokens,
    ledgerTokens: {
      requiredConstraints: estimateTextTokens(scenario.requirements.map(item => item.text).join('\n')),
      evidenceDetail: detailTokens,
      requirementSource: estimateTextTokens(
        (scenario.requirementSources ?? scenario.requirements.map(item => item.text)).join('\n'),
      ),
    },
  };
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
