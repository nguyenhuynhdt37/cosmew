import {afterEach, expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Database} from 'bun:sqlite';
import {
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
} from '@cosmew/contracts';
import {SubagentManager} from '@cosmew/agents';
import {Conversation} from '@cosmew/core';
import {openPrivateDatabase, SqliteConversations, SqliteSettings} from '@cosmew/persistence';
import {Redactor, SessionGrants, matchesHookEventMatcher, matchesHookMatcher, parseSettings} from '@cosmew/security';
import {HookExecutor, ToolDispatcher} from '@cosmew/tools';
import {WorkspaceRoot, parsePluginDirectory} from '@cosmew/workspace';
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
