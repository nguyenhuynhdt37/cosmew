import {expect, test} from 'bun:test';
import type {BackgroundTask} from '@cosmew/contracts';
import {
  buildRemoteSnapshot,
  CosmewIpcHost,
  RemoteCosmewClient,
  type FutrynClient,
  type RemoteBackendMessage,
  type RemoteClientMessage,
} from '@cosmew/sdk';

function stubClient(onBackground: () => BackgroundTask | undefined): FutrynClient {
  const noop = () => () => {};
  return {
    workspace: () => '/tmp/workspace',
    status: () => ({activeSessionId: 's1', phase: 'running', terminalRuntime: {limitations: []}}),
    getAppearance: () => ({}),
    appearanceSource: () => 'default',
    appearanceNotices: () => [],
    editorMode: () => 'default',
    userPreferences: () => ({verbose: false}),
    verification: () => ({mode: 'off', settingsMode: 'off', verdict: undefined}),
    onboardingState: () => ({done: true}),
    mode: () => 'chat',
    permissionMode: () => 'default',
    initialPermissionMode: () => 'default',
    permissionRules: () => ({allow: [], ask: [], deny: []}),
    permissionSettings: () => ({}),
    listPermissions: () => [],
    listPendingPermissions: () => [],
    listToolGrants: () => [],
    toolsEnabled: () => true,
    workspaceTrusted: () => true,
    turnBudget: () => ({}),
    defaultTurnBudget: () => ({}),
    additionalInstructions: () => undefined,
    currentTurnId: () => 't1',
    isSending: () => true,
    activeSession: () => ({id: 's1', messages: []}),
    listSessions: () => [],
    checkpoints: () => [],
    imageAttachments: () => [],
    queuedMessages: () => [],
    queuedInput: () => [],
    currentReactiveEvent: () => ({kind: 'idle', seq: 0, timestamp: 0}),
    capabilities: () => ({}),
    availableTools: () => [],
    plan: () => null,
    pendingPlanApproval: () => null,
    planProposal: () => null,
    canProposePlan: () => false,
    userInputReady: () => false,
    listPendingQuestions: () => [],
    subagents: () => [],
    agentTypes: () => ({types: [], errors: [], warnings: []}),
    backgroundTasks: () => [],
    backgroundCurrentTask: onBackground,
    scheduledJobs: () => [],
    goal: () => null,
    hooks: () => ({}),
    plugins: () => ({}),
    skills: () => ({skills: [], errors: [], warnings: []}),
    memories: () => [],
    memoryDirectory: () => null,
    projectContext: () => ({}),
    mcpStatus: () => ({}),
    mcpServers: () => [],
    mcpPrompts: () => [],
    listIntegrations: () => [],
    listProviders: () => [],
    listProviderPresets: () => [],
    listAccounts: () => [],
    recentModels: () => [],
    cachedModels: () => [],
    usage: () => null,
    limits: () => null,
    context: () => ({estimateTokens: 0, messages: 0}),
    loadCustomThemes: () => ({themes: [], errors: []}),
    onReactiveEvent: noop,
    onInteractionEvent: noop,
    onPlanProposed: noop,
    onSubagentNotice: noop,
    onBackgroundTaskEvent: noop,
    onDesktopNotification: noop,
    onHookRan: noop,
    observeScheduledJobs: noop,
    observeGoal: noop,
    subscribeEditorMode: noop,
    onAppearanceChange: noop,
    setUserInputAvailable: () => {},
  } as unknown as FutrynClient;
}

test('buildRemoteSnapshot never invokes backgroundCurrentTask mutator while remote RPC still backgrounds on demand', async () => {
  let backgroundCalls = 0;
  const movedTask: BackgroundTask = {
    id: 'sh-1',
    kind: 'shell',
    description: 'npm test',
    status: 'running',
    startedAt: new Date(0).toISOString(),
    outputTail: '',
    tty: true,
  };
  const client = stubClient(() => {
    backgroundCalls++;
    return movedTask;
  });
  client.backgroundTasks = () => [movedTask];
  client.stopBackgroundTask = async (id, options) => id === movedTask.id && options?.notifyParent === false;

  // Repeated snapshot builds during an active turn must never push foreground commands to background.
  for (let i = 0; i < 20; i++) {
    const snap = buildRemoteSnapshot(client);
    expect(snap.backgroundCurrentTask).toBeUndefined();
    expect(snap.backgroundTasks).toEqual([movedTask]);
  }
  expect(backgroundCalls).toBe(0);

  // Explicit RPC over CosmewIpcHost invokes the mutator once and returns the moved task.
  const toHost = new Set<(message: RemoteClientMessage) => void>();
  const toClient = new Set<(message: RemoteBackendMessage) => void>();
  const host = new CosmewIpcHost(client, {
    send: message => toClient.forEach(listener => listener(message)),
    onMessage: listener => {
      toHost.add(listener);
      return () => toHost.delete(listener);
    },
  });
  const remote = await RemoteCosmewClient.connect({
    send: message => toHost.forEach(listener => listener(message)),
    onMessage: listener => {
      toClient.add(listener);
      return () => toClient.delete(listener);
    },
    onExit: () => () => {},
    close: () => toClient.clear(),
  });
  try {
    // Connecting builds the initial snapshot: still zero mutator calls.
    expect(backgroundCalls).toBe(0);
    expect(remote.backgroundTasks()).toEqual([movedTask]);

    const moved = await remote.call('backgroundCurrentTask');
    expect(moved).toEqual(movedTask);
    expect(backgroundCalls).toBe(1);
    expect(await remote.stopBackgroundTask(movedTask.id, {notifyParent: false})).toBe(true);
  } finally {
    await host.dispose();
  }
});
