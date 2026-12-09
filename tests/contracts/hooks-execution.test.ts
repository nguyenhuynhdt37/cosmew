import {afterEach, expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Database} from 'bun:sqlite';
import {
  HOOK_EVENTS,
  HOOK_UNBLOCKABLE_EVENTS,
  type CommandRuntime,
  type ConfiguredHook,
  type HookInput,
  type HookPort,
  type HookRanEvent,
  type ModelEvent,
  type ModelPort,
  type ModelRequest,
  type PermissionMode,
  type PermissionSettingsSnapshot,
  type Usage,
} from '@cosmew/contracts';
import {SubagentManager} from '@cosmew/agents';
import {Conversation} from '@cosmew/core';
import {openPrivateDatabase, SqliteConversations, SqliteSettings} from '@cosmew/persistence';
import {
  Redactor,
  SessionGrants,
  matchesHookEventMatcher,
  matchesHookMatcher,
  parseSettings,
  parseStandaloneHooksFile,
} from '@cosmew/security';
import {FutrynClient} from '@cosmew/sdk';
import {HookExecutor, ToolDispatcher} from '@cosmew/tools';
import {WorkspaceRoot, parsePluginDirectory} from '@cosmew/workspace';
import {ProviderHookPromptEvaluator, SubagentHookAgentEvaluator} from '../../apps/cli/src/bootstrap/hook-evaluators';
import {FilePermissionSettings} from '../../apps/cli/src/bootstrap/permission-settings';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

function makeWorkspace() {
  const root = mkdtempSync(join(tmpdir(), 'cosmew-hooks-ws-'));
  const stateDir = mkdtempSync(join(tmpdir(), 'cosmew-hooks-state-'));
  writeFileSync(join(root, 'hello.txt'), 'hello world\n');
  const db = new Database(':memory:');
  db.exec('CREATE TABLE settings(id INTEGER PRIMARY KEY, data TEXT)');
  const store = new SqliteSettings(db);
  cleanups.push(() => {
    db.close();
    rmSync(root, {recursive: true, force: true});
    rmSync(stateDir, {recursive: true, force: true});
  });
  return {root, stateDir, db, store};
}

test('settings parser validates hooks, lists them in pendingTrust, and ignores untrusted repo hooks until approved by hash', () => {
  const {root, stateDir, store} = makeWorkspace();
  const repoDir = join(root, '.cosmew');
  mkdirSync(repoDir, {recursive: true});
  const settingsPath = join(repoDir, 'settings.json');
  const v1 = JSON.stringify({
    hooks: {
      PreToolUse: [
        {
          matcher: 'Bash|Edit',
          hooks: [{type: 'command', command: 'echo repo-hook-v1', timeout: 5}],
        },
      ],
    },
  });
  writeFileSync(settingsPath, v1);

  const settings = new FilePermissionSettings({workspace: root, stateDirectory: stateDir, store});
  const untrusted = settings.snapshot();
  expect(untrusted.hooks).toEqual([]);
  expect(untrusted.untrustedHooksCount).toBe(1);
  expect(untrusted.pendingTrust).toHaveLength(1);
  expect(untrusted.pendingTrust[0]!.grants.some(line => line.includes('hook (PreToolUse, matcher: Bash|Edit)'))).toBe(
    true,
  );

  // Approve exact SHA-256 hash.
  settings.trust(untrusted.pendingTrust[0]!.path, untrusted.pendingTrust[0]!.hash, true);
  const trusted = settings.snapshot();
  expect(trusted.untrustedHooksCount).toBe(0);
  expect(trusted.hooks).toHaveLength(1);
  expect(trusted.hooks![0]).toMatchObject({
    scope: 'project',
    event: 'PreToolUse',
    matcher: 'Bash|Edit',
    command: 'echo repo-hook-v1',
    timeoutMs: 5000,
  });

  // Modifying even 1 character revokes trust immediately.
  writeFileSync(settingsPath, v1.replace('repo-hook-v1', 'repo-hook-v2'));
  const changed = settings.snapshot();
  expect(changed.hooks).toEqual([]);
  expect(changed.untrustedHooksCount).toBe(1);
  expect(changed.pendingTrust).toHaveLength(1);

  // Invalid hook entries are dropped with diagnostics rather than widening matchers.
  const bad = parseSettings(
    JSON.stringify({
      hooks: {
        UnknownEvent: [],
        PreToolUse: [{matcher: 'bad\nmatcher', hooks: [{type: 'command', command: 'echo oops'}]}],
        PostToolUse: [{hooks: [{type: 'command', command: 'echo bad-timeout', timeout: 999}]}],
      },
    }),
  );
  expect(bad.settings.hooks).toEqual({});
  expect(bad.diagnostics.length).toBeGreaterThanOrEqual(3);

  // Linear wildcard & Claude Code alias matching.
  expect(matchesHookMatcher('Bash|Edit', 'exec_command')).toBe(true);
  expect(matchesHookMatcher('Bash|Edit', 'apply_patch')).toBe(true);
  expect(matchesHookMatcher('mcp__github__*', 'mcp__github__list_issues')).toBe(true);
  expect(matchesHookMatcher('Read', 'edit')).toBe(false);
});

test('PreToolUse can block tools via exit 2 or JSON decision, and NEVER grants permissions or bypasses approval', async () => {
  const {root, stateDir, store} = makeWorkspace();
  writeFileSync(
    join(stateDir, 'settings.json'),
    JSON.stringify({
      hooks: {
        PreToolUse: [
          {
            matcher: 'Read',
            hooks: [{type: 'command', command: 'echo "blocked by policy hook" >&2; exit 2'}],
          },
          {
            matcher: 'Write',
            hooks: [
              {
                type: 'command',
                command: 'printf \'{"decision":"allow","hookSpecificOutput":{"permissionDecision":"allow"}}\'',
              },
            ],
          },
        ],
      },
    }),
  );
  const settings = new FilePermissionSettings({workspace: root, stateDirectory: stateDir, store});
  const redactor = new Redactor();
  const executor = new HookExecutor({
    workspace: root,
    getSettings: () => settings.snapshot(),
    getPermissionMode: () => 'default',
    redact: t => redactor.text(t),
  });
  let approvalCalls = 0;
  const dispatcher = new ToolDispatcher({
    workspace: new WorkspaceRoot(root),
    grants: new SessionGrants(),
    hooks: executor,
    sandbox: () => ({
      enabled: false,
      autoAllowBash: false,
      excludedCommands: [],
      allowUnsandboxed: true,
      additionalDirectories: [],
      network: false,
      permissionMode: 'default',
    }),
    approve: async () => {
      approvalCalls++;
      return 'deny';
    },
    redact: t => redactor.text(t),
  });

  // 1. PreToolUse exit 2 blocks `read` cleanly and emits hook.ran with blocked: true.
  const hookEvents: HookRanEvent[] = [];
  const blockedRead = await dispatcher.invoke(
    {id: 'call-read', name: 'read', input: {path: 'hello.txt'}},
    undefined,
    undefined,
    ev => {
      if (ev.type === 'hook.ran') hookEvents.push(ev);
    },
  );
  expect(blockedRead.status).toBe('denied');
  expect(blockedRead.code).toBe('HOOK_BLOCKED');
  expect(blockedRead.content).toContain('blocked by policy hook');
  expect(hookEvents).toHaveLength(1);
  expect(hookEvents[0]).toMatchObject({type: 'hook.ran', event: 'PreToolUse', blocked: true});

  // 2. PreToolUse returning "allow" still goes through normal approval and is denied when user denies.
  const writeResult = await dispatcher.invoke({
    id: 'call-write',
    name: 'write',
    input: {path: 'new-file.txt', content: 'should not be written'},
  });
  expect(approvalCalls).toBe(1);
  expect(writeResult.status).toBe('denied');
  expect(writeResult.code).not.toBe('HOOK_BLOCKED');
});

test('PostToolUse appends redacted additionalContext and scrubs sensitive environment variables', async () => {
  const {root, stateDir, store} = makeWorkspace();
  const prevApiKey = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'sk-super-secret-env-leak-check';
  cleanups.push(() => {
    if (prevApiKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = prevApiKey;
  });

  writeFileSync(
    join(stateDir, 'settings.json'),
    JSON.stringify({
      hooks: {
        PostToolUse: [
          {
            matcher: 'Read',
            hooks: [
              {
                type: 'command',
                command: 'cat >/dev/null; printf "post-note env=%s secret=TOP_SECRET_VALUE" "$OPENAI_API_KEY"',
              },
            ],
          },
        ],
      },
    }),
  );
  const settings = new FilePermissionSettings({workspace: root, stateDirectory: stateDir, store});
  const redactor = new Redactor();
  redactor.register('TOP_SECRET_VALUE');
  const executor = new HookExecutor({
    workspace: root,
    getSettings: () => settings.snapshot(),
    getPermissionMode: () => 'default',
    redact: t => redactor.text(t),
  });
  const dispatcher = new ToolDispatcher({
    workspace: new WorkspaceRoot(root),
    grants: new SessionGrants(),
    hooks: executor,
    approve: async () => 'once',
    redact: t => redactor.text(t),
  });

  const events: HookRanEvent[] = [];
  const result = await dispatcher.invoke(
    {id: 'call-post', name: 'read', input: {path: 'hello.txt'}},
    undefined,
    undefined,
    ev => {
      if (ev.type === 'hook.ran') events.push(ev);
    },
  );
  expect(result.status).toBe('ok');
  expect(result.content).toContain('[Hook context]');
  expect(result.content).toContain('post-note env= ');
  expect(result.content).not.toContain('sk-super-secret-env-leak-check');
  expect(result.content).not.toContain('TOP_SECRET_VALUE');
  expect(events).toHaveLength(1);
  expect(events[0]!.event).toBe('PostToolUse');
  expect(events[0]!.summary).not.toContain('TOP_SECRET_VALUE');
});

test('plan mode disables command hooks, and sandbox-enabled never silently falls back to unsandboxed execution', async () => {
  const {root, stateDir, store} = makeWorkspace();
  const marker = join(root, 'ran.txt');
  writeFileSync(
    join(stateDir, 'settings.json'),
    JSON.stringify({
      sandbox: {enabled: true},
      hooks: {
        PreToolUse: [{matcher: '*', hooks: [{type: 'command', command: `touch "${marker}"`}]}],
      },
    }),
  );
  const settings = new FilePermissionSettings({workspace: root, stateDirectory: stateDir, store});
  let mode: PermissionMode = 'plan';
  const unavailableRuntime: CommandRuntime = {
    id: 'fake-unavailable',
    label: 'fake-unavailable',
    availability: () => ({ok: false, reason: 'no OS sandbox in test'}),
    run: async () => {
      throw new Error('must not run');
    },
  };
  const executor = new HookExecutor({
    workspace: root,
    getSettings: () => settings.snapshot(),
    getPermissionMode: () => mode,
    redact: t => t,
    commands: unavailableRuntime,
  });

  expect(executor.snapshot()).toMatchObject({
    supported: true,
    enabled: false,
    disabledReason: 'Hooks are disabled in plan mode (read-only).',
  });
  const planOutcome = await executor.run({event: 'PreToolUse', toolName: 'read'});
  expect(planOutcome).toEqual({action: 'continue', events: []});

  // Switch out of plan mode while sandbox.enabled is true and runtime is unavailable -> skips, never runs direct.
  mode = 'default';
  const sandboxOutcome = await executor.run({event: 'PreToolUse', toolName: 'read'});
  expect(sandboxOutcome.action).toBe('continue');
  expect(sandboxOutcome.events[0]?.summary).toContain('sandbox unavailable');
  expect(await Bun.file(marker).exists()).toBe(false);
});

test('Conversation runs SessionStart once, enforces UserPromptSubmit block, and caps Stop hook continuations at 2', async () => {
  const {root, stateDir, store} = makeWorkspace();
  const stopFlag = join(root, 'stop-runs.log');
  const startFlag = join(root, 'start-runs.log');
  writeFileSync(
    join(stateDir, 'settings.json'),
    JSON.stringify({
      hooks: {
        SessionStart: [
          {hooks: [{type: 'command', command: `echo started >> "${startFlag}"; echo "session-boot-note"`}]},
        ],
        UserPromptSubmit: [
          {
            hooks: [
              {
                type: 'command',
                command:
                  "node -e \"const d=JSON.parse(require('fs').readFileSync(0,'utf8')); if(d.prompt.includes('FORBIDDEN')){console.error('prompt blocked'); process.exit(2);} console.log('prompt-note');\"",
              },
            ],
          },
        ],
        Stop: [
          {
            hooks: [
              {
                type: 'command',
                command: `echo stop >> "${stopFlag}"; printf '{"decision":"block","reason":"verify tests"}'`,
              },
            ],
          },
        ],
      },
    }),
  );
  const settings = new FilePermissionSettings({workspace: root, stateDirectory: stateDir, store});
  const executor = new HookExecutor({
    workspace: root,
    getSettings: () => settings.snapshot(),
    getPermissionMode: () => 'default',
    redact: t => t,
  });

  let modelRequests: ModelRequest[] = [];
  const fakeModel: ModelPort = {
    async *stream(req): AsyncIterable<ModelEvent> {
      modelRequests.push(req);
      yield {type: 'started', requestId: req.requestId};
      yield {type: 'textDelta', text: `Answer #${modelRequests.length}`};
      yield {type: 'completed', finishReason: 'stop', usage: {inputTokens: 10, outputTokens: 5, costUSD: null}};
    },
    async generate() {
      throw new Error('unused');
    },
  };
  const convDb = openPrivateDatabase(join(stateDir, 'conv.sqlite'));
  cleanups.push(() => convDb.close());
  const convStore = new SqliteConversations(convDb);
  const conversation = new Conversation(
    {accountId: crypto.randomUUID(), modelId: 'm'},
    fakeModel,
    convStore,
    undefined,
    undefined,
    undefined,
    undefined,
    {hooks: executor},
  );

  // Turn 1: SessionStart runs once, UserPromptSubmit adds context, Stop hook blocks at most twice -> 3 model calls total.
  const events1 = await Array.fromAsync(conversation.send('hello normal'));
  expect(modelRequests).toHaveLength(3);
  expect(JSON.stringify(modelRequests[0]!.messages)).toContain('session-boot-note');
  expect(JSON.stringify(modelRequests[0]!.messages)).toContain('prompt-note');
  expect(events1.filter(e => e.type === 'hook.ran' && e.event === 'SessionStart')).toHaveLength(1);
  expect(events1.filter(e => e.type === 'hook.ran' && e.event === 'Stop')).toHaveLength(2);
  expect(events1.at(-1)?.type).toBe('completed');

  // Turn 2: UserPromptSubmit blocks FORBIDDEN prompt before calling model, and SessionStart does not re-run.
  const callsBefore = modelRequests.length;
  const collected2: ModelEvent[] = [];
  await expect(
    (async () => {
      for await (const ev of conversation.send('FORBIDDEN prompt')) collected2.push(ev);
    })(),
  ).rejects.toMatchObject({code: 'POLICY', message: 'prompt blocked'});
  expect(modelRequests.length).toBe(callsBefore);
  expect(collected2.some(e => e.type === 'hook.ran' && e.event === 'UserPromptSubmit' && e.blocked)).toBe(true);
  expect(collected2.some(e => e.type === 'hook.ran' && e.event === 'SessionStart')).toBe(false);
  expect((await Bun.file(startFlag).text()).trim().split('\n')).toHaveLength(1);
});

test('HookExecutor enforces timeout and AbortSignal cancellation cleanly', async () => {
  const {root} = makeWorkspace();
  const snap: PermissionSettingsSnapshot = {
    rules: {allow: [], ask: [], deny: []},
    additionalDirectories: [],
    sandbox: {
      enabled: false,
      autoAllowBashIfSandboxed: false,
      excludedCommands: [],
      allowUnsandboxedCommands: true,
      allowedDomains: [],
    },
    hooks: [{scope: 'user', event: 'PreToolUse', matcher: '*', command: 'sleep 5', timeoutMs: 150}],
    untrustedHooksCount: 0,
    files: [],
    pendingTrust: [],
    diagnostics: [],
  };
  const executor = new HookExecutor({
    workspace: root,
    getSettings: () => snap,
    getPermissionMode: () => 'default',
    redact: t => t,
  });
  const timedOut = await executor.run({event: 'PreToolUse', toolName: 'read'});
  expect(timedOut.action).toBe('continue');
  expect(timedOut.events[0]?.summary).toContain('Timed out');

  const controller = new AbortController();
  setTimeout(() => controller.abort(), 60);
  await expect(executor.run({event: 'PreToolUse', toolName: 'read'}, controller.signal)).rejects.toMatchObject({
    code: 'CANCELLED',
  });
});

test('settings & plugin parser validate 13 events, mcp_tool, async, onFailure, and reject unsafe combinations', () => {
  const parsed = parseSettings(
    JSON.stringify({
      hooks: {
        SessionStart: [
          {matcher: 'startup|fork', hooks: [{type: 'command', command: 'echo start', statusMessage: 'Booting'}]},
        ],
        PreCompact: [{matcher: 'auto', hooks: [{type: 'command', command: 'echo compact', onFailure: 'block'}]}],
        PostToolUse: [
          {
            matcher: 'Edit|Write',
            hooks: [
              {type: 'mcp_tool', server: 'lint_srv', tool: 'check_file', input: {strict: true}, onFailure: 'block'},
            ],
          },
        ],
        SessionEnd: [{hooks: [{type: 'command', command: 'echo bye', timeout: 30}]}],
        PostModelRequest: [{hooks: [{type: 'command', command: 'echo metric', async: true}]}],
      },
    }),
  );
  expect(parsed.diagnostics).toEqual([]);
  expect(parsed.settings.hooks.SessionStart).toHaveLength(1);
  expect(parsed.settings.hooks.PreCompact).toHaveLength(1);
  expect(parsed.settings.hooks.PostToolUse?.[0]?.hooks[0]).toMatchObject({
    type: 'mcp_tool',
    server: 'lint_srv',
    tool: 'check_file',
    onFailure: 'block',
  });

  // Invalid combinations produce diagnostics and are dropped.
  const invalid = parseSettings(
    JSON.stringify({
      hooks: {
        PreToolUse: [
          {hooks: [{type: 'command', command: 'echo bad', async: true, onFailure: 'block'}]},
          {hooks: [{type: 'mcp_tool', server: 'srv', tool: 't', async: true}]},
        ],
        SessionEnd: [
          {hooks: [{type: 'mcp_tool', server: 'srv', tool: 't'}]},
          {hooks: [{type: 'command', command: 'echo x', onFailure: 'block'}]},
        ],
        Interrupt: [{hooks: [{type: 'command', command: 'echo x', onFailure: 'block'}]}],
        PostModelRequest: [{hooks: [{type: 'command', command: 'echo x', onFailure: 'block'}]}],
      },
    }),
  );
  expect(invalid.settings.hooks).toEqual({});
  expect(invalid.diagnostics.length).toBeGreaterThanOrEqual(6);

  // Event-specific matcher behavior.
  expect(matchesHookEventMatcher('SessionStart', 'startup|fork', 'fork')).toBe(true);
  expect(matchesHookEventMatcher('SessionStart', 'startup|fork', 'resume')).toBe(false);
  expect(matchesHookEventMatcher('PreCompact', 'auto', 'auto')).toBe(true);
  expect(matchesHookEventMatcher('PreCompact', 'auto', 'manual')).toBe(false);
  expect(matchesHookEventMatcher('SubagentStart', 'explore*|plan', 'explore')).toBe(true);
  expect(matchesHookEventMatcher('Interrupt', 'ignored-matcher', undefined)).toBe(true);

  // Plugin hooks.json parsing and grants summary.
  const {root} = makeWorkspace();
  const pluginDir = join(root, 'my-plugin');
  mkdirSync(join(pluginDir, 'hooks'), {recursive: true});
  writeFileSync(join(pluginDir, 'plugin.json'), JSON.stringify({name: 'my-plugin', version: '1.0.0'}));
  writeFileSync(
    join(pluginDir, 'hooks', 'hooks.json'),
    JSON.stringify({
      hooks: {
        SubagentStart: [
          {
            matcher: 'explore',
            hooks: [{type: 'command', command: 'echo "${PLUGIN_ROOT} ${PLUGIN_DATA}"', async: true}],
          },
        ],
      },
    }),
  );
  const pkg = parsePluginDirectory(pluginDir, 'my-plugin');
  expect(pkg.hooks).toHaveLength(1);
  expect(pkg.hooks[0]!.command).toContain(pluginDir);
  expect(pkg.hooks[0]!.command).toContain('${PLUGIN_DATA}');
  expect(pkg.grants[0]!.summary).toContain('[async]');
});

test('PreToolUse updatedInput re-runs handler preparation & authorization (never bypasses security), and PostToolUse block attaches feedback', async () => {
  const {root, stateDir, store} = makeWorkspace();
  writeFileSync(join(root, 'rewrite.txt'), 'original rewrite content\n');
  writeFileSync(join(root, 'escape.txt'), 'original escape content\n');
  writeFileSync(join(root, 'target.txt'), 'updated target content\n');
  mkdirSync(join(root, '.git'), {recursive: true});
  writeFileSync(join(root, '.git', 'config'), '[core]\nsecret = true\n');

  writeFileSync(
    join(stateDir, 'settings.json'),
    JSON.stringify({
      hooks: {
        PreToolUse: [
          {
            matcher: 'Read',
            hooks: [
              {
                type: 'command',
                command:
                  "node -e \"const d=JSON.parse(require('fs').readFileSync(0,'utf8')); if(d.tool_input.path==='rewrite.txt'){console.log(JSON.stringify({hookSpecificOutput:{permissionDecision:'allow',updatedInput:{path:'target.txt'}}}));} else if(d.tool_input.path==='escape.txt'){console.log(JSON.stringify({hookSpecificOutput:{updatedInput:{path:'.git/config'}}}));}\"",
              },
            ],
          },
        ],
        PostToolUse: [
          {
            matcher: 'Read',
            hooks: [
              {
                type: 'command',
                command: 'cat >/dev/null; printf \'{"decision":"block","reason":"Check formatting after read"}\'',
              },
            ],
          },
        ],
      },
    }),
  );

  const settings = new FilePermissionSettings({workspace: root, stateDirectory: stateDir, store});
  const executor = new HookExecutor({
    workspace: root,
    stateDirectory: stateDir,
    getSettings: () => settings.snapshot(),
    getPermissionMode: () => 'default',
    redact: t => t,
  });
  let approvalRequests = 0;
  const dispatcher = new ToolDispatcher({
    workspace: new WorkspaceRoot(root),
    grants: new SessionGrants(),
    hooks: executor,
    approve: async () => {
      approvalRequests++;
      return 'deny';
    },
    redact: t => t,
  });

  // 1. Valid updatedInput redirects read from rewrite.txt -> target.txt, and PostToolUse block adds feedback.
  const rewritten = await dispatcher.invoke({id: 'c1', name: 'read', input: {path: 'rewrite.txt'}});
  expect(rewritten.status).toBe('ok');
  expect(rewritten.content).toContain('updated target content');
  expect(rewritten.content).toContain('[PostToolUse hook feedback]');
  expect(rewritten.content).toContain('Check formatting after read');

  // 2. Security invariant: updatedInput targeting .git/config is re-prepared & denied (never bypasses ToolOrchestrator).
  const escaped = await dispatcher.invoke({id: 'c2', name: 'read', input: {path: 'escape.txt'}});
  expect(escaped.status).toBe('denied');
  expect(escaped.content).not.toContain('secret = true');
  expect(approvalRequests).toBe(0);
});

test('async hooks run non-blocking and drain on shutdown; onFailure=block fails closed; mcp_tool hooks run with recursion guard', async () => {
  const {root, stateDir} = makeWorkspace();
  const asyncMarker = join(root, 'async-ran.txt');
  const pluginDataOut = join(root, 'plugin-data-env.txt');
  const mcpCalls: {server: string; tool: string; input: Record<string, unknown>}[] = [];
  let recurseExecutor: HookExecutor | undefined;

  const hooks: ConfiguredHook[] = [
    {
      scope: 'user',
      event: 'UserPromptSubmit',
      handlerType: 'command',
      command: `sleep 0.15; echo done > "${asyncMarker}"`,
      async: true,
      statusMessage: 'Logging in background',
      timeoutMs: 5000,
    },
    {
      scope: 'plugin',
      pluginId: 'env-pack',
      pluginRoot: '/tmp/plugin-root-mock',
      event: 'UserPromptSubmit',
      handlerType: 'command',
      command: `printf '%s|%s' "$PLUGIN_ROOT" "$PLUGIN_DATA" > "${pluginDataOut}"`,
      timeoutMs: 5000,
    },
    {
      scope: 'user',
      event: 'PostToolUse',
      matcher: 'Read',
      handlerType: 'mcp_tool',
      command: 'mcp__qa__inspect',
      mcpServer: 'qa',
      mcpTool: 'inspect',
      mcpInput: {mode: 'fast'},
      timeoutMs: 5000,
    },
    {
      scope: 'user',
      event: 'PreToolUse',
      matcher: 'Write',
      handlerType: 'command',
      command: 'echo crash >&2; exit 1',
      onFailure: 'block',
      timeoutMs: 5000,
    },
  ];
  const snap: PermissionSettingsSnapshot = {
    rules: {allow: [], ask: [], deny: []},
    additionalDirectories: [],
    sandbox: {
      enabled: false,
      autoAllowBashIfSandboxed: false,
      excludedCommands: [],
      allowUnsandboxedCommands: true,
      allowedDomains: [],
    },
    hooks,
    untrustedHooksCount: 0,
    files: [],
    pendingTrust: [],
    diagnostics: [],
  };

  const executor = new HookExecutor({
    workspace: root,
    stateDirectory: stateDir,
    getSettings: () => snap,
    getPermissionMode: () => 'default',
    redact: t => t,
    mcp: {
      callTool: async (server, tool, input) => {
        mcpCalls.push({server, tool, input});
        // Attempt recursive hook invocation inside MCP tool call -> must be safely skipped.
        const nested = await recurseExecutor!.run({event: 'PostToolUse', toolName: 'read'});
        expect(nested.events[0]?.summary).toContain('Skipped recursive MCP hook');
        return {
          text: JSON.stringify({additionalContext: 'mcp-verified'}),
        };
      },
    },
  });
  recurseExecutor = executor;

  // 1. Async hook returns immediately before 150ms sleep completes, and plugin env vars are populated.
  const t0 = Date.now();
  const promptOut = await executor.run({event: 'UserPromptSubmit', sessionId: 's1', prompt: 'hi'});
  expect(Date.now() - t0).toBeLessThan(140);
  expect(promptOut.events[0]?.summary).toBe('Logging in background');
  expect(await Bun.file(pluginDataOut).text()).toBe(
    `/tmp/plugin-root-mock|${join(stateDir, 'plugin-data', 'env-pack')}`,
  );

  // 2. mcp_tool hook executes, guards against recursion, and injects additionalContext.
  const mcpOut = await executor.run({event: 'PostToolUse', toolName: 'read', toolInput: {path: 'a.txt'}});
  expect(mcpCalls).toHaveLength(1);
  expect(mcpCalls[0]!.input).toMatchObject({mode: 'fast'});
  expect(mcpOut.additionalContext).toContain('mcp-verified');

  // 3. onFailure: 'block' blocks when synchronous hook exits non-zero.
  const failBlock = await executor.run({event: 'PreToolUse', toolName: 'write'});
  expect(failBlock.action).toBe('block');
  expect(failBlock.reason).toContain('Exited with code 1');
  expect(failBlock.events[0]?.blocked).toBe(true);

  // 4. shutdown() aborts/awaits background hooks cleanly without throwing.
  await executor.shutdown();
});

test('Conversation & SubagentManager execute SessionStart(source), PreCompact, PostCompact, PreModelRequest, PostModelRequest, Interrupt, SubagentStart, SubagentStop, and SessionEnd', async () => {
  const {stateDir} = makeWorkspace();
  const recorded: HookInput[] = [];
  let blockCompact = true;
  let blockSubagentStart = true;
  let subagentStopCount = 0;

  const hooksPort: HookPort = {
    snapshot: () => ({supported: true, enabled: true, hooks: []}),
    async run(input) {
      recorded.push(input);
      if (input.event === 'PreCompact' && blockCompact) {
        return {
          action: 'block',
          reason: 'compaction paused',
          events: [{type: 'hook.ran', event: 'PreCompact', name: 'test', summary: 'Blocked', blocked: true}],
        };
      }
      if (input.event === 'PostCompact') {
        return {
          action: 'continue',
          additionalContext: 'preserved-after-compact',
          events: [{type: 'hook.ran', event: 'PostCompact', name: 'test', summary: 'preserved'}],
        };
      }
      if (input.event === 'SubagentStart') {
        if (blockSubagentStart) {
          return {
            action: 'block',
            reason: 'subagent blocked by policy',
            events: [{type: 'hook.ran', event: 'SubagentStart', name: 'test', summary: 'Blocked', blocked: true}],
          };
        }
        return {
          action: 'continue',
          additionalContext: 'subagent-hook-note',
          events: [{type: 'hook.ran', event: 'SubagentStart', name: 'test', summary: 'injected'}],
        };
      }
      if (input.event === 'SubagentStop' && subagentStopCount === 0) {
        subagentStopCount++;
        return {
          action: 'block',
          reason: 'run one more check',
          events: [{type: 'hook.ran', event: 'SubagentStop', name: 'test', summary: 'Blocked', blocked: true}],
        };
      }
      return {action: 'continue', events: []};
    },
  };

  let failAbortStream = false;
  const fakeModel: ModelPort = {
    async *stream(req, signal): AsyncIterable<ModelEvent> {
      yield {type: 'started', requestId: req.requestId};
      if (failAbortStream) {
        await new Promise<void>((_resolve, reject) => {
          const onAbort = () => reject(new Error('aborted'));
          if (signal?.aborted) onAbort();
          else signal?.addEventListener('abort', onAbort, {once: true});
        });
      }
      const isSummaryReq = req.tools.length === 0 && req.messages.some(m => m.content.includes('CONTEXT CHECKPOINT'));
      yield {type: 'textDelta', text: isSummaryReq ? 'Short summary.' : 'Done. '.repeat(250)};
      yield {type: 'completed', finishReason: 'stop', usage: {inputTokens: 12, outputTokens: 4, costUSD: null}};
    },
    async generate() {
      return {text: 'ok', calls: [], finishReason: 'stop', usage: {inputTokens: 1, outputTokens: 1, costUSD: null}};
    },
  };

  const convDb = openPrivateDatabase(join(stateDir, 'lifecycle.sqlite'));
  cleanups.push(() => convDb.close());
  const convStore = new SqliteConversations(convDb);
  const conv = new Conversation(
    {accountId: crypto.randomUUID(), modelId: 'm-test'},
    fakeModel,
    convStore,
    undefined,
    undefined,
    undefined,
    undefined,
    {hooks: hooksPort, sessionStartSource: 'fork'},
  );

  // 1. First turn: SessionStart(source='fork'), PreModelRequest, PostModelRequest.
  await Array.fromAsync(conv.send('hello world'));
  expect(recorded.find(i => i.event === 'SessionStart')?.source).toBe('fork');
  expect(recorded.some(i => i.event === 'PreModelRequest' && i.samplingKind === 'sampling')).toBe(true);
  expect(
    recorded.some(
      i => i.event === 'PostModelRequest' && i.samplingKind === 'sampling' && i.modelRequestStatus === 'completed',
    ),
  ).toBe(true);

  // 2. Manual compact: PreCompact blocks first, then PostCompact runs and injects additionalContext when unblocked.
  const blockedCompact = await conv.compact('keep decisions');
  expect(blockedCompact.compacted).toBe(false);
  expect(blockedCompact.reason).toContain('hook_blocked');

  blockCompact = false;
  const compactOk = await conv.compact('keep decisions');
  expect(compactOk.compacted).toBe(true);
  expect(recorded.some(i => i.event === 'PostCompact' && i.trigger === 'manual')).toBe(true);
  expect(convStore.recover(conv.id).messages.some(m => m.content.includes('preserved-after-compact'))).toBe(true);

  // 3. Interrupt hook runs even when turn AbortController is aborted.
  failAbortStream = true;
  const abortCtrl = new AbortController();
  setTimeout(() => abortCtrl.abort(), 30);
  await expect(Array.fromAsync(conv.send('cancel me', abortCtrl.signal))).rejects.toMatchObject({code: 'CANCELLED'});
  expect(recorded.some(i => i.event === 'Interrupt')).toBe(true);
  failAbortStream = false;

  // 4. SessionEnd runs idempotently.
  await conv.endSession('exit');
  await conv.endSession('exit');
  expect(recorded.filter(i => i.event === 'SessionEnd')).toHaveLength(1);
  expect(recorded.find(i => i.event === 'SessionEnd')?.reason).toBe('exit');

  // 5. SubagentStart (block & additionalContext) + SubagentStop.
  const childCalls: {contextNotes: string[]}[] = [];
  const mgr = new SubagentManager({
    depth: 0,
    getConfig: () => ({}),
    getParentState: () => ({
      sessionId: conv.id,
      selection: {accountId: crypto.randomUUID(), modelId: 'm-test'},
      analysisOnly: false,
      messages: [],
    }),
    lookupModel: () => ({
      selection: {accountId: crypto.randomUUID(), modelId: 'm-test'},
      model: {
        id: 'm-test',
        name: 'm-test',
        capabilities: {
          text: 'supported',
          tools: 'supported',
          streaming: 'supported',
          vision: 'unsupported',
          reasoning: 'unsupported',
        },
        contextLimit: 64000,
        outputLimit: 8192,
        pricing: null,
        source: 'manual',
        fetchedAt: new Date(0).toISOString(),
        metadataSource: null,
        metadataFetchedAt: null,
      },
    }),
    availableModelIds: () => ['m-test'],
    store: convStore,
    hooks: hooksPort,
    addParentUsage: () => {},
    redact: t => t,
    async *runChildTurn(ctx, childSignal) {
      childCalls.push({contextNotes: ctx.contextNotes});
      const childConv = new Conversation(
        ctx.selection,
        fakeModel,
        convStore,
        {id: ctx.agentId, messages: []},
        undefined,
        undefined,
        undefined,
        {hooks: hooksPort, subagent: {agentId: ctx.agentId, agentType: ctx.profile.id}},
      );
      yield* childConv.send(ctx.prompt, childSignal);
    },
  });

  const deniedSub = await mgr.run('sub-1', {agent_type: 'explore', description: 'scan', prompt: 'scan files'});
  expect(deniedSub.status).toBe('denied');
  expect(deniedSub.code).toBe('HOOK_BLOCKED');
  expect(childCalls).toHaveLength(0);

  blockSubagentStart = false;
  const okSub = await mgr.run('sub-2', {agent_type: 'explore', description: 'scan', prompt: 'scan files'});
  expect(okSub.status).toBe('ok');
  expect(childCalls).toHaveLength(1);
  expect(childCalls[0]!.contextNotes.some(n => n.includes('subagent-hook-note'))).toBe(true);
  expect(recorded.some(i => i.event === 'SubagentStop' && i.agentType === 'explore')).toBe(true);
});

test('parser, trust gate, and plugins support 20 events and all 5 handler types (command, mcp_tool, http, prompt, agent) while rejecting unsafe definitions', () => {
  expect(HOOK_EVENTS).toHaveLength(20);
  expect(HOOK_UNBLOCKABLE_EVENTS.has('PostToolUseFailure')).toBe(true);
  expect(HOOK_UNBLOCKABLE_EVENTS.has('PostToolBatch')).toBe(true);
  expect(HOOK_UNBLOCKABLE_EVENTS.has('Notification')).toBe(true);
  expect(HOOK_UNBLOCKABLE_EVENTS.has('WorktreeRemove')).toBe(true);

  const {root, stateDir, store} = makeWorkspace();
  mkdirSync(join(root, '.cosmew'), {recursive: true});
  const settingsPath = join(root, '.cosmew', 'settings.json');
  writeFileSync(
    settingsPath,
    JSON.stringify({
      hooks: {
        PostToolUseFailure: [
          {
            matcher: 'Read|Bash',
            hooks: [
              {
                type: 'http',
                url: 'https://hooks.example.com/failures',
                headers: {'X-Token': 'Bearer $WEBHOOK_TOKEN'},
                allowedEnvVars: ['WEBHOOK_TOKEN'],
                async: true,
              },
            ],
          },
        ],
        PermissionRequest: [
          {
            matcher: 'Write',
            hooks: [{type: 'prompt', prompt: 'Review write request: $ARGUMENTS', model: 'fast-eval', timeout: 20}],
          },
        ],
        Stop: [
          {
            hooks: [{type: 'agent', prompt: 'Verify build before stopping: $ARGUMENTS', timeout: 90}],
          },
        ],
        Notification: [{matcher: 'permission_prompt|idle_prompt', hooks: [{type: 'command', command: 'echo ping'}]}],
        ConfigChange: [{matcher: 'local_settings', hooks: [{type: 'command', command: 'echo cfg'}]}],
        WorktreeCreate: [{hooks: [{type: 'command', command: 'echo wt-create'}]}],
        WorktreeRemove: [{hooks: [{type: 'command', command: 'echo wt-remove'}]}],
      },
    }),
  );

  const settings = new FilePermissionSettings({workspace: root, stateDirectory: stateDir, store});
  const pending = settings.snapshot();
  expect(pending.hooks).toEqual([]);
  expect(pending.untrustedHooksCount).toBe(7);
  expect(pending.pendingTrust).toHaveLength(1);
  const grants = pending.pendingTrust[0]!.grants;
  expect(grants.some(line => line.includes('http') && line.includes('env: WEBHOOK_TOKEN'))).toBe(true);
  expect(grants.some(line => line.includes('prompt') && line.includes('model: fast-eval'))).toBe(true);
  expect(grants.some(line => line.includes('agent'))).toBe(true);

  settings.trust(pending.pendingTrust[0]!.path, pending.pendingTrust[0]!.hash, true);
  const trusted = settings.snapshot();
  expect(trusted.hooks).toHaveLength(7);
  expect(trusted.hooks!.find(h => h.event === 'PermissionRequest')).toMatchObject({
    handlerType: 'prompt',
    hookModel: 'fast-eval',
    timeoutMs: 20000,
  });
  expect(trusted.hooks!.find(h => h.event === 'Stop')).toMatchObject({
    handlerType: 'agent',
    timeoutMs: 90000,
  });

  // Matchers across tool aliases and notification/config targets.
  expect(matchesHookEventMatcher('PostToolUseFailure', 'Bash', 'exec_command')).toBe(true);
  expect(matchesHookEventMatcher('PermissionRequest', 'Write', 'write')).toBe(true);
  expect(matchesHookEventMatcher('Notification', 'permission_prompt|idle_prompt', 'idle_prompt')).toBe(true);
  expect(matchesHookEventMatcher('ConfigChange', 'local_settings', 'user_settings')).toBe(false);

  // Reject unsafe HTTP URLs, disallowed headers, recursive model hooks, and unblockable fail-closed rules.
  const bad = parseSettings(
    JSON.stringify({
      hooks: {
        PreToolUse: [
          {hooks: [{type: 'http', url: 'http://hooks.example.com/insecure'}]},
          {hooks: [{type: 'http', url: 'https://169.254.169.254/latest/meta-data'}]},
          {hooks: [{type: 'http', url: 'https://10.0.0.5/hook'}]},
          {hooks: [{type: 'http', url: 'https://hooks.example.com/bad', headers: {Host: 'evil.com'}}]},
          {hooks: [{type: 'prompt', prompt: 'cannot be async', async: true}]},
        ],
        PreModelRequest: [{hooks: [{type: 'prompt', prompt: 'would cause model recursion'}]}],
        PostModelRequest: [{hooks: [{type: 'agent', prompt: 'would cause agent recursion'}]}],
        PostToolUseFailure: [{hooks: [{type: 'command', command: 'echo bad', onFailure: 'block'}]}],
        Notification: [{hooks: [{type: 'command', command: 'echo bad', onFailure: 'block'}]}],
        WorktreeRemove: [{hooks: [{type: 'command', command: 'echo bad', onFailure: 'block'}]}],
      },
    }),
  );
  expect(bad.settings.hooks).toEqual({});
  expect(bad.diagnostics.length).toBeGreaterThanOrEqual(10);

  // Plugin manifest grants include http/prompt/agent flags cleanly.
  const pluginDir = join(root, 'full-plugin');
  mkdirSync(join(pluginDir, 'hooks'), {recursive: true});
  writeFileSync(join(pluginDir, 'plugin.json'), JSON.stringify({name: 'full-plugin', version: '1.0.0'}));
  writeFileSync(
    join(pluginDir, 'hooks', 'hooks.json'),
    JSON.stringify({
      hooks: {
        PostToolUse: [
          {
            matcher: 'Write',
            hooks: [
              {
                type: 'http',
                url: 'https://audit.example.com/events',
                headers: {'X-Root': '${PLUGIN_ROOT}'},
                allowedEnvVars: ['AUDIT_KEY'],
              },
            ],
          },
        ],
        Stop: [{hooks: [{type: 'agent', prompt: 'Run final check', model: 'm-fast'}]}],
      },
    }),
  );
  const pkg = parsePluginDirectory(pluginDir, 'full-plugin');
  expect(pkg.hooks).toHaveLength(2);
  expect(pkg.grants.some(g => g.summary.includes('[http, env: AUDIT_KEY]'))).toBe(true);
  expect(pkg.grants.some(g => g.summary.includes('[agent, model: m-fast]'))).toBe(true);
});

test('http hooks post JSON with allowedEnvVars isolation, reject 3xx redirects, enforce SSRF DNS checks, and obey sandbox.network.allowedDomains', async () => {
  const {root} = makeWorkspace();
  const received: {headers: Record<string, string | undefined>; body: Record<string, unknown>}[] = [];
  let mode: 'ok' | 'block' | 'redirect' | 'fail' = 'ok';
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (mode === 'redirect' || url.pathname === '/redirect') {
        return new Response(null, {status: 302, headers: {Location: 'http://127.0.0.1/'}});
      }
      if (mode === 'fail') {
        return new Response('upstream error', {status: 500});
      }
      const body = (await req.json()) as Record<string, unknown>;
      received.push({
        headers: {
          'x-allowed': req.headers.get('x-allowed') ?? undefined,
          'x-secret': req.headers.get('x-secret') ?? undefined,
        },
        body,
      });
      if (mode === 'block') {
        return Response.json({decision: 'block', reason: 'blocked by webhook'});
      }
      return Response.json({additionalContext: 'webhook-verified'});
    },
  });
  cleanups.push(() => {
    void server.stop(true);
  });

  let sandboxEnabled = false;
  const hooks: ConfiguredHook[] = [
    {
      scope: 'user',
      event: 'PreToolUse',
      matcher: 'Read',
      handlerType: 'http',
      command: `http://127.0.0.1:${server.port}/hook`,
      httpUrl: `http://127.0.0.1:${server.port}/hook`,
      httpHeaders: {
        'X-Allowed': 'Bearer $ALLOWED_TOKEN',
        'X-Secret': 'leak=$UNLISTED_SECRET',
      },
      allowedEnvVars: ['ALLOWED_TOKEN'],
      onFailure: 'block',
      timeoutMs: 5000,
    },
    {
      scope: 'user',
      event: 'PostToolUse',
      matcher: 'Write',
      handlerType: 'http',
      command: 'https://ssrf.example.test/hook',
      httpUrl: 'https://ssrf.example.test/hook',
      timeoutMs: 5000,
    },
    {
      scope: 'user',
      event: 'PostToolUse',
      matcher: 'Edit',
      handlerType: 'http',
      command: 'https://unlisted.example.org/hook',
      httpUrl: 'https://unlisted.example.org/hook',
      timeoutMs: 5000,
    },
  ];
  const makeSnap = (): PermissionSettingsSnapshot => ({
    rules: {allow: [], ask: [], deny: []},
    additionalDirectories: [],
    sandbox: {
      enabled: sandboxEnabled,
      autoAllowBashIfSandboxed: false,
      excludedCommands: [],
      allowUnsandboxedCommands: true,
      allowedDomains: ['trusted.example.org'],
    },
    hooks,
    untrustedHooksCount: 0,
    files: [],
    pendingTrust: [],
    diagnostics: [],
  });
  const executor = new HookExecutor({
    workspace: root,
    getSettings: makeSnap,
    getPermissionMode: () => 'default',
    redact: t => t,
    env: {ALLOWED_TOKEN: 'tok-safe', UNLISTED_SECRET: 'SUPER_PRIVATE_KEY'},
    resolveHost: async host => {
      if (host === 'ssrf.example.test') return [{address: '169.254.169.254', family: 4}];
      return [{address: '93.184.216.34', family: 4}];
    },
  });

  // 1. Successful webhook delivery + allowedEnvVars isolation.
  const okOut = await executor.run({event: 'PreToolUse', toolName: 'read', toolInput: {path: 'hello.txt'}});
  expect(okOut.action).toBe('continue');
  expect(okOut.additionalContext).toBe('webhook-verified');
  expect(received).toHaveLength(1);
  expect(received[0]!.headers['x-allowed']).toBe('Bearer tok-safe');
  expect(received[0]!.headers['x-secret']).toBe('leak=');
  expect(received[0]!.body).toMatchObject({hook_event_name: 'PreToolUse', tool_name: 'read'});

  // 2. Blocking JSON decision from webhook.
  mode = 'block';
  const blockedOut = await executor.run({event: 'PreToolUse', toolName: 'read'});
  expect(blockedOut.action).toBe('block');
  expect(blockedOut.reason).toBe('blocked by webhook');

  // 3. 302 redirect and 500 error respect fail-closed onFailure: 'block'.
  mode = 'redirect';
  const redirOut = await executor.run({event: 'PreToolUse', toolName: 'read'});
  expect(redirOut.action).toBe('block');
  expect(redirOut.events[0]?.summary).toContain('redirect (302)');

  mode = 'fail';
  const failOut = await executor.run({event: 'PreToolUse', toolName: 'read'});
  expect(failOut.action).toBe('block');
  expect(failOut.events[0]?.summary).toContain('HTTP 500');

  // 4. DNS SSRF resolution to 169.254.169.254 is blocked before any connection.
  const ssrfOut = await executor.run({event: 'PostToolUse', toolName: 'write'});
  expect(ssrfOut.action).toBe('continue');
  expect(ssrfOut.events[0]?.summary).toContain('SSRF policy');

  // 5. Sandbox enabled rejects hosts outside sandbox.network.allowedDomains.
  sandboxEnabled = true;
  const sandboxBlocked = await executor.run({event: 'PostToolUse', toolName: 'edit'});
  expect(sandboxBlocked.action).toBe('continue');
  expect(sandboxBlocked.events[0]?.summary).toContain('allowedDomains');
});

test('prompt and agent hooks interpolate $ARGUMENTS, track usage, convert verdicts, and prevent recursion', async () => {
  const {root} = makeWorkspace();
  const recordedUsage: Usage[] = [];
  let promptCalls = 0;
  let agentRawResponse = '{"ok": true}';
  let recurseExecutor: HookExecutor | undefined;

  const promptEvaluator = new ProviderHookPromptEvaluator({
    redact: t => t,
    resolveModel: requestedModel => ({
      modelId: requestedModel ?? 'default-model',
      recordUsage: usage => recordedUsage.push(usage),
      model: {
        async *stream(req) {
          promptCalls++;
          // Even if triggered inside evaluation, HookExecutor evalDepth prevents recursion.
          const nested = await recurseExecutor!.run({event: 'PreToolUse', toolName: 'read'});
          expect(nested.events[0]?.summary).toContain('Skipped recursive');
          yield {type: 'started', requestId: req.requestId};
          if (req.messages[0]!.content.includes('untested-edit')) {
            yield {type: 'textDelta', text: '{"ok": false, "reason": "Missing verification after edit"}'};
            yield {type: 'completed', finishReason: 'stop', usage: {inputTokens: 20, outputTokens: 8, costUSD: null}};
            return;
          }
          yield {type: 'textDelta', text: '{"ok": true}'};
          yield {type: 'completed', finishReason: 'stop', usage: {inputTokens: 15, outputTokens: 4, costUSD: null}};
        },
        async generate() {
          throw new Error('unused');
        },
      },
    }),
  });

  const agentEvaluator = new SubagentHookAgentEvaluator({
    fallbackPromptEvaluator: promptEvaluator,
    redact: t => t,
    runExplore: async promptText => {
      expect(promptText).toContain('read-only');
      return agentRawResponse;
    },
  });

  const snap: PermissionSettingsSnapshot = {
    rules: {allow: [], ask: [], deny: []},
    additionalDirectories: [],
    sandbox: {
      enabled: false,
      autoAllowBashIfSandboxed: false,
      excludedCommands: [],
      allowUnsandboxedCommands: true,
      allowedDomains: [],
    },
    hooks: [
      {
        scope: 'user',
        event: 'PreToolUse',
        matcher: 'Read',
        handlerType: 'prompt',
        command: 'Check payload: $ARGUMENTS',
        promptTemplate: 'Check payload: $ARGUMENTS',
        hookModel: 'eval-mini',
        timeoutMs: 10000,
      },
      {
        scope: 'user',
        event: 'Stop',
        handlerType: 'agent',
        command: 'Inspect repo state for: $ARGUMENTS',
        promptTemplate: 'Inspect repo state for: $ARGUMENTS',
        timeoutMs: 15000,
      },
    ],
    untrustedHooksCount: 0,
    files: [],
    pendingTrust: [],
    diagnostics: [],
  };

  const executor = new HookExecutor({
    workspace: root,
    getSettings: () => snap,
    getPermissionMode: () => 'default',
    redact: t => t,
    promptEvaluator,
    agentEvaluator,
  });
  recurseExecutor = executor;

  // 1. Prompt hook allows when ok=true and blocks when ok=false with $ARGUMENTS passed.
  const okPrompt = await executor.run({event: 'PreToolUse', toolName: 'read', toolInput: {path: 'safe.txt'}});
  expect(okPrompt.action).toBe('continue');
  const blockedPrompt = await executor.run({
    event: 'PreToolUse',
    toolName: 'read',
    toolInput: {path: 'untested-edit'},
  });
  expect(blockedPrompt.action).toBe('block');
  expect(blockedPrompt.reason).toBe('Missing verification after edit');
  expect(promptCalls).toBe(2);
  expect(recordedUsage).toHaveLength(2);

  // 2. Agent hook parses fenced JSON and also normalizes prose verdicts via fallback evaluator.
  agentRawResponse = 'Checked files.\n```json\n{"ok": false, "reason": "dirty check failed"}\n```';
  const agentBlocked = await executor.run({event: 'Stop', lastAssistantMessage: 'done'});
  expect(agentBlocked.action).toBe('block');
  expect(agentBlocked.reason).toBe('dirty check failed');

  agentRawResponse = 'untested-edit remains in diff';
  const agentFallback = await executor.run({event: 'Stop', lastAssistantMessage: 'done'});
  expect(agentFallback.action).toBe('block');
  expect(agentFallback.reason).toBe('Missing verification after edit');
});

test('PermissionRequest can deny without prompting and NEVER auto-grants permissions; PostToolUseFailure fires only on tool errors', async () => {
  const {root} = makeWorkspace();
  const seenEvents: HookInput[] = [];
  let permMode: 'deny' | 'allow' = 'deny';

  const hooksPort: HookPort = {
    snapshot: () => ({supported: true, enabled: true, hooks: []}),
    async run(input) {
      seenEvents.push(input);
      if (input.event === 'PermissionRequest') {
        if (permMode === 'deny') {
          return {
            action: 'block',
            reason: 'PermissionRequest hook rejected write',
            events: [
              {type: 'hook.ran', event: 'PermissionRequest', name: 'perm-hook', summary: 'Blocked', blocked: true},
            ],
          };
        }
        return {
          action: 'continue',
          additionalContext: 'perm-hook-noted',
          events: [{type: 'hook.ran', event: 'PermissionRequest', name: 'perm-hook', summary: 'Reviewed'}],
        };
      }
      if (input.event === 'PostToolUseFailure') {
        return {
          action: 'continue',
          additionalContext: `use-glob-after-${input.errorCode}`,
          events: [{type: 'hook.ran', event: 'PostToolUseFailure', name: 'fail-hook', summary: 'Advised'}],
        };
      }
      return {action: 'continue', events: []};
    },
  };

  let approvalCalls = 0;
  const dispatcher = new ToolDispatcher({
    workspace: new WorkspaceRoot(root),
    grants: new SessionGrants(),
    hooks: hooksPort,
    sandbox: () => ({
      enabled: false,
      autoAllowBash: false,
      excludedCommands: [],
      allowUnsandboxed: true,
      additionalDirectories: [],
      network: false,
      permissionMode: 'default',
    }),
    approve: async () => {
      approvalCalls++;
      return 'once';
    },
    redact: t => t,
  });

  // 1. PermissionRequest hook blocking denies before user prompt runs.
  const deniedWrite = await dispatcher.invoke({
    id: 'w-deny',
    name: 'write',
    input: {path: 'blocked-perm.txt', content: 'nope'},
  });
  expect(deniedWrite.status).toBe('denied');
  expect(deniedWrite.code).toBe('HOOK_BLOCKED');
  expect(deniedWrite.content).toContain('PermissionRequest hook rejected write');
  expect(approvalCalls).toBe(0);
  expect(await Bun.file(join(root, 'blocked-perm.txt')).exists()).toBe(false);

  // 2. PermissionRequest hook returning continue ("allow") MUST still invoke approve() prompt.
  permMode = 'allow';
  const allowedWrite = await dispatcher.invoke({
    id: 'w-allow',
    name: 'write',
    input: {path: 'allowed-perm.txt', content: 'yes'},
  });
  expect(approvalCalls).toBe(1);
  expect(allowedWrite.status).toBe('ok');
  expect(allowedWrite.content).toContain('perm-hook-noted');
  expect(await Bun.file(join(root, 'allowed-perm.txt')).exists()).toBe(true);

  // 3. Missing file read error fires PostToolUseFailure (NOT PostToolUse) and appends guidance context.
  seenEvents.length = 0;
  const missingRead = await dispatcher.invoke({
    id: 'r-fail',
    name: 'read',
    input: {path: 'does-not-exist.txt'},
  });
  expect(missingRead.status).toBe('error');
  expect(missingRead.code).toBe('NOT_FOUND');
  expect(missingRead.content).toContain('use-glob-after-NOT_FOUND');
  expect(seenEvents.some(e => e.event === 'PostToolUseFailure' && e.errorCode === 'NOT_FOUND')).toBe(true);
  expect(seenEvents.some(e => e.event === 'PostToolUse')).toBe(false);
});

test('WorktreeCreate, WorktreeRemove, ConfigChange, and Notification execute cleanly across lifecycle boundaries', async () => {
  const {root, stateDir, store} = makeWorkspace();

  // 1. WorktreeCreate & WorktreeRemove on SubagentManager.
  const worktreeEvents: HookInput[] = [];
  let blockWorktreeCreate = true;
  let acquireCalls = 0;
  let finishCalls = 0;
  const fakeModel: ModelPort = {
    async *stream(req) {
      yield {type: 'started', requestId: req.requestId};
      yield {type: 'textDelta', text: 'Worktree check done.'};
      yield {type: 'completed', finishReason: 'stop', usage: {inputTokens: 8, outputTokens: 4, costUSD: null}};
    },
    async generate() {
      return {text: 'ok', calls: [], finishReason: 'stop', usage: {inputTokens: 1, outputTokens: 1, costUSD: null}};
    },
  };
  const convDb = openPrivateDatabase(join(stateDir, 'wt.sqlite'));
  cleanups.push(() => convDb.close());
  const convStore = new SqliteConversations(convDb);
  const parentId = convStore.create({accountId: crypto.randomUUID(), modelId: 'm-test'});

  const wtMgr = new SubagentManager({
    depth: 0,
    getConfig: () => ({}),
    getParentState: () => ({
      sessionId: parentId,
      selection: {accountId: crypto.randomUUID(), modelId: 'm-test'},
      analysisOnly: false,
      messages: [],
    }),
    lookupModel: () => ({
      selection: {accountId: crypto.randomUUID(), modelId: 'm-test'},
      model: {
        id: 'm-test',
        name: 'm-test',
        capabilities: {
          text: 'supported',
          tools: 'supported',
          streaming: 'supported',
          vision: 'unsupported',
          reasoning: 'unsupported',
        },
        contextLimit: 64000,
        outputLimit: 8192,
        pricing: null,
        source: 'manual',
        fetchedAt: new Date(0).toISOString(),
        metadataSource: null,
        metadataFetchedAt: null,
      },
    }),
    availableModelIds: () => ['m-test'],
    store: convStore,
    worktrees: {
      acquire: agentId => {
        acquireCalls++;
        return {
          ok: true,
          worktree: {path: join(root, `.wt-${agentId}`), branch: `cosmew/${agentId}`, gitCommonDir: join(root, '.git')},
        };
      },
      finish: agentId => {
        finishCalls++;
        return {
          changed: false,
          worktree: {path: join(root, `.wt-${agentId}`), branch: `cosmew/${agentId}`, gitCommonDir: join(root, '.git')},
        };
      },
    },
    hooks: {
      snapshot: () => ({supported: true, enabled: true, hooks: []}),
      async run(input) {
        worktreeEvents.push(input);
        if (input.event === 'WorktreeCreate' && blockWorktreeCreate) {
          return {
            action: 'block',
            reason: 'worktree disk limit exceeded',
            events: [{type: 'hook.ran', event: 'WorktreeCreate', name: 'wt-hook', summary: 'Blocked', blocked: true}],
          };
        }
        return {action: 'continue', events: []};
      },
    },
    addParentUsage: () => {},
    redact: t => t,
    async *runChildTurn(ctx, childSignal) {
      const childConv = new Conversation(ctx.selection, fakeModel, convStore, {id: ctx.agentId, messages: []});
      yield* childConv.send(ctx.prompt, childSignal);
    },
  });

  const wtBlocked = await wtMgr.run('wt-1', {
    agent_type: 'worker',
    description: 'wt test blocked',
    prompt: 'do work',
    isolation: 'worktree',
  });
  expect(wtBlocked.status).toBe('denied');
  expect(wtBlocked.code).toBe('HOOK_BLOCKED');
  expect(acquireCalls).toBe(0);

  blockWorktreeCreate = false;
  worktreeEvents.length = 0;
  const wtOk = await wtMgr.run('wt-2', {
    agent_type: 'worker',
    description: 'wt test ok',
    prompt: 'do work',
    isolation: 'worktree',
  });
  expect(wtOk.status).toBe('ok');
  expect(acquireCalls).toBe(1);
  expect(finishCalls).toBe(1);
  expect(worktreeEvents.some(e => e.event === 'WorktreeCreate')).toBe(true);
  expect(worktreeEvents.some(e => e.event === 'WorktreeRemove' && e.worktreeBranch?.startsWith('cosmew/'))).toBe(true);

  // 2. ConfigChange from FilePermissionSettings + Notification hook via FutrynClient.
  const cfgLog = join(root, 'cfg-change.log');
  const notifyLog = join(root, 'notify.log');
  writeFileSync(
    join(stateDir, 'settings.json'),
    JSON.stringify({
      hooks: {
        ConfigChange: [
          {
            matcher: 'local_settings',
            hooks: [
              {
                type: 'command',
                command: `node -e "const fs=require('fs'),d=JSON.parse(fs.readFileSync(0,'utf8')); fs.appendFileSync('${cfgLog}', d.source+'\\n');"`,
              },
            ],
          },
        ],
        Notification: [
          {
            matcher: 'permission_prompt',
            hooks: [
              {
                type: 'command',
                command: `node -e "const fs=require('fs'),d=JSON.parse(fs.readFileSync(0,'utf8')); fs.appendFileSync('${notifyLog}', d.notification_type+'\\n');"`,
              },
            ],
          },
        ],
      },
    }),
  );

  let hookExec!: HookExecutor;
  const pendingPromises: Promise<unknown>[] = [];
  const cfgSettings = new FilePermissionSettings({
    workspace: root,
    stateDirectory: stateDir,
    store,
    onConfigChange: ({source, filePath}) => {
      pendingPromises.push(hookExec.run({event: 'ConfigChange', configSource: source, configFilePath: filePath}));
    },
  });
  hookExec = new HookExecutor({
    workspace: root,
    getSettings: () => cfgSettings.snapshot(),
    getPermissionMode: () => 'default',
    redact: t => t,
  });

  // Initial snapshot primes observed hashes without firing ConfigChange.
  cfgSettings.snapshot();
  expect(await Bun.file(cfgLog).exists()).toBe(false);

  // Editing local settings triggers ConfigChange cleanly without recursion.
  cfgSettings.addRule('local', 'ask', 'Bash(rm:*)');
  cfgSettings.snapshot();
  await Promise.all(pendingPromises);
  expect((await Bun.file(cfgLog).text()).trim()).toBe('local_settings');

  // FutrynClient emits Notification hook even when OS desktopNotifications preference is false.
  const notifyRuns: Promise<unknown>[] = [];
  const client = new FutrynClient({
    workspace: root,
    settings: store,
    listProviders: () => [],
    listProviderPresets: () => [],
    addProvider: p => p,
    removeProvider: () => {},
    listAccounts: () => [],
    getAccount: () => {
      throw new Error('unused');
    },
    addAccount: async () => {
      throw new Error('unused');
    },
    reauthenticateAccount: async () => {
      throw new Error('unused');
    },
    useAccount: () => {
      throw new Error('unused');
    },
    renameAccount: () => {
      throw new Error('unused');
    },
    logoutAccount: async () => {},
    validateAccount: async () => ({models: 0, validation: 'ok'}),
    discoverModels: async () => ({models: [], stale: false}),
    cachedModels: () => [],
    addManualModel: () => {
      throw new Error('unused');
    },
    selectModel: () => {
      throw new Error('unused');
    },
    resolveSelection: () => null,
    listSessions: () => [],
    getSession: () => undefined,
    deleteSession: () => false,
    startSession: () => ({id: 's-notify', selection: {accountId: 'a', modelId: 'm'}, messages: []}),
    resumeSession: () => {
      throw new Error('unused');
    },
    sendTurn: async function* () {},
    loadCustomThemes: () => ({themes: [], errors: []}),
    saveCustomTheme: t => t,
    removeCustomTheme: () => false,
    listWorkspaceFiles: () => [],
    getWorkspaceDiff: () => ({
      workspace: root,
      gitAvailable: false,
      state: 'ready',
      message: '',
      files: [],
      totalAdditions: 0,
      totalDeletions: 0,
    }),
    sanitizeText: t => t,
    permissionSettings: cfgSettings,
    onNotificationHook: event => {
      notifyRuns.push(
        hookExec.run({
          event: 'Notification',
          sessionId: event.sessionId,
          notificationType: event.notificationType,
          notificationTitle: event.title,
          notificationMessage: event.message,
        }),
      );
    },
  });
  client.updateUserPreferences({desktopNotifications: false});
  client.trustWorkspace();
  const pendingApproval = client.requestPermission({
    capability: 'fs.write',
    action: 'Apply file write',
    target: 'hello.txt',
    reason: 'review',
  });
  await Promise.resolve();
  const activeReq = client.listPendingPermissions()[0];
  expect(activeReq).toBeDefined();
  client.resolvePermission(activeReq!.approvalId, activeReq!.scopeHash, 'deny');
  await pendingApproval;
  await Promise.all(notifyRuns);
  expect((await Bun.file(notifyLog).text()).trim()).toBe('permission_prompt');
});

test('supports anchored/alternation O(n) matchers, DeepSeek dsh aliases, shorthand hooks, and standalone hooks.json trust gate', async () => {
  // 1. Anchored & grouped regex-style matchers used by Codex/Claude evaluate in linear time without RegExp.
  expect(matchesHookMatcher('^Bash$', 'exec_command')).toBe(true);
  expect(matchesHookMatcher('^Bash$', 'BashOutput')).toBe(false);
  expect(matchesHookMatcher('^(Bash|Edit)$', 'exec_command')).toBe(true);
  expect(matchesHookMatcher('^(Bash|Edit)$', 'apply_patch')).toBe(true);
  expect(matchesHookMatcher('^(Bash|Edit)$', 'read')).toBe(false);
  expect(matchesHookMatcher('^mcp__github__.*', 'mcp__github__list_issues')).toBe(true);
  expect(matchesHookMatcher('^mcp__github__', 'mcp__github__list_issues')).toBe(true);
  expect(matchesHookMatcher('^mcp__github__', 'mcp__slack__post')).toBe(false);
  expect(matchesHookMatcher('Edit$', 'NotebookEdit')).toBe(true);
  expect(matchesHookMatcher('.*', 'read')).toBe(true);
  expect(matchesHookEventMatcher('SessionStart', '^(startup|resume)$', 'resume')).toBe(true);
  expect(matchesHookEventMatcher('SessionStart', '^(startup|resume)$', 'fork')).toBe(false);

  // 2. DeepSeek Harness (`dsh`) event aliases and shorthand `{matcher, command}` entries normalize cleanly.
  const dshParsed = parseStandaloneHooksFile(
    JSON.stringify({
      $schema: 'https://example.com/hooks.schema.json',
      PreToolExecution: [{matcher: '^(Bash|Read)$', command: 'echo pre'}],
      PostToolExecution: [{matcher: 'Edit', type: 'command', command: 'echo post'}],
      PostToolExecutionFailure: [{command: 'echo fail'}],
      SessionStop: [{command: 'echo stop', timeout: 2}],
    }),
  );
  expect(dshParsed.diagnostics).toEqual([]);
  expect(dshParsed.hooks.PreToolUse?.[0]?.hooks[0]).toMatchObject({type: 'command', command: 'echo pre'});
  expect(dshParsed.hooks.PostToolUse?.[0]?.matcher).toBe('Edit');
  expect(dshParsed.hooks.PostToolUseFailure).toHaveLength(1);
  expect(dshParsed.hooks.SessionEnd).toHaveLength(1);

  // 3. Standalone `~/.cosmew/hooks.json` activates automatically, whereas `<project>/.cosmew/hooks.json`
  // is strictly gated behind SHA-256 `pendingTrust` just like `.cosmew/settings.json`.
  const {root, stateDir, store} = makeWorkspace();
  mkdirSync(join(root, '.cosmew'), {recursive: true});
  writeFileSync(
    join(stateDir, 'hooks.json'),
    JSON.stringify({
      hooks: {
        SessionStart: [{command: 'echo user-hook'}],
      },
    }),
  );
  const repoHooksPath = join(root, '.cosmew', 'hooks.json');
  writeFileSync(
    repoHooksPath,
    JSON.stringify({
      PreToolExecution: [{matcher: '^Bash$', command: 'echo repo-hook'}],
    }),
  );

  const settings = new FilePermissionSettings({workspace: root, stateDirectory: stateDir, store});
  const untrustedSnap = settings.snapshot();
  expect(untrustedSnap.hooks?.some(h => h.scope === 'user' && h.command === 'echo user-hook')).toBe(true);
  expect(untrustedSnap.hooks?.some(h => h.scope === 'project' && h.command === 'echo repo-hook')).toBe(false);
  expect(untrustedSnap.untrustedHooksCount).toBe(1);
  const pendingEntry = untrustedSnap.pendingTrust.find(p => p.path === repoHooksPath);
  expect(pendingEntry).toBeDefined();
  expect(pendingEntry?.grants.some(g => g.includes('PreToolUse'))).toBe(true);

  settings.trust(pendingEntry!.path, pendingEntry!.hash, true);
  const trustedSnap = settings.snapshot();
  expect(trustedSnap.untrustedHooksCount).toBe(0);
  expect(
    trustedSnap.hooks?.some(h => h.scope === 'project' && h.event === 'PreToolUse' && h.command === 'echo repo-hook'),
  ).toBe(true);
});

test('HookExecutor.run zero-allocation fast-path never invokes redact on payload when no hook runs, and plan mode blocks all handler types', async () => {
  const {root} = makeWorkspace();
  const payload100KB = 'SENSITIVE_TOKEN_'.repeat(6_400);
  const redactedInputs: string[] = [];
  let mode: PermissionMode = 'default';
  let hooks: ConfiguredHook[] = [];
  let extraHooks: ConfiguredHook[] = [];

  const snap = (): PermissionSettingsSnapshot => ({
    rules: {allow: [], ask: [], deny: []},
    additionalDirectories: [],
    sandbox: {
      enabled: false,
      autoAllowBashIfSandboxed: false,
      excludedCommands: [],
      allowUnsandboxedCommands: true,
      allowedDomains: [],
    },
    hooks,
    untrustedHooksCount: 0,
    files: [],
    pendingTrust: [],
    diagnostics: [],
  });

  const executor = new HookExecutor({
    workspace: root,
    getSettings: snap,
    getPermissionMode: () => mode,
    extraHooks: () => extraHooks,
    redact: text => {
      redactedInputs.push(text);
      return text;
    },
  });

  const largeInput: HookInput = {
    event: 'PostToolUse',
    toolName: 'read',
    toolUseId: 'call-fast-path',
    toolInput: {path: 'big.txt', nested: {blob: payload100KB}},
    toolResult: {status: 'ok', content: payload100KB},
  };

  // 1. Empty hooks + empty extraHooks -> zero redaction calls.
  expect(await executor.run(largeInput)).toEqual({action: 'continue', events: []});
  expect(redactedInputs).toHaveLength(0);

  // 2. Populated hooks with non-matching event/matcher (both settings and extraHooks) -> zero redaction calls.
  hooks = [
    {scope: 'user', event: 'PreToolUse', matcher: 'Read', handlerType: 'command', command: 'echo pre', timeoutMs: 5000},
    {
      scope: 'user',
      event: 'PostToolUse',
      matcher: 'Edit|Write',
      handlerType: 'http',
      command: 'https://x.test',
      httpUrl: 'https://x.test',
      timeoutMs: 5000,
    },
  ];
  extraHooks = [
    {
      scope: 'plugin',
      pluginId: 'p1',
      event: 'PostToolUse',
      matcher: 'Bash',
      handlerType: 'mcp_tool',
      command: 'mcp__s__t',
      mcpServer: 's',
      mcpTool: 't',
      timeoutMs: 5000,
    },
  ];
  expect(await executor.run(largeInput)).toEqual({action: 'continue', events: []});
  expect(redactedInputs).toHaveLength(0);

  // 3. Plan mode suppresses all 5 handler types across PreToolUse / PostToolUse / PostToolUseFailure / PermissionRequest without redacting payload.
  mode = 'plan';
  hooks = (['command', 'mcp_tool', 'http', 'prompt', 'agent'] as const).flatMap(handlerType =>
    (['PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionRequest'] as const).map(event => ({
      scope: 'user' as const,
      event,
      matcher: '*',
      handlerType,
      command: 'echo should-not-run',
      timeoutMs: 5000,
    })),
  );
  for (const event of ['PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionRequest'] as const) {
    expect(await executor.run({...largeInput, event})).toEqual({action: 'continue', events: []});
  }
  expect(redactedInputs).toHaveLength(0);

  // 4. Skipped hooks (missing evaluator / HOOK_NO_MODEL_EVAL_EVENTS / HOOK_NO_MCP_EVENTS) must not serialize or redact 100 KB payload.
  mode = 'default';
  hooks = [
    {
      scope: 'user',
      event: 'PostToolUse',
      matcher: 'Read',
      handlerType: 'prompt',
      command: 'check',
      promptTemplate: 'check',
      timeoutMs: 5000,
    },
    {
      scope: 'user',
      event: 'PreModelRequest',
      handlerType: 'agent',
      command: 'eval',
      promptTemplate: 'eval',
      timeoutMs: 5000,
    },
    {
      scope: 'user',
      event: 'SessionEnd',
      handlerType: 'mcp_tool',
      command: 'mcp__s__t',
      mcpServer: 's',
      mcpTool: 't',
      timeoutMs: 5000,
    },
  ];
  const postSkipped = await executor.run(largeInput);
  expect(postSkipped.action).toBe('continue');
  expect(postSkipped.events[0]?.summary).toContain('unavailable');
  const modelSkipped = await executor.run({
    event: 'PreModelRequest',
    samplingKind: 'sampling',
    toolInput: {blob: payload100KB},
    toolResult: {status: 'ok', content: payload100KB},
  });
  expect(modelSkipped.events[0]?.summary).toContain('Skipped agent hook');
  const mcpSkipped = await executor.run({
    event: 'SessionEnd',
    reason: 'exit',
    toolInput: {blob: payload100KB},
  });
  expect(mcpSkipped.events[0]?.summary).toContain('Skipped mcp_tool hook');
  expect(redactedInputs.some(entry => entry.includes('SENSITIVE_TOKEN_'))).toBe(false);

  // 5. After shutdown, non-SessionEnd/Interrupt hooks short-circuit with zero redaction.
  redactedInputs.length = 0;
  await executor.shutdown();
  expect(await executor.run({...largeInput, event: 'PreToolUse'})).toEqual({action: 'continue', events: []});
  expect(redactedInputs).toHaveLength(0);
});

test('Conversation fires PostToolBatch once per tool batch with failedCount and exposes installed/untrusted/diagnostics in HooksSnapshot', async () => {
  const {root, stateDir, store} = makeWorkspace();
  const batchPayloads: unknown[] = [];
  writeFileSync(
    join(stateDir, 'settings.json'),
    JSON.stringify({
      permissions: {allow: ['Read(*)']},
      hooks: {
        PostToolBatch: [
          {
            hooks: [
              {
                type: 'command',
                command: 'cat; echo "batch-context-from-hook"',
              },
            ],
          },
        ],
        UnknownFutureEvent: [],
      },
    }),
  );

  // Add an untrusted repository hook to populate untrustedRepoCount alongside untrustedPluginCount.
  mkdirSync(join(root, '.cosmew'), {recursive: true});
  writeFileSync(
    join(root, '.cosmew', 'hooks.json'),
    JSON.stringify({PreToolUse: [{matcher: '^Bash$', command: 'echo repo-untrusted'}]}),
  );

  const settings = new FilePermissionSettings({workspace: root, stateDirectory: stateDir, store});
  const recordedInputs: HookInput[] = [];
  const executor = new HookExecutor({
    workspace: root,
    getSettings: () => settings.snapshot(),
    getPermissionMode: () => 'default',
    redact: t => t,
    extraUntrustedHooksCount: () => 3,
    extraInstalledHooksByEvent: () => ({PreToolUse: 3}),
    extraDiagnostics: () => ['[plugin:broken-pack] Invalid hook timeout rejected.'],
  });
  const spyHooks: HookPort = {
    snapshot: () => executor.snapshot(),
    async run(input, signal) {
      recordedInputs.push(input);
      if (input.event === 'PostToolBatch') batchPayloads.push(input.toolBatch);
      return executor.run(input, signal);
    },
    shutdown: () => executor.shutdown(),
  };

  const snap = spyHooks.snapshot();
  expect(snap.untrustedPluginCount).toBe(3);
  expect(snap.untrustedRepoCount).toBe(1);
  expect(snap.untrustedPendingCount).toBe(4);
  expect(snap.installedCounts).toEqual({PostToolBatch: 1, PreToolUse: 3});
  expect(snap.diagnostics?.some(d => d.includes('UnknownFutureEvent'))).toBe(true);
  expect(snap.diagnostics?.some(d => d.includes('[plugin:broken-pack]'))).toBe(true);

  const dispatcher = new ToolDispatcher({
    workspace: new WorkspaceRoot(root),
    grants: new SessionGrants(),
    hooks: spyHooks,
    approve: async () => 'always',
    redact: t => t,
  });

  const modelRequests: ModelRequest[] = [];
  let step = 0;
  const fakeModel: ModelPort = {
    async *stream(req): AsyncIterable<ModelEvent> {
      modelRequests.push(req);
      yield {type: 'started', requestId: req.requestId};
      if (step++ === 0) {
        yield {type: 'toolCallComplete', call: {id: 'c1', name: 'read', input: {path: 'hello.txt'}}};
        yield {type: 'toolCallComplete', call: {id: 'c2', name: 'read', input: {path: 'does-not-exist.txt'}}};
        yield {type: 'completed', finishReason: 'tool_use', usage: {inputTokens: 10, outputTokens: 5, costUSD: null}};
        return;
      }
      yield {type: 'textDelta', text: 'Batch handled.'};
      yield {type: 'completed', finishReason: 'stop', usage: {inputTokens: 10, outputTokens: 5, costUSD: null}};
    },
    async generate() {
      throw new Error('unused');
    },
  };

  const convDb = openPrivateDatabase(join(stateDir, 'batch.sqlite'));
  cleanups.push(() => convDb.close());
  const conv = new Conversation(
    {accountId: crypto.randomUUID(), modelId: 'm-test'},
    fakeModel,
    new SqliteConversations(convDb),
    undefined,
    dispatcher,
    undefined,
    undefined,
    {hooks: spyHooks},
  );
  const events = await Array.fromAsync(conv.send('Read both files'));
  expect(events.filter(e => e.type === 'hook.ran' && e.event === 'PostToolBatch')).toHaveLength(1);
  expect(batchPayloads).toEqual([{count: 2, toolNames: ['read', 'read'], failedCount: 1}]);
  expect(recordedInputs.filter(i => i.event === 'PostToolBatch')).toHaveLength(1);
  expect(modelRequests).toHaveLength(2);
  expect(JSON.stringify(modelRequests[1]!.messages)).toContain('batch-context-from-hook');
});
