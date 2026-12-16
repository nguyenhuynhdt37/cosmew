import {describe, expect, test} from 'bun:test';
import {PERMISSION_MODES} from './cosmew-theme';
import {POLICY_SCENARIOS, TOOL_DISPATCHER_STAGES, evaluatePolicyScenario} from './policy-playground';

const VIETNAMESE_DIACRITIC_RE = /[àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ]/i;

describe('ToolDispatcher Policy Playground (9-stage invariants)', () => {
  test('defines all 9 canonical ToolDispatcher stages in bilingual form with zero leaked diacritics in EN', () => {
    expect(TOOL_DISPATCHER_STAGES.map(stage => stage.id)).toEqual([
      'validate',
      'normalize',
      'hooks',
      'policy',
      'approval',
      'revalidate',
      'execute',
      'redact',
      'record',
    ]);
    for (const stage of TOOL_DISPATCHER_STAGES) {
      expect(stage.label.en.trim().length).toBeGreaterThan(0);
      expect(stage.label.vi.trim().length).toBeGreaterThan(0);
      expect(VIETNAMESE_DIACRITIC_RE.test(stage.label.en)).toBe(false);
      expect(VIETNAMESE_DIACRITIC_RE.test(stage.summary.en)).toBe(false);
    }
  });

  test('evaluates all 5 security scenarios across all permission modes and sandbox flags deterministically', () => {
    for (const scenario of POLICY_SCENARIOS) {
      expect(VIETNAMESE_DIACRITIC_RE.test(scenario.label.en)).toBe(false);
      for (const mode of PERMISSION_MODES) {
        for (const sandboxEnabled of [false, true]) {
          const result = evaluatePolicyScenario(scenario.id, mode.id, sandboxEnabled);
          expect(result.steps).toHaveLength(9);
          expect(VIETNAMESE_DIACRITIC_RE.test(result.headline.en)).toBe(false);
          expect(VIETNAMESE_DIACRITIC_RE.test(result.explanation.en)).toBe(false);
          for (const step of result.steps) {
            expect(VIETNAMESE_DIACRITIC_RE.test(step.detail.en)).toBe(false);
            expect(step.detail.vi.trim().length).toBeGreaterThan(0);
          }
        }
      }
    }
  });

  test('enforces core Cosmew security invariants across modes', () => {
    // ~/.ssh luôn bị chặn cứng bất kể chế độ
    for (const mode of ['default', 'acceptEdits', 'plan'] as const) {
      const readSecret = evaluatePolicyScenario('secret-read', mode, true);
      expect(readSecret.verdict).toBe('deny');
      expect(readSecret.steps.find(s => s.stage.id === 'policy')?.status).toBe('deny');
      expect(readSecret.steps.find(s => s.stage.id === 'execute')?.status).toBe('skip');
    }

    // Sửa tệp trong dự án: default -> ask, acceptEdits -> allow, plan -> deny
    expect(evaluatePolicyScenario('workspace-edit', 'default', false).verdict).toBe('ask');
    expect(evaluatePolicyScenario('workspace-edit', 'acceptEdits', false).verdict).toBe('allow');
    expect(evaluatePolicyScenario('workspace-edit', 'plan', false).verdict).toBe('deny');

    // Ghi .env.local (ADR 0191): acceptEdits KHÔNG được bỏ qua bước hỏi duyệt
    expect(evaluatePolicyScenario('secret-write', 'acceptEdits', false).verdict).toBe('ask');
    expect(evaluatePolicyScenario('secret-write', 'plan', false).verdict).toBe('deny');

    // Lệnh shell ở default & acceptEdits đều hỏi duyệt và phản ánh đúng trạng thái sandbox
    const bashOff = evaluatePolicyScenario('bash-test', 'acceptEdits', false);
    const bashOn = evaluatePolicyScenario('bash-test', 'acceptEdits', true);
    expect(bashOff.verdict).toBe('ask');
    expect(bashOn.verdict).toBe('ask');
    expect(bashOff.headline.en).toContain('Sandbox OFF');
    expect(bashOn.headline.en).toContain('OS Sandbox');
    expect(evaluatePolicyScenario('bash-test', 'plan', true).verdict).toBe('deny');

    // Luật nới từ repo chưa duyệt SHA-256 không bao giờ tự allow
    expect(evaluatePolicyScenario('untrusted-repo', 'default', false).verdict).toBe('ask');
    expect(evaluatePolicyScenario('untrusted-repo', 'acceptEdits', false).verdict).toBe('ask');
    expect(evaluatePolicyScenario('untrusted-repo', 'plan', false).verdict).toBe('deny');
  });
});
