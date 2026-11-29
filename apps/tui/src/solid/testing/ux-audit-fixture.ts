import {defaultAppearance, type ScheduledJobEvent, type ToolResult, type WorkspaceDiffReport} from '@cosmew/contracts';
import type {FutrynBackendPorts} from '@cosmew/sdk';
import {dialogFixture, selection, session} from '../../core/features/picker/test-fixture';
import {ThemeEngine} from '../../theme/theme';

export const auditTime = '2026-11-29T10:00:00Z';
const file = 'src/parser.ts';
const before = 'const limit = 3;';
const after = 'const limit = 5;';

export const editResult: ToolResult = {
  callId: 'edit-parser',
  name: 'edit',
  status: 'ok',
  content: JSON.stringify({
    changes: [{path: file, action: 'update', diff: `@@ -7,1 +7,1 @@\n-${before}\n+${after}`}],
  }),
};

const diff: WorkspaceDiffReport = {
  workspace: '/fixture',
  gitAvailable: true,
  state: 'ready',
  capabilities: {session: {available: true}, uncommitted: {available: true}, branch: {available: true}},
  totalAdditions: 1,
  totalDeletions: 1,
  files: [
    {
      path: file,
      status: 'modified',
      layer: 'unstaged',
      additions: 1,
      deletions: 1,
      lines: [
        {type: 'del', oldLine: 7, newLine: null, content: before},
        {type: 'add', oldLine: null, newLine: 7, content: after},
      ],
    },
  ],
};

export function auditFixture(overrides: Partial<FutrynBackendPorts> = {}, firstRun = false) {
  const completed: string[] = [];
  let appearance = defaultAppearance();
  appearance.animations.reducedMotion = true;
  const fixture = dialogFixture({
    ...(firstRun ? {listAccounts: () => [], resolveSelection: () => null} : {}),
    appearanceStore: {
      read: () => appearance,
      write: patch => {
        appearance = {...appearance, ...patch, animations: {...appearance.animations, ...patch.animations}};
      },
      onboardingState: () => ({completed: [...completed], hasStoredTheme: false}),
      completeOnboardingStep: step => completed.push(step),
    },
    validateAccount: async () => ({models: 1, validation: 'Audit fixture'}),
    startSession: () => ({id: session.id, selection, messages: []}),
    listSessions: () => [
      {...session, title: 'Fix parser validation', preview: 'Review the parser limit', updatedAt: auditTime},
      {...session, id: '33333333-3333-4333-8333-333333333333', title: 'Review test coverage', messageCount: 3},
    ],
    listWorkspaceFiles: () => [file, 'src/parser.test.ts', 'src/parser-options.ts'],
    getWorkspaceDiff: options => ({...diff, base: options?.base}),
    agentTypes: () => ({
      types: [{name: 'explore', source: 'builtin', description: 'Read files', tools: ['read']}],
      warnings: [],
      errors: [],
    }),
    skills: () => ({
      skills: [
        {
          path: '/fixture/.cosmew/skills/review/SKILL.md',
          directory: '/fixture/.cosmew/skills/review',
          shortPath: '.cosmew/skills/review/SKILL.md',
          name: 'review',
          description: 'Review changes for regressions',
          source: 'project',
          disableModelInvocation: false,
        },
      ],
      warnings: [],
      errors: [],
    }),
    memories: () => [
      {
        name: 'parser-layout',
        description: 'Parser ownership and test locations',
        type: 'project',
        usage_count: 2,
        last_usage: auditTime,
        updated_at: auditTime,
        unused: false,
      },
    ],
    memoryDirectory: () => '/fixture-memory',
    mcpManagerSnapshot: async () => ({
      supported: true,
      configPath: '/fixture-config/mcp.json',
      problems: [],
      servers: [
        {
          name: 'catalog',
          transport: 'http',
          source: 'manual',
          enabled: true,
          connection: 'stopped',
          auth: {state: 'needs-login'},
          installation: {state: 'not-applicable'},
          toolCount: 0,
          tools: [],
        },
      ],
    }),
    backgroundTasks: () => [
      {
        id: 'test-parser',
        kind: 'shell',
        status: 'done',
        description: 'Run parser tests',
        startedAt: auditTime,
        exitCode: 0,
        outputTail: '3 parser tests passed.\n0 failures.',
      },
    ],
    checkpoints: () => [
      {
        id: 'parser-checkpoint',
        sessionId: session.id,
        conversationIndex: 0,
        prompt: 'Review the parser limit',
        promptId: 'parser-review',
        text: 'Review the parser limit',
        createdAt: auditTime,
        fileChanges: [{path: file, additions: 1, deletions: 1}],
        files: 1,
        restorable: true,
      },
    ],
    ...overrides,
  });
  // Empty shell on first run still has picker providers but no account or selected model.
  if (firstRun) {
    fixture.settings.accounts = [];
    fixture.settings.activeAccountId = null;
  }
  return fixture;
}

export async function auditTheme(client: ReturnType<typeof auditFixture>['client']) {
  const engine = new ThemeEngine({client, env: {NO_COLOR: '1'}, systemDarkPreference: true});
  await engine.initialize();
  return engine;
}

export const jobFailed: ScheduledJobEvent = {
  type: 'scheduled.failed',
  job: {
    id: 'parser-check',
    sessionId: session.id,
    kind: 'schedule',
    prompt: 'Check parser tests',
    intervalMs: 60000,
    maxIterations: 2,
    completedIterations: 1,
    consecutiveErrors: 1,
    status: 'failed',
    createdAt: auditTime,
  },
  message: 'Warning: Scheduled parser check failed.',
};
