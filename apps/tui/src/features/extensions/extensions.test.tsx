/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import type {PluginManagementAction} from '@cosmew/contracts';
import {dialogFixture, selection} from '../../testing/dialog-fixture';
import {SolidShell} from '../../shell/shell';
import {renderSolid} from '../../testing/render-solid';
import {LiveDialog} from '../../ui/dialog/dialog-layout';
import {ExtensionsDialog} from './main';

async function clickFrameText(view: Awaited<ReturnType<typeof renderSolid>>, needle: string) {
  const lines = view.frame().split('\n');
  const y = lines.findIndex(line => line.includes(needle));
  expect(y).toBeGreaterThanOrEqual(0);
  const x = lines[y]!.indexOf(needle) + 1;
  await view.mockMouse.click(x, y);
  await view.flush();
}

test('slash commands /mcp, /plugin, /hooks, /skills, and /agents open standalone full-screen Studios without Extensions Hub bar', async () => {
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
    // /mcp standalone
    await view.press('/mcp\r');
    await view.flush();
    expect(view.frame()).not.toContain('Plugins  Hooks  Skills  Agents');
    expect(view.frame()).toContain('Installed (0)');
    await view.press('\x1b');
    expect(view.frame()).toContain('Closed mcp');

    // /plugin standalone
    await view.press('/plugin\r');
    await view.flush();
    expect(view.frame()).not.toContain('MCP  Plugins  Hooks  Skills  Agents');
    expect(view.frame()).toContain('Installed (0)');
    await view.press('\t');
    expect(view.frame()).toContain('Browse');
    await view.press('\x1b');

    // /hooks standalone
    await view.press('/hooks\r');
    await view.flush();
    expect(view.frame()).not.toContain('MCP  Plugins  Hooks  Skills  Agents');
    expect(view.frame()).toContain('PreToolUse');
    await view.press('\x1b');

    // /skills standalone
    await view.press('/skills\r');
    await view.flush();
    expect(view.frame()).not.toContain('MCP  Plugins  Hooks  Skills  Agents');
    expect(view.frame()).toContain('Search skills…');
    expect(view.frame()).toContain('demo');
    expect(view.frame()).toContain('Enabled ✓');
    await view.press('\x1b');

    // /agents standalone
    await view.press('/agents\r');
    await view.flush();
    expect(view.frame()).not.toContain('MCP  Plugins  Hooks  Skills  Agents');
    expect(view.frame()).toContain('Search agents…');
    expect(view.frame()).toContain('Explore files');
    await view.press('\x1b');
  } finally {
    await view.unmount();
  }
});

test('ExtensionsDialog renders compact single-row OpenDialogHeader/Tabs, switches tabs via Alt+1..5, Tab, and click, locks during subflows, and flushes skill overrides', async () => {
  const saved: Record<string, string>[] = [];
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
    plugins: () => ({
      supported: true,
      directory: '/fixture/plugins',
      plugins: [],
      untrustedCount: 0,
      diagnostics: [],
    }),
    mcpManagerSnapshot: async () => ({
      supported: true,
      servers: [],
      problems: [],
      configPath: '/fixture/mcp.json',
    }),
  });
  let changes: Record<string, string> = {};
  const view = await renderSolid(
    () => (
      <ExtensionsDialog
        width={100}
        initialTab="Skills"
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
    const initial = view.frame();
    // Compact single-row OpenDialogHeader + OpenDialogTabs, no double border or legacy hint line
    expect(initial).toContain('MCP  Plugins  Hooks  [Skills]  Agents');
    expect(initial).not.toContain('Tab/Shift+Tab switch tabs');
    expect(initial).not.toContain('▔');
    expect(initial).toContain('demo');
    expect(initial).toContain('Enabled ✓');

    // Opening Skills visibility subflow locks parent Extensions Hub tab switching
    await view.press('\r');
    expect(view.frame()).toContain('Visibility · /demo');
    await view.press('\t');
    expect(view.frame()).toContain('Visibility · /demo');
    await view.press('\x1b5'); // Alt+5 also locked while inside subflow
    expect(view.frame()).toContain('Visibility · /demo');
    await view.press('\x1b'); // Back to Skills list

    // Toggle visibility with Space, then Tab away -> overrides flush immediately and switch to Agents
    await view.press(' ');
    expect(view.frame()).toContain('Name only');
    await view.press('\t');
    expect(view.frame()).toContain('MCP  Plugins  Hooks  Skills  [Agents]');
    expect(view.frame()).toContain('No child agents');
    expect(saved).toEqual([{demo: 'name-only'}]);

    // Alt+4 jumps straight back to Skills; Alt+2 jumps to Plugins; click jumps to Agents
    await view.press('\x1b4');
    expect(view.frame()).toContain('[Skills]');
    await view.press('\x1b2');
    expect(view.frame()).toContain('[Plugins]');
    await clickFrameText(view, 'Agents');
    expect(view.frame()).toContain('[Agents]');
  } finally {
    await view.unmount();
  }
});

test('Agents type selection inside ExtensionsDialog opens full-viewport readable profile view and returns cleanly', async () => {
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
    expect(view.frame()).toContain('CHILD RUNS');
    expect(view.frame()).toContain('Scan auth module');
    // Navigate down to Agent Types -> explore (skipping Child run row)
    await view.press('\x1b[B\r');
    expect(view.frame()).toContain('Agent type · explore');
    expect(view.frame()).toContain('Tools: read, grep');
    expect(view.frame()).toContain('Fast codebase explorer');
    await view.press('\r');
    expect(view.frame()).toContain('CHILD RUNS');
  } finally {
    await view.unmount();
  }
});

test('Hooks shows 20 default lifecycle events when 0 active hooks and Ctrl+B jumps to Plugins on untrusted plugin hooks', async () => {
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
    expect(view.frame()).toContain('PreToolUse');
    expect(view.frame()).toContain('PostToolBatch');

    // Inspect an event with Enter -> Event detail view, then return with Esc
    await view.press('\r');
    expect(view.frame()).toContain('Event · PreToolUse');
    await view.press('\x1b');
    expect(view.frame()).toContain('PreToolUse');

    // Press Ctrl+B -> jumps straight to Plugins tab showing untrusted plugin
    await view.press('\x02');
    expect(view.frame()).toContain('[Plugins]');
    expect(view.frame()).toContain('broken');
    expect(view.frame()).toContain('Trust required ⚠');
  } finally {
    await view.unmount();
  }
});

test('Plugins inside ExtensionsDialog opens Browse catalog when 0 installed, filters live, installs one, and surfaces SHA-256 trust confirmation', async () => {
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
    // Opens directly into Browse (2) when 0 plugins are installed
    expect(view.frame()).toContain('[Browse (2)]');
    expect(view.frame()).toContain('hookify');
    expect(view.frame()).toContain('security-guidance');

    // Type live query without '/' -> filters to security-guidance -> Enter installs
    await view.press('guidance');
    expect(view.frame()).toContain('security-guidance');
    expect(view.frame()).not.toContain('hookify');
    await view.press('\r');
    await view.flush();
    expect(actions.filter(a => a.type !== 'import-scan' && a.type !== 'recommended' && a.type !== 'search')).toEqual([
      {type: 'install', sourcePath: 'security-guidance@claude-plugins-official'},
    ]);
    // Immediately opens SHA-256 trust confirmation with hash and declared hook grant
    expect(view.frame()).toContain('security-guidance');
    expect(view.frame()).toContain('0123456789ab');
    expect(view.frame()).toContain('[hook] PreToolUse(Edit|Write): warn-eval.py');
  } finally {
    await view.unmount();
  }
});

test('ExtensionsDialog surfaces OpenDialogConfirm on skill save error during tab switch and completes switch after retry', async () => {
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
    await view.press('\t'); // Fails flush while leaving Skills -> shows OpenDialogConfirm instead of silently blocking
    await view.flush();
    expect(view.frame()).toContain('Could not save skills');
    expect(view.frame()).toContain('Could not save skill visibility.');
    expect(view.frame()).toContain('Retry save');
    expect(view.frame()).toContain('Discard changes & close');

    failFlush = false;
    await view.press('\r'); // Retry save -> succeeds and finishes switching to Agents
    await view.flush();
    expect(savedCount).toBe(1);
    expect(view.frame()).toContain('[Agents]');
    expect(view.frame()).toContain('No child agents');
  } finally {
    await view.unmount();
  }
});

test('ExtensionsDialog preserves full-viewport 120x40 and compact 40x15 geometry without clipping child footers', async () => {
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
    agentTypes: () => ({
      types: [{name: 'explore', source: 'builtin', description: 'Explore files', tools: ['read']}],
      warnings: [],
      errors: [],
    }),
  });

  const full = await renderSolid(
    () => (
      <LiveDialog rows={40} fullScreen>
        <ExtensionsDialog width={120} initialTab="Skills" />
      </LiveDialog>
    ),
    {client, width: 120, rows: 40},
  );
  try {
    const lines = full.frame().split('\n');
    expect(lines).toHaveLength(40);
    for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(120);
    expect(lines[1]).toContain('MCP');
    expect(lines[1]).toContain('[Skills]');
    expect(lines[1]).toContain('esc');
    // Child raised footer pinned cleanly at the bottom row without clipping
    expect(lines[39]).toContain('visibility enter');
  } finally {
    await full.unmount();
  }

  const narrow = await renderSolid(
    () => (
      <LiveDialog rows={15} fullScreen>
        <ExtensionsDialog width={40} initialTab="Agents" />
      </LiveDialog>
    ),
    {client, width: 40, rows: 15},
  );
  try {
    const lines = narrow.frame().split('\n');
    expect(lines.length).toBeLessThanOrEqual(15);
    for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(40);
    expect(narrow.frame()).toContain('Plug');
    expect(narrow.frame()).toContain('[Agent]');
  } finally {
    await narrow.unmount();
  }
});
