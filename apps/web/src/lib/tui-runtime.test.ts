import {describe, expect, test} from 'bun:test';
import {readdirSync, readFileSync, statSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {PUBLIC_AUTO_COMPACT_PCT, PUBLIC_CONTRACT_VERSION, PUBLIC_SQLITE_SCHEMA_VERSION} from './site-config';
import {
  adaptPendingApprovalForMode,
  applyTuiCompletion,
  buildPromptTurn,
  createInitialTuiState,
  executeSlashCommand,
  getTuiCompletions,
  resolvePendingApproval,
  sendSubagentFollowUp,
  type CommandExecutionContext,
  type TaskItem,
} from './tui/main';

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

    const fileMatches = getTuiCompletions('Fix @packages/security/src/policy/ma', 'en');
    expect(fileMatches.some(f => f.value === '@packages/security/src/policy/main.ts')).toBe(true);
    expect(applyTuiCompletion('Fix @packages/security/src/policy/ma', fileMatches[0]!)).toBe(
      'Fix @packages/security/src/policy/main.ts ',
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
    expect(
      doctorRes.nextEntries.some(
        e =>
          e.kind === 'output' &&
          e.lines.join(' ').includes(`Contract v${PUBLIC_CONTRACT_VERSION}`) &&
          e.lines.join(' ').includes(`SQLite v${PUBLIC_SQLITE_SCHEMA_VERSION}`),
      ),
    ).toBe(true);

    const contextRes = executeSlashCommand('/context', baseCtx, 'en');
    expect(
      contextRes.nextEntries.some(
        e => e.kind === 'output' && e.lines.join(' ').includes(`auto_compact=${PUBLIC_AUTO_COMPACT_PCT}%`),
      ),
    ).toBe(true);

    const extensionsRes = executeSlashCommand('/extensions hooks', baseCtx, 'en');
    expect(extensionsRes.nextEntries.some(e => e.kind === 'output' && e.lines.join(' ').includes('20 lifecycle'))).toBe(
      true,
    );

    const hooksRes = executeSlashCommand('/hooks', baseCtx, 'vi');
    expect(hooksRes.nextEntries.some(e => e.kind === 'output' && e.lines.join(' ').includes('20 sự kiện'))).toBe(true);

    const reviewRes = executeSlashCommand('/review', baseCtx, 'en');
    expect(reviewRes.nextEntries.some(e => e.kind === 'tool')).toBe(true);

    const agentsRes = executeSlashCommand('/agents', baseCtx, 'vi');
    expect(agentsRes.addTasks?.length).toBe(1);
    expect(agentsRes.addTasks?.[0]?.kind).toBe('subagent');

    const searchRes = executeSlashCommand('/search', baseCtx, 'en');
    expect(searchRes.nextScene).toBe('search');

    const searchTest = executeSlashCommand('/search test', baseCtx, 'vi');
    expect(searchTest.nextScene).toBe('search');
    expect(searchTest.nextWebSearch?.providers.some(p => p.lastTest?.ok)).toBe(true);

    const clearRes = executeSlashCommand('/clear', baseCtx, 'en');
    expect(clearRes.clearEntries).toBe(true);
    expect(clearRes.pendingApproval).toBeNull();
  });

  test('buildPromptTurn enforces plan, acceptEdits, default, and session grants', () => {
    // 1. Read-only question succeeds even in plan mode
    const planCtx = makeContext({modeId: 'plan'});
    const explainTurn = buildPromptTurn('Explain @packages/security/src/policy/main.ts?', planCtx, 'en');
    expect(explainTurn.diffEntry).toBeUndefined();
    expect(explainTurn.outcomeEntry?.kind).toBe('output');
    expect(explainTurn.outcomeEntry?.kind === 'output' ? explainTurn.outcomeEntry.tone : '').toBe('neutral');

    // 2. Mutation prompt is blocked in plan mode with no pending approval
    const blockedTurn = buildPromptTurn('Patch DNS check in network-policy.ts', planCtx, 'vi');
    expect(blockedTurn.diffEntry).toBeUndefined();
    expect(blockedTurn.nextPendingApproval).toBeNull();
    expect(blockedTurn.outcomeEntry?.kind === 'output' ? blockedTurn.outcomeEntry.tone : '').toBe('error');

    // 3. acceptEdits auto-approves file diff and prompts only for bash execution
    const acceptCtx = makeContext({modeId: 'acceptEdits'});
    const acceptTurn = buildPromptTurn('Patch DNS check in network-policy.ts', acceptCtx, 'en');
    expect(acceptTurn.diffEntry?.kind).toBe('diff');
    expect(acceptTurn.nextPendingApproval?.capability).toBe('bash');

    // 4. default prompts for patch+bash, then auto-runs once session grant is recorded
    const defaultCtx = makeContext({modeId: 'default'});
    const gatedTurn = buildPromptTurn('Harden symlink check in policy/main.ts', defaultCtx, 'en');
    expect(gatedTurn.nextPendingApproval?.capability).toBe('patch+bash');

    const grantedOutcome = resolvePendingApproval(gatedTurn.nextPendingApproval!, 'session', true, 'en');
    expect(grantedOutcome.granted).toBe('patch+bash');
    expect(grantedOutcome.entry.kind === 'output' ? grantedOutcome.entry.lines[0] : '').toContain('Seatbelt Sandbox');

    const grantedCtx = makeContext({
      modeId: 'default',
      state: {...defaultCtx.state, sandboxEnabled: true, sessionGrants: ['patch+bash']},
    });
    const autoTurn = buildPromptTurn('Harden symlink check in policy/main.ts', grantedCtx, 'en');
    expect(autoTurn.nextPendingApproval).toBeNull();
    expect(autoTurn.outcomeEntry?.kind === 'output' ? autoTurn.outcomeEntry.tone : '').toBe('success');
    expect(autoTurn.outcomeEntry?.kind === 'output' ? autoTurn.outcomeEntry.lines[1] : '').toContain(
      'Seatbelt Sandbox',
    );
  });

  test('acceptEdits auto-approves workspace edits and scopes approval prompts to bash', () => {
    const defaultCtx = makeContext({modeId: 'default'});
    expect(defaultCtx.state.pendingApproval?.capability).toBe('patch+bash');

    const switchRes = executeSlashCommand('/permissions acceptEdits', defaultCtx, 'en');
    expect(switchRes.nextModeId).toBe('acceptEdits');
    expect(switchRes.clearSessionGrants).toBe(true);
    expect(switchRes.pendingApproval?.capability).toBe('bash');
    expect(switchRes.pendingApproval?.alwaysRule).toBe('Bash(bun test tests/security/permission-settings.test.ts)');

    const acceptCtx = makeContext({modeId: 'acceptEdits'});
    const turn = buildPromptTurn('Patch DNS check in network-policy.ts', acceptCtx, 'vi');
    expect(turn.diffEntry?.kind).toBe('diff');
    expect(turn.outcomeEntry?.kind).toBe('output');
    expect(turn.outcomeEntry?.kind === 'output' ? turn.outcomeEntry.tone : '').toBe('neutral');
    expect(turn.nextPendingApproval?.capability).toBe('bash');
    expect(turn.nextPendingApproval?.command).toBe('bun test tests/security/sandbox-proxy.test.ts');

    const backToDefault = adaptPendingApprovalForMode(switchRes.pendingApproval ?? null, 'default');
    expect(backToDefault?.capability).toBe('patch+bash');
    expect(adaptPendingApprovalForMode(switchRes.pendingApproval ?? null, 'plan')).toBeNull();
  });

  test('always approval saves an allow rule that persists across mode transitions except plan', () => {
    const defaultCtx = makeContext({modeId: 'default'});
    const gatedTurn = buildPromptTurn('Harden symlink check in policy/main.ts', defaultCtx, 'en');
    const approval = gatedTurn.nextPendingApproval!;

    const alwaysOutcome = resolvePendingApproval(approval, 'always', false, 'en');
    expect(alwaysOutcome.granted).toBeUndefined();
    expect(alwaysOutcome.allowRule).toBe(
      'Edit(packages/security/src/policy/main.ts)+Bash(bun test tests/security/permission-settings.test.ts)',
    );
    expect(alwaysOutcome.entry.kind === 'output' ? alwaysOutcome.entry.lines[1] : '').toContain('settings.local.json');

    const savedRules = [alwaysOutcome.allowRule!];
    const defaultWithRule = makeContext({
      modeId: 'default',
      state: {...defaultCtx.state, allowRules: savedRules},
    });
    const autoDefault = buildPromptTurn('Harden symlink check in policy/main.ts', defaultWithRule, 'en');
    expect(autoDefault.nextPendingApproval).toBeNull();
    expect(autoDefault.outcomeEntry?.kind === 'output' ? autoDefault.outcomeEntry.tone : '').toBe('success');

    // Switching to acceptEdits clears sessionGrants, yet the saved allow rule still authorizes bash execution.
    const acceptWithRule = makeContext({
      modeId: 'acceptEdits',
      state: {...defaultCtx.state, sessionGrants: [], allowRules: savedRules},
    });
    const autoAccept = buildPromptTurn('Harden symlink check in policy/main.ts', acceptWithRule, 'vi');
    expect(autoAccept.nextPendingApproval).toBeNull();
    expect(autoAccept.outcomeEntry?.kind === 'output' ? autoAccept.outcomeEntry.tone : '').toBe('success');

    // Plan mode always denies mutations and shell execution before consulting allowRules.
    const planWithRule = makeContext({
      modeId: 'plan',
      state: {...defaultCtx.state, allowRules: savedRules},
    });
    const blockedPlan = buildPromptTurn('Harden symlink check in policy/main.ts', planWithRule, 'en');
    expect(blockedPlan.diffEntry).toBeUndefined();
    expect(blockedPlan.nextPendingApproval).toBeNull();
    expect(blockedPlan.outcomeEntry?.kind === 'output' ? blockedPlan.outcomeEntry.tone : '').toBe('error');
  });

  test('sendSubagentFollowUp blocks terminal subagents (completed, stopped, cancelled) with clear notices', () => {
    const baseTasks: TaskItem[] = [
      ...createInitialTuiState('en').tasks,
      {
        id: 'ag-03',
        kind: 'subagent',
        label: 'subagent',
        target: 'stopped-worker (plan)',
        status: 'stopped',
        elapsedSec: 1.5,
        logs: ['[subagent:ag-03] stopped'],
        rawPayload: '{"conversationId":"ag-03","status":"stopped"}',
      },
      {
        id: 'ag-04',
        kind: 'subagent',
        label: 'subagent',
        target: 'cancelled-worker (plan)',
        status: 'cancelled',
        elapsedSec: 0.9,
        logs: ['[subagent:ag-04] cancelled'],
        rawPayload: '{"conversationId":"ag-04","status":"cancelled"}',
      },
    ];

    for (const terminalId of ['ag-02', 'ag-03', 'ag-04']) {
      const blocked = sendSubagentFollowUp(baseTasks, terminalId, 'Check remaining edge cases', 'vi');
      expect(blocked.accepted).toBe(false);
      expect(blocked.tasks).toBe(baseTasks);
      expect(blocked.notice).toContain(terminalId);
      expect(blocked.notice).toContain('Đã chặn gửi chỉ thị');
    }

    const shellBlocked = sendSubagentFollowUp(baseTasks, 'bg-01', 'Re-run suite', 'en');
    expect(shellBlocked.accepted).toBe(false);
    expect(shellBlocked.notice).toContain('shell');

    const activeAllowed = sendSubagentFollowUp(baseTasks, 'ag-01', 'Verify IPv6 ULA range', 'en');
    expect(activeAllowed.accepted).toBe(true);
    const updated = activeAllowed.tasks.find(t => t.id === 'ag-01');
    expect(updated?.status).toBe('completed');
    expect(updated?.logs.some(line => line.includes('[user -> ag-01] Verify IPv6 ULA range'))).toBe(true);
  });

  test('apps/web/src module graph has zero circular dependencies', () => {
    const srcRoot = resolve(import.meta.dir, '..');
    const walk = (dir: string): string[] => {
      const files: string[] = [];
      for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) files.push(...walk(full));
        else if (/\.(?:ts|tsx|js|jsx|astro|mdx)$/.test(name)) files.push(full);
      }
      return files;
    };
    const files = walk(srcRoot);
    const fileSet = new Set(files);
    const resolveImport = (from: string, spec: string): string | null => {
      const base = spec.startsWith('@/')
        ? join(srcRoot, spec.slice(2))
        : spec.startsWith('.')
          ? resolve(dirname(from), spec)
          : null;
      if (!base) return null;
      for (const cand of [
        base,
        `${base}.ts`,
        `${base}.tsx`,
        `${base}.js`,
        `${base}.astro`,
        join(base, 'index.ts'),
        join(base, 'index.tsx'),
      ]) {
        if (fileSet.has(cand)) return cand;
      }
      return null;
    };

    const graph = new Map<string, string[]>();
    for (const file of files) {
      const edges = new Set<string>();
      const source = readFileSync(file, 'utf8');
      for (const match of source.matchAll(/(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?from\s+)?['"]([^'"]+)['"]/g)) {
        const target = resolveImport(file, match[1]!);
        if (target) edges.add(target);
      }
      graph.set(file, [...edges]);
    }

    const visited = new Set<string>();
    const stack = new Set<string>();
    const trail: string[] = [];
    const cycles: string[] = [];
    const dfs = (node: string) => {
      visited.add(node);
      stack.add(node);
      trail.push(node);
      for (const next of graph.get(node) ?? []) {
        if (!visited.has(next)) dfs(next);
        else if (stack.has(next)) {
          const idx = trail.indexOf(next);
          cycles.push([...trail.slice(idx), next].map(p => p.slice(srcRoot.length + 1)).join(' -> '));
        }
      }
      trail.pop();
      stack.delete(node);
    };
    for (const file of files) if (!visited.has(file)) dfs(file);
    expect(cycles, cycles.join('\n')).toEqual([]);
  });
});
