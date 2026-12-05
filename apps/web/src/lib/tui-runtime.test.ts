import {describe, expect, test} from 'bun:test';
import {
  applyTuiCompletion,
  buildPromptTurn,
  createInitialTuiState,
  executeSlashCommand,
  getTuiCompletions,
  resolvePendingApproval,
  type CommandExecutionContext,
} from './tui-runtime';

function makeContext(overrides?: Partial<CommandExecutionContext>): CommandExecutionContext {
  return {
    state: createInitialTuiState('en'),
    modeId: 'default',
    themeId: 'cosmew-dark',
    scene: 'session',
    ...overrides,
  };
}

describe('tui-runtime interactive engine', () => {
  test('autocomplete suggests slash commands, command args, @files, and $skills in EN/VI', () => {
    const rootCmds = getTuiCompletions('/', 'vi');
    expect(rootCmds.length).toBeGreaterThanOrEqual(6);
    expect(rootCmds.every(item => item.kind === 'command')).toBe(true);

    const sandboxCmds = getTuiCompletions('/sa', 'en');
    expect(sandboxCmds.map(i => i.value)).toContain('/sandbox');

    const completedModelCmd = applyTuiCompletion('/mo', {
      value: '/model',
      label: '/model <model-id>',
      hint: '',
      kind: 'command',
    });
    expect(completedModelCmd).toBe('/model ');

    const modelArgs = getTuiCompletions('/model gpt', 'en');
    expect(modelArgs.map(i => i.value)).toContain('gpt-5.2');
    expect(applyTuiCompletion('/model gp', modelArgs[0]!)).toBe('/model gpt-5.2');

    const fileMatches = getTuiCompletions('Fix @packages/security/src/tool', 'en');
    expect(fileMatches.some(f => f.value === '@packages/security/src/tool-policy.ts')).toBe(true);
    expect(applyTuiCompletion('Fix @packages/security/src/tool', fileMatches[0]!)).toBe(
      'Fix @packages/security/src/tool-policy.ts ',
    );

    const skillMatches = getTuiCompletions('Use $td', 'vi');
    expect(skillMatches.map(s => s.value)).toEqual(['$tdd']);
    expect(applyTuiCompletion('Use $td', skillMatches[0]!)).toBe('Use $tdd ');
  });

  test('executeSlashCommand handles core TUI slash commands deterministically', () => {
    const baseCtx = makeContext();

    const helpRes = executeSlashCommand('/help', baseCtx, 'en');
    expect(helpRes.nextEntries.length).toBe(2);

    const sandboxOn = executeSlashCommand('/sandbox', baseCtx, 'vi');
    expect(sandboxOn.nextSandboxEnabled).toBe(true);
    const sandboxOff = executeSlashCommand(
      '/sandbox',
      makeContext({state: {...baseCtx.state, sandboxEnabled: true}}),
      'vi',
    );
    expect(sandboxOff.nextSandboxEnabled).toBe(false);

    const modelRes = executeSlashCommand('/model gpt-5.2', baseCtx, 'en');
    expect(modelRes.nextModelId).toBe('gpt-5.2');

    const effortRes = executeSlashCommand('/effort medium', baseCtx, 'en');
    expect(effortRes.nextEffort).toBe('medium');

    const compactRes = executeSlashCommand('/compact', baseCtx, 'en');
    expect(compactRes.nextPromptKb).toBeLessThan(baseCtx.state.promptKb);

    const planRes = executeSlashCommand(
      '/plan',
      makeContext({state: {...baseCtx.state, sessionGrants: ['patch+bash']}}),
      'en',
    );
    expect(planRes.nextModeId).toBe('plan');
    expect(planRes.clearSessionGrants).toBe(true);
    expect(planRes.pendingApproval).toBeNull();

    const usageRes = executeSlashCommand('/usage', baseCtx, 'en');
    expect(usageRes.nextEntries.some(e => e.kind === 'output' && e.lines.join(' ').includes('turns='))).toBe(true);

    const doctorRes = executeSlashCommand('/doctor', baseCtx, 'en');
    expect(doctorRes.nextEntries.some(e => e.kind === 'output' && e.lines.join(' ').includes('ZERO BYPASS'))).toBe(
      true,
    );

    const reviewRes = executeSlashCommand('/review', baseCtx, 'en');
    expect(reviewRes.nextEntries.some(e => e.kind === 'tool')).toBe(true);

    const agentsRes = executeSlashCommand('/agents', baseCtx, 'vi');
    expect(agentsRes.addTasks?.length).toBe(1);
    expect(agentsRes.addTasks?.[0]?.kind).toBe('subagent');

    const clearRes = executeSlashCommand('/clear', baseCtx, 'en');
    expect(clearRes.clearEntries).toBe(true);
    expect(clearRes.pendingApproval).toBeNull();
  });

  test('buildPromptTurn enforces plan, acceptEdits, default, and session grants', () => {
    // 1. Read-only question succeeds even in plan mode
    const planCtx = makeContext({modeId: 'plan'});
    const explainTurn = buildPromptTurn('Explain @packages/security/src/tool-policy.ts?', planCtx, 'en');
    expect(explainTurn.diffEntry).toBeUndefined();
    expect(explainTurn.outcomeEntry?.kind).toBe('output');
    expect(explainTurn.outcomeEntry?.kind === 'output' ? explainTurn.outcomeEntry.tone : '').toBe('neutral');

    // 2. Mutation prompt is blocked in plan mode with no pending approval
    const blockedTurn = buildPromptTurn('Patch DNS check in sandbox-proxy.ts', planCtx, 'vi');
    expect(blockedTurn.diffEntry).toBeUndefined();
    expect(blockedTurn.nextPendingApproval).toBeNull();
    expect(blockedTurn.outcomeEntry?.kind === 'output' ? blockedTurn.outcomeEntry.tone : '').toBe('error');

    // 3. acceptEdits auto-approves file diff and prompts only for bash execution
    const acceptCtx = makeContext({modeId: 'acceptEdits'});
    const acceptTurn = buildPromptTurn('Patch DNS check in sandbox-proxy.ts', acceptCtx, 'en');
    expect(acceptTurn.diffEntry?.kind).toBe('diff');
    expect(acceptTurn.nextPendingApproval?.capability).toBe('bash');

    // 4. default prompts for patch+bash, then auto-runs once session grant is recorded
    const defaultCtx = makeContext({modeId: 'default'});
    const gatedTurn = buildPromptTurn('Harden symlink check in tool-policy.ts', defaultCtx, 'en');
    expect(gatedTurn.nextPendingApproval?.capability).toBe('patch+bash');

    const grantedOutcome = resolvePendingApproval(gatedTurn.nextPendingApproval!, 'session', true, 'en');
    expect(grantedOutcome.granted).toBe('patch+bash');
    expect(grantedOutcome.entry.kind === 'output' ? grantedOutcome.entry.lines[0] : '').toContain('Seatbelt Sandbox');

    const grantedCtx = makeContext({
      modeId: 'default',
      state: {...defaultCtx.state, sandboxEnabled: true, sessionGrants: ['patch+bash']},
    });
    const autoTurn = buildPromptTurn('Harden symlink check in tool-policy.ts', grantedCtx, 'en');
    expect(autoTurn.nextPendingApproval).toBeNull();
    expect(autoTurn.outcomeEntry?.kind === 'output' ? autoTurn.outcomeEntry.tone : '').toBe('success');
    expect(autoTurn.outcomeEntry?.kind === 'output' ? autoTurn.outcomeEntry.lines[1] : '').toContain(
      'Seatbelt Sandbox',
    );
  });
});
