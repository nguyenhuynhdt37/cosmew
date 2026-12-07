/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import type {PluginManagementAction} from '@cosmew/contracts';
import type {McpManagementAction} from '@cosmew/sdk';
import {dialogFixture, selection} from '../../../core/features/picker/test-fixture';
import {SolidShell} from '../../shell';
import {renderSolid} from '../../testing/render-solid';
import {ExtensionsDialog} from '.';

test('slash commands /mcp, /plugin, /hooks, /skills, and /agents open standalone full-screen Studios with their own single-row tabs', async () => {
  const {client} = dialogFixture({
    mcpManagerSnapshot: async () => ({
      supported: true,
      servers: [],
      problems: [],
      configPath: '/fixture/mcp.json',
    }),
    hooks: () => ({
      supported: true,
      enabled: true,
      hooks: [{scope: 'user', event: 'PreToolUse', matcher: 'Bash', command: 'echo hi', timeoutMs: 5000}],
    }),
    plugins: () => ({
      supported: true,
      directory: '/fixture/plugins',
      plugins: [],
      untrustedCount: 0,
      diagnostics: [],
    }),
    skills: () => ({
      skills: [
        {
          path: '/fixture/.cosmew/skills/demo/SKILL.md',
          directory: '/fixture/.cosmew/skills/demo',
          shortPath: 'skills/demo',
          name: 'demo',
          description: 'Demo skill',
          source: 'project',
          disableModelInvocation: false,
        },
      ],
      warnings: [],
      errors: [],
    }),
    agentTypes: () => ({
      types: [{name: 'explore', source: 'builtin', description: 'Explore files', tools: ['read']}],
      warnings: [],
      errors: [],
    }),
  });
  const view = await renderSolid(() => <SolidShell />, {client, width: 100, rows: 30});
  try {
    await view.press('/mcp\r');
    await view.flush();
    expect(view.frame()).toContain('MCP Studio');
    expect(view.frame()).not.toContain('Extensions');
    expect(view.frame()).toContain('Installed (0)');
    await view.press('\t'); // Installed -> Browse
    await view.flush();
    expect(view.frame()).toContain('Search MCP directory');
    await view.press('\t'); // Browse -> Add Server
    expect(view.frame()).toContain('Paste any MCP link');
    await view.press('\t'); // Add Server -> Import
    await view.flush();
    expect(view.frame()).toContain('Scans user settings');
    await view.press('\x1b[Z'); // Shift+Tab: Import -> Add Server
    expect(view.frame()).toContain('Paste any MCP link');
    await view.press('\x1b'); // Add Server -> Installed
    expect(view.frame()).toContain('Installed (0)');
    await view.press('\x1b');
    expect(view.frame()).toContain('Closed mcp');

    // /plugin opens standalone Plugins Studio (no Extensions wrapper) and switches its own tabs via Tab.
    await view.press('/plugin\r');
    await view.flush();
    expect(view.frame()).toContain('Plugins');
    expect(view.frame()).not.toContain('Extensions');
    expect(view.frame()).toContain('Installed (0)');
    expect(view.frame()).toContain('No plugins installed');
    await view.press('\t'); // Installed -> Browse
    expect(view.frame()).toContain('Official Claude marketplace');
    await view.press('\t'); // Browse -> Install
    expect(view.frame()).toContain('Plugin source');
    await view.press('\x1b'); // Install -> Installed
    expect(view.frame()).toContain('No plugins installed');
    await view.press('\x1b');

    // /hooks, /skills, and /agents each open their own standalone Studio without Extensions double tabs.
    for (const [cmd, title, marker] of [
      ['/hooks', 'Hooks', 'PreToolUse (Bash)'],
      ['/skills', 'Skills', '/demo [Enabled]'],
      ['/agents', 'Agents', 'Explore files'],
    ] as const) {
      await view.press(`${cmd}\r`);
      await view.flush();
      expect(view.frame()).toContain(title);
      expect(view.frame()).not.toContain('Extensions');
      expect(view.frame()).toContain(marker);
      await view.press('\x1b');
    }
  } finally {
    await view.unmount();
  }
});

test('tab switching locks during MCP subflow and flushes skill overrides when switching away from Skills', async () => {
  const saved: Record<string, string>[] = [];
  const mcpActions: McpManagementAction[] = [];
  const {client} = dialogFixture({
    saveSkillOverrides: changes => {
      saved.push(changes as Record<string, string>);
    },
    skills: () => ({
      skills: [
        {
          path: '/fixture/.cosmew/skills/demo/SKILL.md',
          directory: '/fixture/.cosmew/skills/demo',
          shortPath: 'skills/demo',
          name: 'demo',
          description: 'Demo skill',
          source: 'project',
          disableModelInvocation: false,
        },
      ],
      warnings: [],
      errors: [],
    }),
    mcpManagerSnapshot: async () => ({
      supported: true,
      servers: [
        {
          name: 'github',
          transport: 'http',
          source: 'manual',
          enabled: true,
          connection: 'connected',
          auth: {state: 'authorized'},
          installation: {state: 'not-applicable'},
          toolCount: 2,
          tools: [],
        },
      ],
      problems: [],
      configPath: '/fixture/mcp.json',
    }),
    manageMcp: async action => {
      mcpActions.push(action);
      return {
        snapshot: {supported: true, servers: [], problems: [], configPath: '/fixture/mcp.json'},
      };
    },
  });
  let changes: Record<string, string> = {};
  const view = await renderSolid(
    () => (
      <ExtensionsDialog
        width={100}
        initialTab="MCP"
        onSkillChange={c => {
          changes = c;
        }}
        onFlushSkills={async () => {
          if (Object.keys(changes).length) {
            client.saveSkillOverrides(changes as never);
            changes = {};
          }
          return true;
        }}
      />
    ),
    {client, width: 100, rows: 30},
  );
  try {
    await Bun.sleep(10);
    await view.flush();
    // Server comes first when configured!
    expect(view.frame()).toContain('✔ github');
    // Focus server actions in right pane -> Tab must remain locked on MCP details
    await view.press('\r');
    expect(view.frame()).toContain('❯ View tools (2)');
    await view.press('\t');
    expect(view.frame()).toContain('❯ View tools (2)');
    await view.press('\x1b');
    // Switch to Skills tab and toggle visibility, then Tab away -> overrides flush immediately
    await view.press('\t\t\t'); // MCP -> Plugins -> Hooks -> Skills
    expect(view.frame()).toContain('/demo [Enabled]');
    await view.press(' ');
    expect(view.frame()).toContain('/demo [Name only]');
    await view.press('\t'); // Skills -> Agents (flushes skills)
    expect(view.frame()).toContain('No child agents');
    expect(saved).toEqual([{demo: 'name-only'}]);
  } finally {
    await view.unmount();
  }
});

test('Plugins action menu requires uninstall confirmation and Hooks p jumps to Permissions', async () => {
  const actions: PluginManagementAction[] = [];
  const {client} = dialogFixture({
    plugins: () => ({
      supported: true,
      directory: '/fixture/plugins',
      untrustedCount: 0,
      diagnostics: [],
      plugins: [
        {
          id: 'qa-pack',
          name: 'qa-pack',
          version: '1.2.0',
          description: 'QA hooks and skills',
          path: '/fixture/plugins/qa-pack',
          trustedHash: 'abcdef1234567890',
          installedAt: '2026-12-01T00:00:00Z',
          enabled: true,
          trustState: 'trusted',
          contentHash: 'abcdef1234567890',
          counts: {skills: 1, commands: 0, agents: 0, hooks: 2, mcpServers: 0},
          grants: [],
          diagnostics: [],
        },
      ],
    }),
    managePlugin: async action => {
      actions.push(action);
      return {ok: true, message: `Ran ${action.type}`, snapshot: client.plugins()};
    },
    hooks: () => ({
      supported: true,
      enabled: true,
      untrustedPendingCount: 1,
      hooks: [{scope: 'user', event: 'Stop', command: 'echo done', timeoutMs: 5000}],
    }),
    listSessions: () => [],
  });
  const view = await renderSolid(() => <SolidShell />, {client, width: 100, rows: 30});
  try {
    await view.press('/plugin\r');
    await view.flush();
    // List row hides raw sha256 noise, while inspector shows truncated hash for selected row
    expect(view.frame()).toContain('● qa-pack v1.2.0 · Enabled (1 skills, 2 hooks)');
    expect(view.frame()).toContain('SHA-256: abcdef123456');
    // Pressing x opens confirmation without immediately uninstalling
    await view.press('x');
    expect(view.frame()).toContain('Uninstall qa-pack?');
    expect(actions).toEqual([]);
    await view.press('\x1b[B\r'); // Choose Uninstall qa-pack
    await view.flush();
    expect(actions).toEqual([{type: 'uninstall', id: 'qa-pack'}]);
    // Close standalone Plugins Studio, open standalone Hooks Studio, and press p to jump directly to Permissions
    await view.press('\x1b');
    await view.press('/hooks\r');
    await view.flush();
    expect(view.frame()).toContain('1 repository hook ignored until trusted · p review');
    await view.press('p');
    expect(view.frame()).toContain('Permissions');
  } finally {
    await view.unmount();
  }
});

test('Agents type selection opens a dedicated readable profile view', async () => {
  const fixture = dialogFixture({
    agentTypes: () => ({
      types: [{name: 'explore', source: 'builtin', description: 'Fast codebase explorer', tools: ['read', 'grep']}],
      warnings: [],
      errors: [],
    }),
    subagents: () => [
      {
        id: 'child-99',
        parentConversationId: 'parent-1',
        parentTurnId: null,
        callId: 'c1',
        depth: 1,
        agentType: 'explore',
        description: 'Scan auth module',
        selection,
        forkContext: false,
        background: false,
        status: 'completed',
        toolCount: 3,
        usage: {inputTokens: 10, outputTokens: 10, costUSD: null},
        createdAt: '2026-12-01T00:00:00Z',
        finishedAt: '2026-12-01T00:00:02Z',
        steps: [],
        summary: 'Done',
      },
    ],
  });
  fixture.ports.resumeSession = id => ({id, selection, messages: []});
  fixture.client.resumeSession('parent-1');
  const view = await renderSolid(() => <ExtensionsDialog width={100} initialTab="Agents" />, {
    client: fixture.client,
    width: 100,
    rows: 30,
  });
  try {
    expect(view.frame()).toContain('Child runs');
    expect(view.frame()).toContain('Scan auth module');
    // Navigate down to Types -> explore (skipping Child run row)
    await view.press('\x1b[B\r');
    expect(view.frame()).toContain('Agent type · explore');
    expect(view.frame()).toContain('Tools: read, grep');
    expect(view.frame()).toContain('Fast codebase explorer');
    await view.press('\r');
    expect(view.frame()).toContain('Child runs');
  } finally {
    await view.unmount();
  }
});

test('Hooks shows 20 default lifecycle events when 0 active hooks and b jumps to Plugins on untrusted plugin hooks', async () => {
  const {client} = dialogFixture({
    hooks: () => ({
      supported: true,
      enabled: true,
      untrustedPendingCount: 2,
      untrustedPluginCount: 2,
      installedCounts: {PreToolUse: 2},
      diagnostics: ['[plugin:broken] ignored hook with invalid timeout'],
      hooks: [],
    }),
    plugins: () => ({
      supported: true,
      directory: '/fixture/plugins',
      untrustedCount: 1,
      diagnostics: [],
      plugins: [
        {
          id: 'broken',
          name: 'broken',
          version: '0.1.0',
          description: 'Untrusted plugin hooks',
          path: '/fixture/plugins/broken',
          trustedHash: null,
          installedAt: '2026-12-01T00:00:00Z',
          enabled: true,
          trustState: 'untrusted',
          contentHash: 'deadbeef12345678',
          counts: {skills: 0, commands: 0, agents: 0, hooks: 2, mcpServers: 0},
          grants: [{kind: 'hook', summary: 'PreToolUse(Bash): echo test'}],
          diagnostics: [],
        },
      ],
    }),
  });
  const view = await renderSolid(() => <ExtensionsDialog width={100} initialTab="Hooks" />, {
    client,
    width: 100,
    rows: 26,
  });
  try {
    expect(view.frame()).toContain('0 active hooks on 0/20 events · active');
    expect(view.frame()).toContain('2 plugin hooks paused until trusted · b review plugins');
    expect(view.frame()).toContain('⚠ [plugin:broken] ignored hook with invalid timeout');
    expect(view.frame()).toContain('PreToolUse');
    expect(view.frame()).toContain('PostToolBatch');
    expect(view.frame()).toContain('After a batch of tool calls resolves');

    // Inspect an event with Enter -> Event detail view, then return with Esc
    await view.press('\r');
    expect(view.frame()).toContain('Event · PreToolUse');
    expect(view.frame()).toContain('Installed: 2 · Active: 0');
    await view.press('\x1b');
    expect(view.frame()).toContain('PreToolUse');

    // Press b -> jumps straight to Plugins tab
    await view.press('b');
    expect(view.frame()).toContain('● broken v0.1.0 · Needs trust'.replace('●', '⚠'));
  } finally {
    await view.unmount();
  }
});

test('Plugins browses registered marketplace catalog, filters entries, installs one, and opens SHA-256 trust actions immediately', async () => {
  const actions: PluginManagementAction[] = [];
  let installed = false;
  const fixture = dialogFixture({
    plugins: () => ({
      supported: true,
      directory: '/fixture/plugins',
      untrustedCount: installed ? 1 : 0,
      diagnostics: [],
      marketplaces: [
        {
          name: 'claude-plugins-official',
          description: 'Official Claude Code marketplace',
          format: 'claude',
          source: 'anthropics/claude-plugins-official',
          updatedAt: '2026-12-05T00:00:00Z',
          plugins: [
            {
              name: 'hookify',
              description: 'Rule-based hooks for Claude',
              category: 'productivity',
              sourceSummary: './plugins/hookify',
            },
            {
              name: 'security-guidance',
              description: 'Warn about insecure edits',
              category: 'security',
              sourceSummary: './plugins/security-guidance',
            },
          ],
        },
      ],
      plugins: installed
        ? [
            {
              id: 'security-guidance',
              name: 'security-guidance',
              version: '1.0.0',
              description: 'Warn about insecure edits',
              path: '/fixture/plugins/security-guidance',
              trustedHash: null,
              installedAt: '2026-12-05T00:00:00Z',
              enabled: true,
              trustState: 'untrusted',
              contentHash: '0123456789abcdef',
              counts: {skills: 0, commands: 0, agents: 0, hooks: 2, mcpServers: 0},
              grants: [{kind: 'hook', summary: 'PreToolUse(Edit|Write): warn-eval.py'}],
              diagnostics: [],
            },
          ]
        : [],
    }),
    managePlugin: async action => {
      actions.push(action);
      if (action.type === 'install') {
        installed = true;
        const snap = fixture.client.plugins();
        return {
          ok: true,
          message: 'Installed plugin "security-guidance" (1.0.0).',
          plugin: snap.plugins[0],
          snapshot: snap,
        };
      }
      return {ok: true, message: `Ran ${action.type}`, snapshot: fixture.client.plugins()};
    },
  });
  const view = await renderSolid(() => <ExtensionsDialog width={100} initialTab="Plugins" />, {
    client: fixture.client,
    width: 100,
    rows: 26,
  });
  try {
    expect(view.frame()).toContain('Browse marketplaces (2 plugins)…');
    await view.press('\r'); // Enter Browse marketplaces
    expect(view.frame()).toContain('Marketplace · claude-plugins-official (2/2)');
    expect(view.frame()).toContain('+ hookify · productivity');
    // Search with / -> filter to security-guidance -> Enter finishes filter -> Enter installs
    await view.press('/security\r');
    expect(view.frame()).toContain('Marketplace · claude-plugins-official (1/2)');
    expect(view.frame()).toContain('+ security-guidance · security');
    await view.press('\r');
    await view.flush();
    expect(actions).toEqual([{type: 'install', sourcePath: 'security-guidance@claude-plugins-official'}]);
    // Immediately opens Actions & SHA-256 Trust prompt with Trust plugin (SHA-256) first!
    expect(view.frame()).toContain('security-guidance v1.0.0 · Actions');
    expect(view.frame()).toContain('SHA-256: 0123456789ab · untrusted');
    expect(view.frame()).toContain('[hook] PreToolUse(Edit|Write): warn-eval.py');
    expect(view.frame()).toContain('Trust plugin (SHA-256)');
  } finally {
    await view.unmount();
  }
});

test('ExtensionsDialog displays Tab/Shift+Tab switch tabs hint and surfaces inline skill save error on tab switch', async () => {
  let failFlush = true;
  let savedCount = 0;
  const {client} = dialogFixture({
    skills: () => ({
      skills: [
        {
          path: '/fixture/.cosmew/skills/demo/SKILL.md',
          directory: '/fixture/.cosmew/skills/demo',
          shortPath: 'skills/demo',
          name: 'demo',
          description: 'Demo skill',
          source: 'project',
          disableModelInvocation: false,
        },
      ],
      warnings: [],
      errors: [],
    }),
    plugins: () => ({
      supported: true,
      directory: '/fixture/plugins',
      plugins: [],
      untrustedCount: 0,
      diagnostics: [],
    }),
  });
  const view = await renderSolid(
    () => (
      <ExtensionsDialog
        width={100}
        initialTab="Skills"
        onSkillChange={() => {}}
        onFlushSkills={async () => {
          if (failFlush) return false;
          savedCount++;
          return true;
        }}
      />
    ),
    {client, width: 100, rows: 30},
  );
  try {
    expect(view.frame()).toContain('Tab/Shift+Tab switch tabs');
    await view.press('\t'); // Fails flush while leaving Skills -> shows inline error instead of silently blocking
    await view.flush();
    expect(view.frame()).toContain('Could not save skill visibility.');
    expect(view.frame()).toContain('Retry save');
    expect(view.frame()).toContain('Discard changes & close');

    failFlush = false;
    await view.press('\r'); // Retry save -> succeeds and finishes switching to Agents
    await view.flush();
    expect(savedCount).toBe(1);
    expect(view.frame()).toContain('No child agents');
  } finally {
    await view.unmount();
  }
});
