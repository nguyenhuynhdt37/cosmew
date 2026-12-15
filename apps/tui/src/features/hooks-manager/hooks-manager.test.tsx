/** @jsxImportSource @opentui/solid */
import {describe, expect, test} from 'bun:test';
import {
  HOOK_EVENTS,
  type HookEventName,
  type HookImportSource,
  type HookManagementAction,
  type HookManagementResult,
  type HooksManagerSnapshot,
  type HookTemplate,
  type HookTemplateCategory,
  type HookTestResult,
  type ManagedHookView,
} from '@cosmew/contracts';
import {dialogFixture} from '../../testing/dialog-fixture';
import {renderSolid, type SolidRender} from '../../testing/render-solid';
import {LiveDialog} from '../../ui/dialog/dialog-layout';
import {ExtensionsDialog} from '../extensions/main';
import {HooksManagerDialog} from './main';

const ENTER = '\r';
const ESC = '\x1b';
const TAB = '\t';
const SHIFT_TAB = '\x1b[Z';
const DOWN = '\x1b[B';
const CTRL_A = '\x01';
const CTRL_L = '\x0c';
const CTRL_R = '\x12';
const CTRL_S = '\x13';
const CTRL_T = '\x14';
const CTRL_W = '\x17';

async function flushAsync(view: SolidRender) {
  await Bun.sleep(15);
  await view.flush();
}

function locateText(view: SolidRender, needle: string): {row: number; column: number} {
  const lines = view.frame().split('\n');
  for (let row = 0; row < lines.length; row++) {
    const index = lines[row]!.indexOf(needle);
    if (index >= 0) {
      return {row, column: Bun.stringWidth(lines[row]!.slice(0, index))};
    }
  }
  throw new Error(`Expected ${JSON.stringify(needle)} in frame:\n${view.frame()}`);
}

async function clickText(view: SolidRender, needle: string) {
  const pos = locateText(view, needle);
  await view.mockMouse.click(pos.column + 1, pos.row);
  await view.flush();
}

function makeHook(overrides: Partial<ManagedHookView> & {id: string}): ManagedHookView {
  const handlerType = overrides.handlerType ?? 'command';
  const command = overrides.command ?? 'echo hook';
  return {
    scope: 'user',
    status: 'active',
    enabled: true,
    editable: true,
    event: 'PreToolUse',
    matcher: 'Bash',
    handlerType,
    command,
    definition:
      overrides.definition ??
      (handlerType === 'command'
        ? {type: 'command', command}
        : handlerType === 'prompt'
          ? {type: 'prompt', prompt: command}
          : handlerType === 'agent'
            ? {type: 'agent', prompt: command}
            : handlerType === 'http'
              ? {type: 'http', url: command}
              : {type: 'mcp_tool', server: 'qa', tool: 'check'}),
    timeoutMs: 10000,
    flags: [],
    ...overrides,
  };
}

function buildSnapshot(hooks: ManagedHookView[], overrides: Partial<HooksManagerSnapshot> = {}): HooksManagerSnapshot {
  const installedCounts: Partial<Record<HookEventName, number>> = {};
  let activeCount = 0;
  let disabledCount = 0;
  let untrustedRepoCount = 0;
  let untrustedPluginCount = 0;
  for (const h of hooks) {
    installedCounts[h.event] = (installedCounts[h.event] ?? 0) + 1;
    if (h.status === 'active' || h.status === 'plugin-active') activeCount++;
    else if (h.status === 'disabled' || h.status === 'plugin-disabled') disabledCount++;
    else if (h.status === 'untrusted') untrustedRepoCount++;
    else if (h.status === 'plugin-untrusted') untrustedPluginCount++;
  }
  return {
    supported: true,
    enabled: true,
    userConfigPath: '/fixture/.cosmew/settings.json',
    localConfigPath: '/fixture/repo/.cosmew/settings.local.json',
    projectConfigPath: '/fixture/repo/.cosmew/settings.json',
    hooks,
    installedCounts,
    activeCount,
    disabledCount,
    untrustedRepoCount,
    untrustedPluginCount,
    diagnostics: [],
    ...overrides,
  };
}

function make14Templates(): HookTemplate[] {
  const specs: Array<{
    id: string;
    name: string;
    description: string;
    category: HookTemplateCategory;
    event: HookEventName;
    matcher?: string;
    command: string;
    tags: string[];
  }> = [
    {
      id: 'prettier-format',
      name: 'Prettier Auto-Format',
      description: 'Format edited TypeScript and JSON files with Prettier.',
      category: 'formatting',
      event: 'PostToolUse',
      matcher: 'Edit|Write',
      command: 'npx prettier --write "$FILE"',
      tags: ['prettier', 'format'],
    },
    {
      id: 'gofmt-format',
      name: 'GoFmt On Save',
      description: 'Run gofmt on modified Go source files.',
      category: 'formatting',
      event: 'PostToolUse',
      matcher: 'Edit|Write',
      command: 'gofmt -w "$FILE"',
      tags: ['go', 'format'],
    },
    {
      id: 'block-rm-rf',
      name: 'Block Destructive Shell',
      description: 'Block dangerous rm -rf or force-push shell commands.',
      category: 'security',
      event: 'PreToolUse',
      matcher: 'Bash',
      command: 'python3 ~/.cosmew/hooks/block-destructive.py',
      tags: ['guard', 'shell'],
    },
    {
      id: 'secret-guard',
      name: 'Secret Leak Guard',
      description: 'Reject edits containing API keys or private PEM headers.',
      category: 'security',
      event: 'PreToolUse',
      matcher: 'Edit|Write',
      command: 'grep -q "BEGIN PRIVATE KEY" && exit 2 || exit 0',
      tags: ['secrets', 'dlp'],
    },
    {
      id: 'eslint-check',
      name: 'ESLint Quality Gate',
      description: 'Run ESLint on edited JavaScript/TypeScript files.',
      category: 'quality',
      event: 'PostToolUse',
      matcher: 'Edit|Write',
      command: 'npx eslint "$FILE"',
      tags: ['lint', 'ts'],
    },
    {
      id: 'typecheck-gate',
      name: 'TypeScript Typecheck',
      description: 'Validate types after code edits.',
      category: 'quality',
      event: 'PostToolUse',
      matcher: 'Edit',
      command: 'bunx tsc --noEmit',
      tags: ['tsc', 'types'],
    },
    {
      id: 'desktop-notify',
      name: 'Desktop Turn Notification',
      description: 'Send a desktop alert when Cosmew finishes or asks permission.',
      category: 'notifications',
      event: 'Notification',
      matcher: 'permission_prompt|turn_completed',
      command: 'osascript -e \'display notification "Cosmew needs attention"\'',
      tags: ['macos', 'alert'],
    },
    {
      id: 'slack-webhook',
      name: 'Slack Webhook Alert',
      description: 'Post notification events to a Slack webhook.',
      category: 'notifications',
      event: 'Notification',
      command: 'curl -s -X POST "$SLACK_URL"',
      tags: ['slack', 'webhook'],
    },
    {
      id: 'git-context',
      name: 'Git Branch Context',
      description: 'Inject current git branch and status at session start.',
      category: 'context',
      event: 'SessionStart',
      matcher: 'startup',
      command: 'git status -sb',
      tags: ['git', 'startup'],
    },
    {
      id: 'env-summary',
      name: 'Toolchain Version Context',
      description: 'Report Bun and Node versions at session startup.',
      category: 'context',
      event: 'SessionStart',
      command: 'bun --version && node --version',
      tags: ['runtime', 'startup'],
    },
    {
      id: 'test-on-stop',
      name: 'Run Tests Before Stop',
      description: 'Verify unit tests pass before finishing a turn.',
      category: 'verification',
      event: 'Stop',
      command: 'bun test',
      tags: ['tests', 'verify'],
    },
    {
      id: 'build-on-stop',
      name: 'Build Check Before Stop',
      description: 'Confirm project builds cleanly before ending the session.',
      category: 'verification',
      event: 'Stop',
      command: 'bun run build',
      tags: ['build', 'verify'],
    },
    {
      id: 'bash-audit-log',
      name: 'Shell Command Audit Log',
      description: 'Append executed Bash commands to a local audit trail.',
      category: 'audit',
      event: 'PreToolUse',
      matcher: 'Bash',
      command: 'echo "$TOOL_INPUT" >> ~/.cosmew/bash-audit.log',
      tags: ['audit', 'compliance'],
    },
    {
      id: 'tool-failure-log',
      name: 'Tool Failure Logger',
      description: 'Record failed tool invocations for post-mortem debugging.',
      category: 'audit',
      event: 'PostToolUseFailure',
      matcher: 'Bash',
      command: 'echo "Tool failed" >> ~/.cosmew/failures.log',
      tags: ['audit', 'errors'],
    },
  ];
  return specs.map(spec => ({
    id: spec.id,
    name: spec.name,
    description: spec.description,
    category: spec.category,
    event: spec.event,
    matcher: spec.matcher,
    definition: {type: 'command', command: spec.command},
    tags: spec.tags,
    installed: false,
  }));
}

function makeTestResult(event: HookEventName, live: boolean, overrides: Partial<HookTestResult> = {}): HookTestResult {
  return {
    mode: live ? 'live' : 'dry-run',
    matched: true,
    matchReason: 'Matched tool Bash',
    valid: true,
    issues: [],
    executed: live,
    sandboxed: live ? true : undefined,
    blocked: false,
    exitCode: live ? 0 : undefined,
    durationMs: live ? 12 : undefined,
    stdout: live ? 'audit check ok' : undefined,
    sampleInput: {
      event,
      sessionId: 'test-session',
      cwd: '/fixture',
      permissionMode: 'default',
      toolName: 'Bash',
    },
    ...overrides,
  };
}

test('Vietnamese hook removal leaves the event and command intact and cancels safely by default', async () => {
  const actions: HookManagementAction[] = [];
  const hook = makeHook({id: 'guard', command: 'echo guard'});
  const snapshot = buildSnapshot([hook]);
  const {client} = dialogFixture({
    hooksManagerSnapshot: async () => snapshot,
    manageHooks: async action => {
      actions.push(action);
      return {ok: true, snapshot, ...(action.type === 'remove' ? {message: 'Removed hook.'} : {})};
    },
  });
  client.updateUserPreferences({uiLanguage: 'vi'});
  const view = await renderSolid(
    () => (
      <LiveDialog rows={30} fullScreen>
        <HooksManagerDialog width={100} />
      </LiveDialog>
    ),
    {client, width: 100, rows: 30},
  );
  try {
    await flushAsync(view);
    await clickText(view, 'PreToolUse · Bash');
    await clickText(view, 'Xóa hook');
    const confirm = view.frame();
    expect(confirm).toContain('Xóa hook');
    expect(confirm).toContain('PreToolUse');
    expect(confirm).toContain('echo guard');
    await view.press(ENTER);
    expect(actions.some(action => action.type === 'remove')).toBe(false);
    await clickText(view, 'Xóa hook');
    await view.press('y');
    await flushAsync(view);
    expect(actions).toContainEqual({type: 'remove', id: 'guard'});
    expect(view.frame()).toContain('Đã xóa hook.');
  } finally {
    await view.unmount();
  }
});

describe('Hooks Manager OpenCode 1-column full-viewport UX (ADR 0184)', () => {
  test('Smart Default opens Templates when 0 hooks configured, respects explicit initialTab, and supports 1-click template install', async () => {
    const actions: HookManagementAction[] = [];
    let templates = make14Templates();
    let hooks: ManagedHookView[] = [];
    const snap = () => buildSnapshot(hooks);

    const fixture = dialogFixture({
      hooksManagerSnapshot: async () => snap(),
      manageHooks: async (action): Promise<HookManagementResult> => {
        actions.push(action);
        if (action.type === 'import-scan') return {ok: true, importSources: [], snapshot: snap()};
        if (action.type === 'templates') return {ok: true, templates, snapshot: snap()};
        if (action.type === 'add') {
          const cmd = action.definition.type === 'command' ? action.definition.command : 'hook';
          hooks = [
            ...hooks,
            makeHook({
              id: `h-${hooks.length + 1}`,
              scope: action.scope,
              status: action.scope === 'user' ? 'active' : 'untrusted',
              event: action.event,
              matcher: action.matcher,
              command: cmd,
              definition: action.definition,
            }),
          ];
          templates = templates.map(t =>
            t.event === action.event && t.definition.type === 'command' && t.definition.command === cmd
              ? {...t, installed: true}
              : t,
          );
          return {ok: true, message: `Added ${action.event} hook.`, snapshot: snap()};
        }
        return {ok: true, snapshot: snap()};
      },
    });

    // 1) No initialTab + 0 configured hooks -> automatically lands in Templates (never blank!)
    const view = await renderSolid(
      () => (
        <LiveDialog rows={34} fullScreen>
          <HooksManagerDialog width={116} />
        </LiveDialog>
      ),
      {client: fixture.client, width: 116, rows: 34},
    );
    try {
      await flushAsync(view);
      const frame = view.frame();
      expect(actions).toContainEqual({type: 'templates'});
      expect(frame).toContain('[Templates (14)]');
      expect(frame).toContain('Hooks (0)');
      expect(frame).toContain('Import (0)');
      expect(frame).toContain('Events (20)');
      expect(frame).toContain('SAFETY');
      expect(frame).toContain('FORMATTING');
      expect(frame).toContain('Block Destructive Shell');
      expect(frame).toContain('Prettier Auto-Format');

      // Always-on fuzzy search without pressing '/': type "leak" -> immediately narrows & ranks Secret Leak Guard #1.
      await view.mockInput.typeText('leak');
      await view.flush();
      expect(view.frame()).toContain('> Secret Leak Guard');
      expect(view.frame()).not.toContain('Prettier Auto-Format');
      expect(view.frame()).toContain('esc clear');

      // Enter opens concise scope picker (User / Local / Customize / Dry-run).
      await view.press(ENTER);
      const pickerFrame = view.frame();
      expect(pickerFrame).toContain('Install · Secret Leak Guard');
      expect(pickerFrame).toContain('User (~/.cosmew/settings.json)');
      expect(pickerFrame).toContain('Local (.cosmew/settings.local.json)');
      expect(pickerFrame).toContain('Customize before saving');

      // Select Local scope (row 2) -> saves with SHA-256 trust notice (never auto-trusts).
      await view.press(DOWN);
      await view.press(ENTER);
      await flushAsync(view);
      expect(actions).toContainEqual({
        type: 'add',
        scope: 'local',
        event: 'PreToolUse',
        matcher: 'Edit|Write',
        definition: {type: 'command', command: 'grep -q "BEGIN PRIVATE KEY" && exit 2 || exit 0'},
      });
      expect(view.frame()).toContain('Approve its SHA-256 hash in /permissions to activate.');

      // Clear search with Esc -> open prettier -> Customize before saving opens prefilled Quick Hook Builder.
      await view.press(ESC);
      await view.mockInput.typeText('prettier');
      await view.flush();
      await view.press(ENTER);
      await clickText(view, 'Customize before saving');
      expect(view.frame()).toContain('Add Hook · PostToolUse');
      expect(view.frame()).toContain('From template "Prettier Auto-Format"');
      expect(view.frame()).toContain('Edit|Write');
      expect(view.frame()).toContain('npx prettier --write "$FILE"');
    } finally {
      await view.unmount();
    }

    // 2) Explicit initialTab="Configured" with 0 hooks is respected (does NOT auto-jump to Templates).
    hooks = [];
    const explicitConfigured = await renderSolid(() => <HooksManagerDialog width={110} initialTab="Configured" />, {
      client: fixture.client,
      width: 110,
      rows: 30,
    });
    try {
      await flushAsync(explicitConfigured);
      expect(explicitConfigured.frame()).toContain('[Hooks (0)]');
      expect(explicitConfigured.frame()).toContain('No hooks configured yet');
    } finally {
      await explicitConfigured.unmount();
    }

    // 3) Explicit initialTab="Add" opens straight into Quick Hook Builder.
    const explicitAdd = await renderSolid(() => <HooksManagerDialog width={110} initialTab="Add" />, {
      client: fixture.client,
      width: 110,
      rows: 30,
    });
    try {
      await flushAsync(explicitAdd);
      expect(explicitAdd.frame()).toContain('Add Hook · PreToolUse');
    } finally {
      await explicitAdd.unmount();
    }
  });

  test('Hooks tab groups by scope, supports always-on search, Space toggle with dynamic footer label, Zero Auto-Trust read-only enforcement, and Actions (Edit/Remove/Validate/Permissions/Plugin)', async () => {
    const actions: HookManagementAction[] = [];
    let permissionsOpened = 0;
    let pluginsOpened = 0;
    let closedCount = 0;

    let hooks: ManagedHookView[] = [
      makeHook({
        id: 'h-active',
        scope: 'user',
        status: 'active',
        enabled: true,
        editable: true,
        event: 'PreToolUse',
        matcher: 'Bash',
        command: 'echo audit',
      }),
      makeHook({
        id: 'h-disabled',
        scope: 'user',
        status: 'disabled',
        enabled: false,
        editable: true,
        event: 'PostToolUse',
        matcher: 'Edit',
        command: 'npx prettier --write "$FILE"',
        definition: {type: 'command', command: 'npx prettier --write "$FILE"', enabled: false},
        flags: ['disabled'],
      }),
      makeHook({
        id: 'h-untrusted',
        scope: 'local',
        status: 'untrusted',
        enabled: true,
        editable: true, // Even if backend marks editable, untrusted repo hooks stay strictly read-only in UI!
        event: 'Stop',
        matcher: undefined,
        handlerType: 'prompt',
        command: 'Verify tests before finishing',
      }),
      makeHook({
        id: 'h-plugin',
        scope: 'plugin',
        pluginId: 'sec-pack',
        status: 'plugin-untrusted',
        enabled: true,
        editable: false,
        event: 'PreToolUse',
        matcher: 'Write',
        command: 'check-write.sh',
      }),
    ];

    const snap = () => buildSnapshot(hooks);
    const fixture = dialogFixture({
      hooksManagerSnapshot: async () => snap(),
      manageHooks: async (action): Promise<HookManagementResult> => {
        actions.push(action);
        if (action.type === 'import-scan') return {ok: true, importSources: [], snapshot: snap()};
        if (action.type === 'disable') {
          hooks = hooks.map(h =>
            h.id === action.id ? {...h, enabled: false, status: 'disabled', flags: ['disabled']} : h,
          );
          return {ok: true, message: 'Hook disabled.', snapshot: snap()};
        }
        if (action.type === 'enable') {
          hooks = hooks.map(h => (h.id === action.id ? {...h, enabled: true, status: 'active', flags: []} : h));
          return {ok: true, message: 'Hook enabled.', snapshot: snap()};
        }
        if (action.type === 'validate') {
          return {ok: true, message: 'Hook definition is valid.', issues: [], snapshot: snap()};
        }
        if (action.type === 'edit') {
          const nextCmd = action.definition.type === 'command' ? action.definition.command : 'edited';
          hooks = hooks.map(h =>
            h.id === action.id
              ? {...h, event: action.event, matcher: action.matcher, command: nextCmd, definition: action.definition}
              : h,
          );
          return {ok: true, message: 'Hook updated.', snapshot: snap()};
        }
        if (action.type === 'remove') {
          hooks = hooks.filter(h => h.id !== action.id);
          return {ok: true, message: 'Hook removed.', snapshot: snap()};
        }
        return {ok: true, snapshot: snap()};
      },
    });

    const view = await renderSolid(
      () => (
        <LiveDialog rows={36} fullScreen>
          <HooksManagerDialog
            width={120}
            onClose={() => closedCount++}
            onOpenPermissions={() => permissionsOpened++}
            onOpenPlugins={() => pluginsOpened++}
          />
        </LiveDialog>
      ),
      {client: fixture.client, width: 120, rows: 36},
    );

    try {
      await flushAsync(view);
      const initial = view.frame();
      expect(initial).toContain('[Hooks (4)]');
      expect(initial).toContain('USER');
      expect(initial).toContain('LOCAL');
      expect(initial).toContain('PLUGIN');
      expect(initial).toContain('PreToolUse · Bash');
      expect(initial).toContain('Enabled ✓');
      expect(initial).toContain('Disabled ○');
      expect(initial).toContain('Untrusted repo ⚠');
      expect(initial).toContain('Plugin · Untrusted ⚠');
      expect(initial).toContain('Command: echo audit');
      // Dynamic footer label starts as 'disable' for enabled active hook.
      expect(initial).toContain('disable space');
      expect(initial).toContain('add ctrl+a');
      expect(initial).toContain('test ctrl+t');
      expect(initial).toContain('refresh ctrl+r');

      // Space toggles active user hook -> footer dynamically flips to 'enable'.
      await view.press(' ');
      await flushAsync(view);
      expect(actions).toContainEqual({type: 'disable', id: 'h-active'});
      expect(view.frame()).toContain('enable space');

      // Space again re-enables -> footer flips back to 'disable'.
      await view.press(' ');
      await flushAsync(view);
      expect(actions).toContainEqual({type: 'enable', id: 'h-active'});
      expect(view.frame()).toContain('disable space');

      // Always-on search without '/': type "prettier", Space does not toggle while searching (footer switches to ctrl+space), Esc clears search without closing dialog.
      await view.mockInput.typeText('prettier');
      await view.flush();
      expect(view.frame()).toContain('PostToolUse · Edit');
      expect(view.frame()).not.toContain('PreToolUse · Bash');
      expect(view.frame()).toContain('enable ctrl+space');
      const countBeforeSearchSpace = actions.length;
      await view.press(' ');
      await flushAsync(view);
      expect(actions.length).toBe(countBeforeSearchSpace);
      await view.press(ESC);
      expect(closedCount).toBe(0);
      expect(view.frame()).toContain('PreToolUse · Bash');

      // Zero Auto-Trust: navigate to untrusted repo hook (index 2).
      await view.press(DOWN);
      await view.press(DOWN);
      expect(view.frame()).toContain('Untrusted repo hook (read-only)');
      // Pressing Space on untrusted repo hook is safely ignored (no enable/disable sent!).
      const beforeMutCount = actions.length;
      await view.press(' ');
      await flushAsync(view);
      expect(actions.length).toBe(beforeMutCount);

      // Pressing Enter opens Hook Actions with Open /permissions, Live Test locked as Untrusted ⚠, and NO Edit/Remove/Disable actions.
      await view.press(ENTER);
      const repoActionsFrame = view.frame();
      expect(repoActionsFrame).toContain('Hook Actions · Stop');
      expect(repoActionsFrame).toContain('Open /permissions');
      expect(repoActionsFrame).toContain('Untrusted ⚠');
      expect(repoActionsFrame).not.toContain('Edit Hook');
      expect(repoActionsFrame).not.toContain('Remove Hook');
      expect(repoActionsFrame).not.toContain('Disable Hook');
      await clickText(view, 'Live Test (Sandboxed)');
      await flushAsync(view);
      expect(actions.some(a => a.type === 'test' && a.live === true)).toBe(false);
      await clickText(view, 'Open /permissions');
      expect(permissionsOpened).toBe(1);
      await view.press(ESC);

      // Navigate to plugin hook (index 3): also read-only, Space ignored, Enter offers Open /plugin.
      await view.press(DOWN);
      const beforePluginSpace = actions.length;
      await view.press(' ');
      await flushAsync(view);
      expect(actions.length).toBe(beforePluginSpace);

      await view.press(ENTER);
      const pluginActionsFrame = view.frame();
      expect(pluginActionsFrame).toContain('Open /plugin');
      expect(pluginActionsFrame).not.toContain('Edit Hook');
      expect(pluginActionsFrame).not.toContain('Remove Hook');
      await clickText(view, 'Open /plugin');
      expect(pluginsOpened).toBe(1);
      await view.press(ESC);

      // 1-click on user hook opens Hook Actions -> Validate Hook -> Esc back -> Edit Hook -> Save with Ctrl+S.
      await clickText(view, 'PreToolUse · Bash');
      expect(view.frame()).toContain('Hook Actions · PreToolUse · Bash');
      await clickText(view, 'Validate Hook');
      await flushAsync(view);
      expect(actions).toContainEqual({type: 'validate', id: 'h-active'});
      expect(view.frame()).toContain('Validation passed ✓');
      await view.press(ESC); // back to Hook Actions

      await clickText(view, 'Edit Hook');
      expect(view.frame()).toContain('Edit Hook · PreToolUse');
      await clickText(view, 'Command');
      await view.mockInput.typeText(' && echo ok');
      await view.press(ENTER);
      await view.press(CTRL_S);
      await flushAsync(view);
      expect(actions).toContainEqual({
        type: 'edit',
        id: 'h-active',
        scope: 'user',
        event: 'PreToolUse',
        matcher: 'Bash',
        definition: {type: 'command', command: 'echo audit && echo ok', timeout: 10},
      });
      expect(view.frame()).toContain('echo audit && echo ok');

      // Remove Hook via Hook Actions -> OpenDialogConfirm (default Cancel safe, 'y' confirms).
      await clickText(view, 'PreToolUse · Bash');
      await clickText(view, 'Remove Hook');
      expect(view.frame()).toContain('Remove Hook');
      expect(view.frame()).toContain('Remove PreToolUse (Bash) from user settings?');
      // Default focus is Cancel -> pressing Enter does NOT delete!
      await view.press(ENTER);
      expect(actions.some(a => a.type === 'remove')).toBe(false);
      // Re-open Remove Hook and press 'y' to confirm removal.
      await clickText(view, 'Remove Hook');
      await view.press('y');
      await flushAsync(view);
      expect(actions).toContainEqual({type: 'remove', id: 'h-active'});
      expect(view.frame()).toContain('[Hooks (3)]');

      // Ctrl+R refreshes snapshot; clicking header 'esc' closes dialog.
      await view.press(CTRL_R);
      await flushAsync(view);
      expect(view.frame()).toContain('Hooks refreshed.');
      await clickText(view, 'esc');
      expect(closedCount).toBe(1);
    } finally {
      await view.unmount();
    }
  });

  test('Dry-run Test & Sandboxed Live Test use OpenDialogErrorDetails, support Ctrl+T quick test, and lock Live Test in plan mode', async () => {
    const actions: HookManagementAction[] = [];
    const hook = makeHook({
      id: 'h-bash',
      event: 'PreToolUse',
      matcher: 'Bash',
      command: 'echo audit-live',
    });

    const normalSnap = buildSnapshot([hook], {enabled: true});
    const normalFixture = dialogFixture({
      hooksManagerSnapshot: async () => normalSnap,
      manageHooks: async (action): Promise<HookManagementResult> => {
        actions.push(action);
        if (action.type === 'import-scan') return {ok: true, importSources: [], snapshot: normalSnap};
        if (action.type === 'test') {
          return {
            ok: true,
            testResult: makeTestResult('PreToolUse', Boolean(action.live)),
            snapshot: normalSnap,
          };
        }
        return {ok: true, snapshot: normalSnap};
      },
    });

    const view = await renderSolid(
      () => (
        <LiveDialog rows={34} fullScreen>
          <HooksManagerDialog width={116} />
        </LiveDialog>
      ),
      {client: normalFixture.client, width: 116, rows: 34},
    );
    try {
      await flushAsync(view);
      // Ctrl+T launches quick dry-run test directly in OpenDialogErrorDetails.
      await view.press(CTRL_T);
      await flushAsync(view);

      expect(actions).toContainEqual({
        type: 'test',
        id: 'h-bash',
        live: false,
        sampleInput: {toolName: 'Bash'},
      });
      const dryFrame = view.frame();
      expect(dryFrame).toContain('Test · PreToolUse · Bash');
      expect(dryFrame).toContain('Dry-run (safe, no execution)');
      expect(dryFrame).toContain('Matched ✓');
      expect(dryFrame).toContain('Valid ✓');
      expect(dryFrame).toContain('Run Live Test (Sandboxed)');

      // Trigger Live Test via Ctrl+L -> shows sandbox, decision, exit code & redacted stdout.
      await view.press(CTRL_L);
      await flushAsync(view);
      expect(actions).toContainEqual({
        type: 'test',
        id: 'h-bash',
        live: true,
        sampleInput: {toolName: 'Bash'},
      });
      const liveFrame = view.frame();
      expect(liveFrame).toContain('Live Test (Sandboxed ✓)');
      expect(liveFrame).toContain('Decision:   Allowed (continue)');
      expect(liveFrame).toContain('Exit code:  0');
      expect(liveFrame).toContain('Stdout (redacted)');
      expect(liveFrame).toContain('audit check ok');

      // Esc steps cleanly back to Hooks list; Enter -> Live Test (Sandboxed) runs live directly from Hook Actions.
      await view.press(ESC);
      expect(view.frame()).toContain('[Hooks (1)]');
      await view.press(ENTER);
      expect(view.frame()).toContain('Hook Actions · PreToolUse · Bash');
      await clickText(view, 'Live Test (Sandboxed)');
      await flushAsync(view);
      expect(view.frame()).toContain('Live Test (Sandboxed ✓)');
      await view.press(ESC); // back to Hook Actions
      await view.press(ESC); // back to Hooks list
      expect(view.frame()).toContain('[Hooks (1)]');
    } finally {
      await view.unmount();
    }

    // Plan mode locks Live Test completely (neither Ctrl+L nor clicking the button runs live: true).
    const planActions: HookManagementAction[] = [];
    const planSnap = buildSnapshot([hook], {
      enabled: false,
      disabledReason: 'Hooks are disabled in plan mode (read-only).',
    });
    const planFixture = dialogFixture({
      hooksManagerSnapshot: async () => planSnap,
      manageHooks: async (action): Promise<HookManagementResult> => {
        planActions.push(action);
        if (action.type === 'import-scan') return {ok: true, importSources: [], snapshot: planSnap};
        if (action.type === 'test') {
          return {
            ok: true,
            testResult: makeTestResult('PreToolUse', Boolean(action.live)),
            snapshot: planSnap,
          };
        }
        return {ok: true, snapshot: planSnap};
      },
    });

    const planView = await renderSolid(
      () => (
        <LiveDialog rows={34} fullScreen>
          <HooksManagerDialog width={116} />
        </LiveDialog>
      ),
      {client: planFixture.client, width: 116, rows: 34},
    );
    try {
      await flushAsync(planView);
      expect(planView.frame()).toContain('Hooks are disabled in plan mode');
      await planView.press(CTRL_T);
      await flushAsync(planView);
      expect(planView.frame()).toContain('Live Test disabled in plan mode');

      await planView.press(CTRL_L);
      await clickText(planView, 'Run Live Test (Sandboxed)');
      await flushAsync(planView);

      expect(planActions.some(a => a.type === 'test' && a.live === false)).toBe(true);
      expect(planActions.some(a => a.type === 'test' && a.live === true)).toBe(false);
    } finally {
      await planView.unmount();
    }
  });

  test('Ctrl+A opens Add Hook Action Sheet supporting Quick Hook Builder and Paste JSON Snippet (OpenDialogPrompt multiline)', async () => {
    const actions: HookManagementAction[] = [];
    let hooks: ManagedHookView[] = [
      makeHook({id: 'h-init', event: 'SessionStart', matcher: 'startup', command: 'git status'}),
    ];
    const snap = () => buildSnapshot(hooks);

    const fixture = dialogFixture({
      hooksManagerSnapshot: async () => snap(),
      manageHooks: async (action): Promise<HookManagementResult> => {
        actions.push(action);
        if (action.type === 'import-scan') return {ok: true, importSources: [], snapshot: snap()};
        if (action.type === 'add') {
          const cmd = action.definition.type === 'command' ? action.definition.command : 'hook';
          hooks = [
            ...hooks,
            makeHook({
              id: `h-add-${hooks.length + 1}`,
              scope: action.scope,
              event: action.event,
              matcher: action.matcher,
              command: cmd,
              definition: action.definition,
            }),
          ];
          return {ok: true, message: 'Added custom hook.', snapshot: snap()};
        }
        if (action.type === 'parse-snippet') {
          return {
            ok: true,
            candidates: [
              {
                id: 'parsed-1',
                event: 'Stop',
                definition: {type: 'command', command: 'echo bye'},
                summary: 'echo bye',
                flags: [],
                alreadyConfigured: false,
                origin: 'pasted snippet',
              },
            ],
            problems: [],
            snapshot: snap(),
          };
        }
        if (action.type === 'import') {
          for (const item of action.items) {
            const cmd = item.definition.type === 'command' ? item.definition.command : 'imported';
            hooks = [
              ...hooks,
              makeHook({
                id: `h-imp-${hooks.length + 1}`,
                scope: action.scope,
                status: action.scope === 'user' ? 'active' : 'untrusted',
                event: item.event,
                matcher: item.matcher,
                command: cmd,
                definition: item.definition,
              }),
            ];
          }
          return {ok: true, message: `Imported ${action.items.length} hook.`, snapshot: snap()};
        }
        return {ok: true, snapshot: snap()};
      },
    });

    const view = await renderSolid(
      () => (
        <LiveDialog rows={36} fullScreen>
          <HooksManagerDialog width={116} />
        </LiveDialog>
      ),
      {client: fixture.client, width: 116, rows: 36},
    );

    try {
      await flushAsync(view);
      // 1) Ctrl+A opens 2-option Action Sheet -> Quick Hook Builder -> fill Matcher & Command -> Ctrl+S save.
      await view.press(CTRL_A);
      expect(view.frame()).toContain('Add Hook');
      expect(view.frame()).toContain('Quick Hook Builder');
      expect(view.frame()).toContain('Paste JSON Snippet');

      await view.press(ENTER); // Quick Hook Builder
      expect(view.frame()).toContain('Add Hook · PreToolUse');
      await clickText(view, 'Matcher');
      await view.mockInput.typeText('Edit|Write');
      await view.press(ENTER);

      await clickText(view, 'Command');
      await view.mockInput.typeText('echo lint-check');
      await view.press(ENTER);

      expect(view.frame()).toContain('"PreToolUse"');
      expect(view.frame()).toContain('echo lint-check');
      await view.press(CTRL_S);
      await flushAsync(view);

      expect(actions).toContainEqual({
        type: 'add',
        scope: 'user',
        event: 'PreToolUse',
        matcher: 'Edit|Write',
        definition: {type: 'command', command: 'echo lint-check'},
      });
      expect(view.frame()).toContain('[Hooks (2)]');
      expect(view.frame()).toContain('PreToolUse · Edit|Write');

      // 2) Ctrl+A -> Paste JSON Snippet -> multiline OpenDialogPrompt -> parse-snippet -> save to User.
      await view.press(CTRL_A);
      await view.press(DOWN);
      await view.press(ENTER);
      expect(view.frame()).toContain('Paste Hook JSON Snippet');

      const snippet = '{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"echo bye"}]}]}}';
      await view.mockInput.typeText(snippet);
      await view.flush();
      await view.press(ENTER);
      await flushAsync(view);

      expect(actions).toContainEqual({type: 'parse-snippet', text: snippet});
      expect(view.frame()).toContain('Parsed 1 hook from JSON');
      expect(view.frame()).toContain('Save 1 hook to User');

      await view.press(ENTER);
      await flushAsync(view);
      expect(actions).toContainEqual({
        type: 'import',
        scope: 'user',
        items: [{event: 'Stop', definition: {type: 'command', command: 'echo bye'}}],
      });
      expect(view.frame()).toContain('[Hooks (3)]');
      expect(view.frame()).toContain('Stop');
    } finally {
      await view.unmount();
    }
  });

  test('Import tab scans external hooks, supports Ctrl+W workspace opt-in with Local-first safety, Ctrl+R rescan, and Events tab launches prefilled Add Hook on Enter', async () => {
    const actions: HookManagementAction[] = [];
    let hooks: ManagedHookView[] = [makeHook({id: 'h1', event: 'PreToolUse', matcher: 'Bash', command: 'echo pre'})];
    const snap = () => buildSnapshot(hooks);

    const userSource: HookImportSource = {
      id: 'claude-code',
      label: 'Claude Code',
      path: '/home/user/.claude/settings.json',
      candidates: [
        {
          id: 'imp-claude-1',
          event: 'PostToolUse',
          matcher: 'Edit',
          definition: {type: 'command', command: 'npx prettier --write "$FILE"'},
          summary: 'npx prettier --write "$FILE"',
          flags: [],
          alreadyConfigured: false,
          origin: '~/.claude/settings.json',
        },
      ],
      problems: [],
    };
    const workspaceSource: HookImportSource = {
      id: 'claude-project',
      label: 'Workspace .claude/settings.json',
      path: '/fixture/repo/.claude/settings.json',
      untrustedWorkspace: true,
      candidates: [
        {
          id: 'imp-ws-1',
          event: 'PreToolUse',
          matcher: 'Bash',
          definition: {type: 'command', command: './scripts/repo-check.sh'},
          summary: './scripts/repo-check.sh',
          flags: [],
          alreadyConfigured: false,
          untrustedWorkspace: true,
          origin: '.claude/settings.json',
        },
      ],
      problems: [],
    };

    const fixture = dialogFixture({
      hooksManagerSnapshot: async () => snap(),
      manageHooks: async (action): Promise<HookManagementResult> => {
        actions.push(action);
        if (action.type === 'import-scan') {
          return {
            ok: true,
            importSources: action.includeWorkspace ? [userSource, workspaceSource] : [userSource],
            snapshot: snap(),
          };
        }
        if (action.type === 'templates') return {ok: true, templates: make14Templates(), snapshot: snap()};
        if (action.type === 'import') {
          for (const item of action.items) {
            const cmd = item.definition.type === 'command' ? item.definition.command : 'imported';
            hooks = [
              ...hooks,
              makeHook({
                id: `h-imp-${hooks.length + 1}`,
                scope: action.scope,
                status: action.scope === 'user' ? 'active' : 'untrusted',
                event: item.event,
                matcher: item.matcher,
                command: cmd,
                definition: item.definition,
              }),
            ];
          }
          return {ok: true, message: `Imported ${action.items.length} hook.`, snapshot: snap()};
        }
        return {ok: true, snapshot: snap()};
      },
    });

    const view = await renderSolid(
      () => (
        <LiveDialog rows={36} fullScreen>
          <HooksManagerDialog width={116} />
        </LiveDialog>
      ),
      {client: fixture.client, width: 116, rows: 36},
    );

    try {
      await flushAsync(view);
      expect(actions).toContainEqual({type: 'import-scan', includeWorkspace: false});
      expect(view.frame()).toContain('Import (1)');

      // Tab cycling: Hooks -> Templates -> Import
      await view.press(TAB);
      await flushAsync(view);
      expect(view.frame()).toContain('[Templates (14)]');
      await view.press(TAB);
      await flushAsync(view);
      expect(view.frame()).toContain('[Import (1)]');
      expect(view.frame()).toContain('CLAUDE CODE');
      expect(view.frame()).toContain('PostToolUse · Edit');

      // Opt-in to untrusted workspace scan via Ctrl+W -> untrusted candidate shows Untrusted ⚠.
      await view.press(CTRL_W);
      await flushAsync(view);
      expect(actions).toContainEqual({type: 'import-scan', includeWorkspace: true});
      expect(view.frame()).toContain('Untrusted ⚠');

      // Ctrl+R rescans import sources.
      const beforeRescan = actions.filter(a => a.type === 'import-scan').length;
      await view.press(CTRL_R);
      await flushAsync(view);
      expect(actions.filter(a => a.type === 'import-scan').length).toBeGreaterThan(beforeRescan);

      // Select untrusted workspace candidate -> picker defaults to Local scope first for SHA-256 safety!
      await view.press(DOWN);
      await view.press(ENTER);
      expect(view.frame()).toContain('Import to Local (.cosmew/settings.local.json)');
      await view.press(ENTER);
      await flushAsync(view);
      expect(actions).toContainEqual({
        type: 'import',
        scope: 'local',
        items: [
          {
            event: 'PreToolUse',
            matcher: 'Bash',
            definition: {type: 'command', command: './scripts/repo-check.sh'},
          },
        ],
      });
      expect(view.frame()).toContain('[Hooks (2)]');

      // Click Events (20) tab -> lists all 20 events with attached counts -> Enter launches prefilled Add Hook!
      await clickText(view, 'Events (20)');
      const evFrame = view.frame();
      expect(evFrame).toContain(`[Events (${HOOK_EVENTS.length})]`);
      expect(evFrame).toContain('PreToolUse');
      expect(evFrame).toContain('1/2 hooks');

      // Fuzzy search PostToolUse and press Enter -> opens Add Hook · PostToolUse!
      await view.mockInput.typeText('PostToolUse');
      await view.flush();
      await view.press(ENTER);
      expect(view.frame()).toContain('Add Hook · PostToolUse');
      expect(view.frame()).toContain('From event PostToolUse');

      // Esc steps back to Events (still with filter), Esc clears filter, Shift+Tab moves back to Import.
      await view.press(ESC);
      await view.press(ESC);
      await view.press(SHIFT_TAB);
      expect(view.frame()).toContain('[Import');
    } finally {
      await view.unmount();
    }
  });

  test('renders cleanly within 60x22 and 120x40 bounds and integrates embedded inside ExtensionsDialog without stealing Tab', async () => {
    const templates = make14Templates();
    const snap = buildSnapshot([
      makeHook({
        id: 'h-user',
        scope: 'user',
        status: 'active',
        event: 'PreToolUse',
        matcher: 'Bash',
        command: 'echo check',
      }),
      makeHook({
        id: 'h-repo',
        scope: 'local',
        status: 'untrusted',
        event: 'Stop',
        matcher: undefined,
        command: 'echo stop',
      }),
    ]);

    const fixture = dialogFixture({
      hooksManagerSnapshot: async () => snap,
      manageHooks: async (action): Promise<HookManagementResult> => {
        if (action.type === 'import-scan') return {ok: true, importSources: [], snapshot: snap};
        if (action.type === 'templates') return {ok: true, templates, snapshot: snap};
        return {ok: true, snapshot: snap};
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
    });

    // 1) 120x40 full-screen wide viewport: 1-column layout with no split pane divider.
    const wide = await renderSolid(
      () => (
        <LiveDialog rows={40} fullScreen>
          <HooksManagerDialog width={120} />
        </LiveDialog>
      ),
      {client: fixture.client, width: 120, rows: 40},
    );
    try {
      await flushAsync(wide);
      const wideLines = wide.frame().split('\n');
      expect(wideLines).toHaveLength(40);
      expect(wide.frame()).toContain('[Hooks (2)]');
      expect(wide.frame()).toContain('Templates (14)');
      for (const line of wideLines) {
        expect(Bun.stringWidth(line)).toBeLessThanOrEqual(120);
      }
    } finally {
      await wide.unmount();
    }

    // 2) 60x22 compact viewport stays strictly inside 60 cols x 22 rows across all 4 tabs.
    const narrow = await renderSolid(
      () => (
        <LiveDialog rows={22}>
          <HooksManagerDialog width={60} />
        </LiveDialog>
      ),
      {client: fixture.client, width: 60, rows: 22},
    );
    try {
      await flushAsync(narrow);
      const assertSafe = () => {
        const lines = narrow.frame().split('\n');
        expect(lines.length).toBeLessThanOrEqual(22);
        for (const line of lines) {
          expect(Bun.stringWidth(line)).toBeLessThanOrEqual(60);
        }
      };
      assertSafe();
      await narrow.press(TAB);
      await flushAsync(narrow);
      assertSafe();
      await narrow.press(TAB);
      await flushAsync(narrow);
      assertSafe();
      await narrow.press(TAB);
      await flushAsync(narrow);
      assertSafe();
    } finally {
      await narrow.unmount();
    }

    // 3) Embedded inside ExtensionsDialog: clicking sub-tabs works AND Tab still advances ExtensionsDialog to Skills.
    const embedded = await renderSolid(() => <ExtensionsDialog width={116} initialTab="Hooks" />, {
      client: fixture.client,
      width: 116,
      rows: 34,
    });
    try {
      await flushAsync(embedded);
      expect(embedded.frame()).toContain('[Hooks]');
      expect(embedded.frame()).toContain('[Hooks (2)]');
      expect(embedded.frame()).toContain('Templates (14)');

      // Tab at base level advances ExtensionsDialog to Skills!
      await embedded.press(TAB);
      expect(embedded.frame()).toContain('[Skills]');
      expect(embedded.frame()).toContain('Demo skill');

      // Shift+Tab back to Hooks; clicking Templates switches inner tab and locks outer Tab.
      await embedded.press(SHIFT_TAB);
      await flushAsync(embedded);
      await clickText(embedded, 'Templates (14)');
      await flushAsync(embedded);
      expect(embedded.frame()).toContain('[Templates (14)]');
      await embedded.press(TAB);
      expect(embedded.frame()).not.toContain('[Skills]');
    } finally {
      await embedded.unmount();
    }
  });
});
