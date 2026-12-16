/** @jsxImportSource @opentui/solid */
import {expect, spyOn, test, jest} from 'bun:test';
import {createSignal} from 'solid-js';
import type {PermissionPromptRequest} from '@cosmew/contracts';
import {Text} from '../../ui/primitives/primitives';
import {LiveDialog} from '../../ui/dialog/dialog-layout';
import {stringCells} from '../../ui/primitives/text-line';
import {renderSolid} from '../../testing/render-solid';
import {dialogFixture} from '../../testing/dialog-fixture';
import {ThemeEngine} from '../../theme/engine';
import {vietnamesePermissionQuestion, vietnamesePermissionTitle} from './copy';
import {permissionQuestion, permissionTitle} from './logic';
import {PermissionsDialog, PermissionRulesDialog} from './main';
import {usePermissions} from './use-permissions';
const DOWN = '\x1b[B',
  UP = '\x1b[A',
  ENTER = '\r';

test('rules are cached through local rerenders and refreshed on streaming and permission revisions', async () => {
  const fixture = dialogFixture();
  const reads = spyOn(fixture.client, 'permissionRules');
  let tick!: (n: number) => void;
  function Rules() {
    const [value, set] = createSignal(0);
    tick = set;
    const p = usePermissions();
    return <Text>{`${value()}: ${p.mode}: ${p.rules.allow.join(',')}`}</Text>;
  }
  const view = await renderSolid(() => <Rules />, {client: fixture.client});
  try {
    const initial = reads.mock.calls.length;
    expect(initial).toBe(1);
    for (let n = 1; n < 5; n++) {
      tick(n);
      await view.flush();
    }
    expect(reads.mock.calls.length).toBe(initial);
    jest.useFakeTimers();
    try {
      fixture.client.emitReactiveEvent('streaming');
      fixture.client.emitReactiveEvent('reasoning');
      expect(reads.mock.calls.length).toBe(initial);
      jest.advanceTimersByTime(49);
      expect(reads.mock.calls.length).toBe(initial);
      jest.advanceTimersByTime(1);
      expect(reads.mock.calls.length).toBeGreaterThan(initial);
    } finally {
      jest.useRealTimers();
    }
    await view.flush();
    fixture.client.addPermissionRule('allow', 'Bash(npm test:*)');
    await view.flush();
    expect(view.frame()).toContain('Bash(npm test:*)');
    fixture.client.setPermissionMode('plan');
    await view.flush();
    expect(view.frame()).toContain('4: plan');
  } finally {
    reads.mockRestore();
    await view.unmount();
  }
});

test('unavailable numeric decisions cannot approve; Escape and unmount deny', async () => {
  for (const close of ['escape', 'unmount']) {
    const fixture = dialogFixture();
    fixture.client.enqueuePermissionRequest({
      capability: 'process.execute',
      action: 'exec_command · NO SANDBOX',
      target: 'npm test',
      reason: 'Escalation',
      decisions: ['once'],
    });
    const view = await renderSolid(() => <PermissionsDialog />, {client: fixture.client});
    expect(view.frame()).toContain('NO SANDBOX');
    expect(view.frame()).toContain('❯ 2. No');
    await view.press('9');
    expect(fixture.client.listPendingPermissions()).toHaveLength(1);
    if (close === 'escape') await view.press('\x1b');
    await view.unmount();
    expect(fixture.client.listPermissions()[0]?.status).toBe('denied');
  }
});

test('sandbox execution focuses Yes, escaping and settings trust focus No', async () => {
  for (const commandSandbox of ['sandboxed', 'disabled', 'escape', 'excluded'] as const) {
    const fixture = dialogFixture();
    fixture.client.enqueuePermissionRequest({
      capability: 'process.execute',
      action: 'exec_command',
      target: 'echo ok',
      reason: 'Run',
      commandSandbox,
      decisions: ['once'],
    });
    const view = await renderSolid(() => <PermissionsDialog />, {client: fixture.client});
    try {
      expect(view.frame()).toContain(
        commandSandbox === 'escape' || commandSandbox === 'excluded' ? '❯ 2. No' : '❯ 1. Yes',
      );
      expect(fixture.client.listPendingPermissions()).toHaveLength(1);
    } finally {
      await view.unmount();
    }
  }
});

test('once, session and always resolve exactly their offered scope', async () => {
  for (const [key, status] of [
    ['1', 'approved_once'],
    ['2', 'approved_session'],
  ] as const) {
    const fixture = dialogFixture();
    fixture.client.enqueuePermissionRequest({capability: 'fs.read', action: 'read', target: 'a.ts', reason: 'Review'});
    const view = await renderSolid(() => <PermissionsDialog />, {client: fixture.client});
    try {
      await view.press(key);
      expect(fixture.client.listPermissions()[0]?.status).toBe(status);
      const repeated = fixture.client.enqueuePermissionRequest({
        capability: 'fs.read',
        action: 'read',
        target: 'a.ts',
        reason: 'Review',
      });
      expect(repeated.status).toBe(key === '2' ? 'approved_session' : 'pending');
    } finally {
      await view.unmount();
    }
  }
  const fixture = dialogFixture();
  fixture.client.enqueuePermissionRequest({
    capability: 'process.execute',
    action: 'exec_command',
    target: 'npm test',
    reason: 'Test',
    decisions: ['once', 'always'],
    alwaysRule: 'Bash(npm test:*)',
  });
  const view = await renderSolid(() => <PermissionsDialog />, {client: fixture.client});
  try {
    expect(view.frame()).toContain('Bash(npm test:*)');
    await view.press('2');
    expect(fixture.client.permissionRules().allow).toContain('Bash(npm test:*)');
    expect(fixture.client.listPermissions()[0]?.status).toBe('approved_always');
  } finally {
    await view.unmount();
  }
});

test('edit diff, amend feedback, and accept-edits Shift+Tab preserve SDK semantics', async () => {
  for (const amend of [true, false]) {
    const fixture = dialogFixture();
    fixture.client.enqueuePermissionRequest({
      capability: 'fs.write',
      action: 'apply_patch',
      target: 'a.ts',
      reason: 'Write',
      diffPreview: '--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-old\n+new',
    });
    const reasons: string[] = [];
    const view = await renderSolid(() => <PermissionsDialog onDenied={reason => reasons.push(reason)} />, {
      client: fixture.client,
    });
    try {
      expect(view.frame()).toContain('1 -old');
      expect(view.frame()).toContain('1 +new');
      expect(view.frame()).toContain('Esc to cancel · Tab to amend');
      if (amend) {
        await view.press('\t');
        await view.press('Keep old behavior');
        await view.press(ENTER);
        expect(reasons).toEqual(['Keep old behavior']);
        expect(fixture.client.listPermissions()[0]?.status).toBe('denied');
      } else {
        await view.press('\x1b[Z');
        expect(fixture.client.permissionMode()).toBe('acceptEdits');
        expect(fixture.client.listPermissions()[0]?.status).toBe('approved_once');
      }
    } finally {
      await view.unmount();
    }
  }
});

test('stale permission prompt cannot approve an already denied request', async () => {
  const fixture = dialogFixture();
  const pending = fixture.client.enqueuePermissionRequest({
    capability: 'fs.read',
    action: 'read',
    target: 'a.ts',
    reason: 'Read',
  });
  const view = await renderSolid(() => <PermissionsDialog />, {client: fixture.client});
  try {
    fixture.client.resolvePermission(pending.approvalId, pending.scopeHash, 'deny');
    await view.press('1');
    expect(fixture.client.listPermissions()[0]?.status).toBe('denied');
  } finally {
    await view.unmount();
  }
});

test('rules manager exposes only available modes and validates adding/removing rules', async () => {
  const fixture = dialogFixture();
  const view = await renderSolid(() => <PermissionRulesDialog />, {client: fixture.client});
  try {
    for (let i = 0; i < 1; i++) await view.press('\t');
    expect(view.frame()).toContain('accept edits');
    expect(view.frame()).toContain('plan mode');
    expect(view.frame()).not.toContain('bypass permissions');
    await view.press(DOWN);
    await view.press(ENTER);
    expect(fixture.client.permissionMode()).toBe('acceptEdits');
    for (let i = 0; i < 1; i++) await view.press('\x1b[Z');
    await view.press(ENTER); // Add a new rule… -> choose rule type
    await view.press(ENTER); // Allow -> choose settings file
    await view.press(ENTER); // local -> Rule pattern TextEntry
    expect(view.frame()).toContain('Rule pattern');
    expect(view.frame()).toContain('Examples: Bash(cmd:*)');
    await view.press('bad-rule');
    await view.press(ENTER);
    expect(fixture.client.permissionRules().allow).toEqual([]);
    expect(view.frame()).toContain('INVALID_INPUT');
    await view.press('Bash(npm test:*)');
    await view.press(ENTER);
    expect(fixture.client.permissionRules().allow).toContain('Bash(npm test:*)');
    expect(view.frame()).toContain('[Allow] Bash(npm test:*)');
    await view.press('c');
    expect(view.frame()).toContain('[Allow (1)]');
    await view.press('c');
    expect(view.frame()).toContain('[Ask (0)]');
    expect(view.frame()).not.toContain('Bash(npm test:*)');
    await view.press('c');
    await view.press('c');
    expect(view.frame()).toContain('[Allow] Bash(npm test:*)');
    await view.press(DOWN);
    await view.press(ENTER);
    await view.press(DOWN);
    await view.press(ENTER);
    expect(fixture.client.permissionRules().allow).toEqual([]);
  } finally {
    await view.unmount();
  }
});

test('diff paging preserves the chosen decision and never approves', async () => {
  const fixture = dialogFixture();
  fixture.client.enqueuePermissionRequest({
    capability: 'fs.write',
    action: 'apply_patch',
    target: 'a.ts',
    reason: 'Write',
    diffPreview: '@@ -0,0 +1,30 @@\n' + Array.from({length: 30}, (_, at) => `+preview-${at + 1}`).join('\n'),
  });
  const view = await renderSolid(() => <PermissionsDialog visibleRows={4} />, {client: fixture.client});
  try {
    expect(view.frame()).toContain('preview-1');
    await view.press('\x1b[6~');
    expect(view.frame()).toContain('preview-5');
    expect(fixture.client.listPendingPermissions()).toHaveLength(1);
    await view.press('\x1b[5~');
    expect(view.frame()).toContain('preview-1');
    await view.press(UP);
    expect(view.frame()).toContain('No');
  } finally {
    await view.unmount();
  }
});

test('compact short dialog keeps all choices and sandbox hint visible', async () => {
  const fixture = dialogFixture();
  fixture.client.enqueuePermissionRequest({
    capability: 'process.execute',
    action: 'exec_command',
    target: 'npm test\necho hi',
    reason: 'Run',
    commandSandbox: 'disabled',
    decisions: ['once', 'session', 'always'],
    alwaysRule: 'Bash(npm test:*)',
  });
  const view = await renderSolid(
    () => (
      <LiveDialog rows={12}>
        <PermissionsDialog />
      </LiveDialog>
    ),
    {client: fixture.client, width: 40, rows: 12},
  );
  try {
    for (const text of ['1. Yes', '2. Yes, for this session', '3. Yes, always', '4. No', 'Sandbox off'])
      expect(view.frame()).toContain(text);
  } finally {
    await view.unmount();
  }
});

for (const width of [40, 80, 120])
  for (const kind of ['read', 'bash', 'edit', 'web', 'mcp', 'outside'] as const)
    test(`${kind} permission frame matches Ink at ${width}`, async () => {
      const {settle} = await import('../../testing/wait');

      const fixture = dialogFixture();
      const base = {
        action: 'read',
        target: 'a.ts',
        reason: 'Review',
        decisions: ['once', 'session'] as ('once' | 'session')[],
      };
      const request =
        kind === 'bash'
          ? {
              ...base,
              capability: 'process.execute' as const,
              action: 'exec_command',
              target: 'npm test',
              commandSandbox: 'disabled' as const,
            }
          : kind === 'edit'
            ? {
                ...base,
                capability: 'fs.write' as const,
                action: 'apply_patch',
                diffPreview: '--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-old\n+new',
              }
            : kind === 'web'
              ? {...base, capability: 'network.search' as const, action: 'web_search', target: 'Solid docs'}
              : kind === 'mcp'
                ? {...base, capability: 'mcp.call' as const, action: 'mcp__server__tool', target: 'lookup'}
                : {...base, capability: 'fs.read' as const, target: kind === 'outside' ? '/tmp/external/a.ts' : 'a.ts'};
      fixture.client.enqueuePermissionRequest(request);

      const solid = await renderSolid(() => <PermissionsDialog width={width} visibleRows={8} />, {
        client: fixture.client,
        width,
        rows: 60,
      });
      try {
        await settle();
        const norm = (s: string) =>
          s
            .split('\n')
            .map(l => l.trimEnd())
            .join('\n')
            .trimEnd();
        expect(norm(solid.frame())).toMatchSnapshot();
      } finally {
        await solid.unmount();
      }
    });

test('all permission kinds preserve wording, target, exact offered choices and explicit confirmation', async () => {
  const cases = [
    ['fs.read', 'read .env', 'Read file'],
    ['process.execute', 'exec_command · NO SANDBOX', 'Bash command'],
    ['fs.write', 'edit', 'Edit file'],
    ['fs.write', 'write', 'Write file'],
    ['fs.write', 'apply_patch', 'Edit file'],
    ['network.connect', 'web_fetch', 'Fetch'],
    ['network.connect', 'Allow network', 'Network access'],
    ['mcp.call', 'mcp__sample__tool', 'MCP tool'],
    ['network.search', 'web_search', 'Web Search'],
  ] as const;
  for (const [capability, action, title] of cases) {
    const fixture = dialogFixture();
    fixture.client.enqueuePermissionRequest({
      capability,
      action,
      target: 'file.ts',
      reason: 'Review requested operation',
      decisions: ['once'],
      diffPreview: capability === 'fs.write' ? '--- a/file.ts\n+++ b/file.ts\n@@ -1 +1 @@\n-old\n+new' : undefined,
    });
    const view = await renderSolid(() => <PermissionsDialog width={80} visibleRows={10} onDenied={() => {}} />, {
      client: fixture.client,
    });
    try {
      const frame = view.frame();
      expect(frame).toContain(title);
      expect(frame).toContain('file.ts');
      expect(frame).not.toContain('Type to filter');
      expect(frame).toContain('Esc to cancel · Tab to amend');
      expect(frame).toContain(action.includes('NO SANDBOX') ? '❯ 2. No' : '❯ 1. Yes');
      expect(frame).toContain(capability === 'fs.write' ? '3. No' : '2. No');
      expect(frame).not.toContain(capability === 'fs.write' ? '4.' : '3.');
      if (capability === 'fs.write') {
        expect(frame).toContain('1 -old');
        expect(frame).toContain('1 +new');
      }
      expect(frame.indexOf('file.ts')).toBeLessThan(frame.indexOf('1. Yes'));
      await view.press('9');
      expect(fixture.client.listPendingPermissions()).toHaveLength(1);
      await view.press('1');
      expect(fixture.client.listPermissions()[0]?.status).toBe('approved_once');
    } finally {
      await view.unmount();
    }
  }
});

test('Create file preview is numbered without edit signs', async () => {
  const fixture = dialogFixture();
  fixture.client.enqueuePermissionRequest({
    capability: 'fs.write',
    action: 'write',
    target: 'poem.txt',
    reason: 'Create',
    decisions: ['once'],
    diffPreview: '--- /dev/null\n+++ b/poem.txt\n@@ -0,0 +1,2 @@\n+line one\n+line two',
  });
  const view = await renderSolid(() => <PermissionsDialog />, {client: fixture.client});
  try {
    for (const text of ['Create file', 'poem.txt', ' 1 line one', ' 2 line two']) expect(view.frame()).toContain(text);
  } finally {
    await view.unmount();
  }
});

test('network domain scope displays exact saved setting; nonexistent always rule is not offered', async () => {
  for (const alwaysRule of ['domain:api.test', undefined]) {
    const fixture = dialogFixture();
    fixture.client.enqueuePermissionRequest({
      capability: 'network.connect',
      action: 'network',
      target: 'api.test',
      reason: 'Fetch',
      decisions: ['once', 'session', 'always'],
      alwaysRule,
    });
    const view = await renderSolid(() => <PermissionsDialog />, {client: fixture.client});
    try {
      expect(view.frame()).toContain('1. Yes');
      expect(view.frame()).toContain('2. Yes, and don’t ask');
      if (alwaysRule) {
        expect(view.frame()).toContain('3. Yes, always allow this domain');
        expect(view.frame()).toContain('sandbox.network.allowedDomains: api.test');
        expect(view.frame()).toContain('4. No');
      } else {
        expect(view.frame()).toContain('3. No');
        expect(view.frame()).not.toContain('always allow');
      }
    } finally {
      await view.unmount();
    }
  }
});

test('repository settings trust defaults to skip and Enter never approves it implicitly', async () => {
  const fixture = dialogFixture();
  fixture.client.enqueuePermissionRequest({
    capability: 'settings.trust',
    action: 'Trust repository project settings',
    target: '.cosmew/settings.json',
    reason: 'allow rule: Bash(npm test:*)',
    decisions: ['session', 'always'],
  });
  const view = await renderSolid(() => <PermissionsDialog />, {client: fixture.client});
  try {
    for (const text of [
      'Trust settings',
      '1. Yes, trust this content during this session',
      '2. Yes, always trust this content (by hash)',
      'Ask again when the file changes',
      '❯ 3. No, skip this settings file',
    ])
      expect(view.frame()).toContain(text);
    expect(fixture.client.listPendingPermissions()).toHaveLength(1);
    await view.press(ENTER);
    expect(fixture.client.listPermissions()[0]?.status).toBe('denied');
  } finally {
    await view.unmount();
  }
});

test.each(['light', 'dark'] as const)('Vietnamese settings trust keeps skip focused at 40×15 in %s', async mode => {
  const fixture = dialogFixture();
  fixture.client.updateUserPreferences({uiLanguage: 'vi'});
  fixture.client.enqueuePermissionRequest({
    capability: 'settings.trust',
    action: 'Trust repository project settings',
    target: '.cosmew/settings.json',
    reason: 'allow rule: Bash(npm test:*)',
    decisions: ['session', 'always'],
  });
  const themeEngine = new ThemeEngine({env: {FORCE_COLOR: '3'}});
  await themeEngine.setTheme(mode);
  const view = await renderSolid(() => <PermissionsDialog />, {
    client: fixture.client,
    themeEngine,
    width: 40,
    rows: 15,
  });
  try {
    const frame = view.frame();
    expect(frame).toContain('Tin cậy cấu hình');
    expect(frame).toContain('.cosmew/settings.json');
    expect(frame).toContain('1. Tin cậy trong phiên này');
    expect(frame).toContain('2. Luôn tin cậy nội dung này');
    expect(frame).toContain('❯ 3. Không, bỏ qua tệp cấu hình này');
    expect(frame.split('\n').every(line => stringCells(line) <= 40)).toBe(true);
    await view.press(ENTER);
    expect(fixture.client.listPermissions()[0]?.status).toBe('denied');
  } finally {
    await view.unmount();
  }
});

test('Vietnamese sandbox escape describes full permissions and keeps the same offered decisions', async () => {
  const {client} = dialogFixture();
  client.updateUserPreferences({uiLanguage: 'vi'});
  client.enqueuePermissionRequest({
    capability: 'process.execute',
    action: 'Run WITHOUT SANDBOX in /fixture',
    target: 'printf hello',
    reason: 'WITHOUT THE SANDBOX: user diagnostics',
    decisions: ['once', 'session', 'always'],
    commandSandbox: 'escape',
    alwaysRule: 'Bash(printf *)',
    review: {cwd: '/fixture', justification: 'user diagnostics'},
  });
  const view = await renderSolid(() => <PermissionsDialog />, {client, width: 40, rows: 15});
  try {
    const frame = view.frame();
    expect(frame).toContain('KHÔNG CÓ SANDBOX');
    expect(frame).toContain('printf hello');
    expect(frame).toContain('Lý do: user diagnostics');
    expect(frame).toContain('1. Cho phép lần này');
    expect(frame).toContain('2. Cho phép cả phiên (không sandbox)');
    expect(frame).toContain('❯ 3. Từ chối');
    expect(frame).not.toContain('4.');
    await view.press(ENTER);
    expect(client.listPermissions()[0]?.status).toBe('denied');
  } finally {
    await view.unmount();
  }
});

test('manager shows pending settings grants and sends only the selected trust scope', async () => {
  for (const persist of [false, true]) {
    const fixture = dialogFixture();
    const snapshot = fixture.client.permissionSettings();
    const read = spyOn(fixture.client, 'permissionSettings').mockReturnValue({
      ...snapshot,
      pendingTrust: [
        {
          scope: 'project',
          path: '/workspace/.cosmew/settings.json',
          hash: 'content-hash',
          grants: ['allow rule: Bash(npm test:*)'],
        },
      ],
    });
    const trust = spyOn(fixture.client, 'approvePendingSettings').mockImplementation(() => {});
    const view = await renderSolid(() => <PermissionRulesDialog visibleRows={10} />, {
      client: fixture.client,
      width: 120,
    });
    try {
      for (let n = 0; n < 1; n++) await view.press('\t');
      expect(view.frame()).toContain('Trust project settings for this session');
      expect(view.frame()).toContain('allow rule: Bash(npm test:*)');
      expect(view.frame()).toContain('Always trust this content of project settings');
      expect(trust).not.toHaveBeenCalled();
      for (let n = 0; n < (persist ? 4 : 3); n++) await view.press(DOWN);
      await view.press(ENTER);
      expect(trust.mock.calls).toEqual([['/workspace/.cosmew/settings.json', persist]]);
    } finally {
      read.mockRestore();
      trust.mockRestore();
      await view.unmount();
    }
  }
});

test('wrapped rich accept-edits labels retain bold fragments and theme selected colours', async () => {
  const {TextAttributes, RGBA} = await import('@opentui/core');
  const {ThemeEngine} = await import('../../theme/engine');
  const theme = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: true});
  const fixture = dialogFixture();
  fixture.client.enqueuePermissionRequest({
    capability: 'fs.write',
    action: 'edit',
    target: 'a.ts',
    reason: 'Edit',
    decisions: ['once'],
  });
  const view = await renderSolid(() => <PermissionsDialog />, {
    client: fixture.client,
    themeEngine: theme,
    width: 40,
    rows: 60,
  });
  try {
    const spans = view.captureSpans().lines.flatMap(line => line.spans);
    expect(spans.some(span => span.text.includes('accept edits') && !!(span.attributes & TextAttributes.BOLD))).toBe(
      true,
    );
    expect(
      spans.some(span => span.text.includes('Yes, and switch to') && !(span.attributes & TextAttributes.BOLD)),
    ).toBe(true);
    const selected = spans.find(span => span.text.includes('❯'));
    expect(selected?.fg.equals(RGBA.fromHex('#8abeb7'))).toBe(true);
  } finally {
    await view.unmount();
  }
});

test('diff wheel pages independently of permission focus and requires explicit approval', async () => {
  const fixture = dialogFixture();
  fixture.client.enqueuePermissionRequest({
    capability: 'fs.write',
    action: 'apply_patch',
    target: 'a.ts',
    reason: 'Write',
    diffPreview: '@@ -0,0 +1,30 @@\n' + Array.from({length: 30}, (_, at) => `+preview-${at + 1}`).join('\n'),
  });
  const view = await renderSolid(() => <PermissionsDialog visibleRows={4} />, {client: fixture.client});
  try {
    await view.press('\x1b[6~');
    const y = view
      .frame()
      .split('\n')
      .findIndex(line => line.includes('preview-5'));
    await view.mockMouse.scroll(5, y, 'down');
    await view.flush();
    expect(view.frame()).toContain('preview-8');
    expect(view.frame()).toContain('❯ 1. Yes');
    expect(fixture.client.listPendingPermissions()).toHaveLength(1);
    await view.press('\x1b[5~');
    expect(view.frame()).toContain('preview-4');
    const noRow = view
      .frame()
      .split('\n')
      .findIndex(line => line.includes('5. No') || line.includes('4. No'));
    await view.mockMouse.click(8, noRow);
    await view.flush();
    expect(fixture.client.listPendingPermissions()).toHaveLength(1);
    expect(view.frame()).toContain('❯ 4. No');
  } finally {
    await view.unmount();
  }
});

test('permission rules still refresh while the SDK is streaming an actual turn', async () => {
  const {selection} = await import('../../testing/dialog-fixture');
  const fixture = dialogFixture({
    startSession: () => ({id: 'rules-stream', selection, messages: []}),
    async *sendTurn() {
      yield {type: 'textDelta', text: 'Streaming'};
    },
  });
  function Rules() {
    const p = usePermissions();
    return <Text>{p.rules.allow.join(',')}</Text>;
  }
  const view = await renderSolid(() => <Rules />, {client: fixture.client});
  const events = fixture.client.sendMessage('Question')[Symbol.asyncIterator]();
  try {
    await events.next();
    fixture.client.addPermissionRule('allow', 'Read(src/**)');
    await view.flush();
    expect(view.frame()).toContain('Read(src/**)');
  } finally {
    await events.return?.();
    await view.unmount();
  }
});

test('permission queue badge, NO SANDBOX session suffix, risk colors, and grant deduplication', async () => {
  const {RGBA} = await import('@opentui/core');
  const {ThemeEngine} = await import('../../theme/engine');
  const {PermissionRequestDialog} = await import('./main');
  const theme = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: true});

  // 1) NO SANDBOX escape/excluded -> error accent + (NO SANDBOX) on session option; disabled does not get suffix
  for (const sandboxMode of ['escape', 'excluded', 'disabled'] as const) {
    const fixture = dialogFixture();
    const req = fixture.client.enqueuePermissionRequest({
      capability: 'process.execute',
      action: sandboxMode === 'disabled' ? 'exec_command' : 'exec_command · NO SANDBOX',
      target: 'git status',
      reason: 'Check status',
      commandSandbox: sandboxMode,
      decisions: ['once', 'session'],
    });
    const view = await renderSolid(
      () => <PermissionRequestDialog request={req} pendingCount={3} width={80} onDenied={() => {}} />,
      {client: fixture.client, themeEngine: theme, width: 80, rows: 24},
    );
    try {
      const frame = view.frame();
      expect(frame).toContain('(1 of 3 pending)');
      if (sandboxMode === 'disabled') {
        expect(frame).not.toContain('(NO SANDBOX)');
      } else {
        expect(frame).toContain('2. Yes, and don’t ask again for this scope during this session (NO SANDBOX)');
        const ruleSpan = view
          .captureSpans()
          .lines.flatMap(line => line.spans)
          .find(s => s.text.includes('─'));
        expect(ruleSpan?.fg.equals(RGBA.fromHex(theme.getActiveTokens().error))).toBe(true);
      }
    } finally {
      await view.unmount();
    }
  }

  // Compact 40x12 NO SANDBOX still displays (NO SANDBOX) on session option without truncating it away
  const compactSandbox = dialogFixture();
  const compactReq = compactSandbox.client.enqueuePermissionRequest({
    capability: 'process.execute',
    action: 'exec_command · NO SANDBOX',
    target: 'git status',
    reason: 'Host command',
    commandSandbox: 'escape',
    decisions: ['once', 'session'],
  });
  const compactView = await renderSolid(
    () => (
      <LiveDialog rows={12}>
        <PermissionRequestDialog request={compactReq} width={40} onDenied={() => {}} />
      </LiveDialog>
    ),
    {client: compactSandbox.client, width: 40, rows: 12},
  );
  try {
    expect(compactView.frame()).toContain('2. Yes, this session (NO SANDBOX)');
  } finally {
    await compactView.unmount();
  }

  // 2) High-risk non-NO-SANDBOX request uses warning header status + warning accent
  const highFixture = dialogFixture();
  const highReq = highFixture.client.enqueuePermissionRequest({
    capability: 'fs.read',
    action: 'read',
    target: 'secret.txt',
    reason: 'Inspect secret config',
    riskLevel: 'high',
    decisions: ['once', 'session'],
  });
  const highView = await renderSolid(() => <PermissionRequestDialog request={highReq} width={80} />, {
    client: highFixture.client,
    themeEngine: theme,
    width: 80,
    rows: 24,
  });
  try {
    expect(highView.frame()).toContain('High risk');
    expect(highView.frame()).toContain('Esc to cancel');
    expect(highView.frame()).not.toContain('Tab to amend');
    const statusSpan = highView
      .captureSpans()
      .lines.flatMap(line => line.spans)
      .find(s => s.text.includes('High risk'));
    expect(statusSpan?.fg.equals(RGBA.fromHex(theme.getActiveTokens().warning))).toBe(true);
  } finally {
    await highView.unmount();
  }

  // 3) Deduplicates Grants:/Arguments: lines and hides Tab to amend for settings.trust even with onDenied
  const trustFixture = dialogFixture();
  const trustReq = trustFixture.client.enqueuePermissionRequest({
    capability: 'settings.trust',
    action: 'Trust repository local settings',
    target: '/fixture/.cosmew/settings.local.json',
    reason: 'Allows WebSearch',
    review: {arguments: 'allow WebSearch\nadd working directory /fixture/tools'},
    decisions: ['session', 'always'],
  });
  const trustView = await renderSolid(
    () => <PermissionRequestDialog request={trustReq} width={80} onDenied={() => {}} />,
    {client: trustFixture.client, width: 80, rows: 24},
  );
  try {
    const frame = trustView.frame();
    expect(frame.match(/Grants: allow WebSearch/g)).toHaveLength(1);
    expect(frame).toContain('add working directory /fixture/tools');
    expect(frame).toContain('Esc to cancel');
    expect(frame).not.toContain('Tab to amend');
  } finally {
    await trustView.unmount();
  }

  // 4) Single-key JSON arguments in MCP request do not duplicate in body
  const mcpFixture = dialogFixture();
  const mcpReq = mcpFixture.client.enqueuePermissionRequest({
    capability: 'mcp.call',
    action: 'mcp__catalog__search',
    target: 'mcp__catalog__search',
    review: {arguments: '{\n  "query": "parser"\n}'},
    reason: 'Search catalog',
    decisions: ['once'],
  });
  const mcpView = await renderSolid(() => <PermissionRequestDialog request={mcpReq} width={80} />, {
    client: mcpFixture.client,
    width: 80,
    rows: 24,
  });
  try {
    const frame = mcpView.frame();
    expect(frame.match(/"query": "parser"/g)).toHaveLength(1);
  } finally {
    await mcpView.unmount();
  }
});

test('multi-line short commands stay contiguous without Cwd/Reason splitting them, and amend preserves draft and body scroll', async () => {
  const {PermissionRequestDialog} = await import('./main');
  const fixture = dialogFixture();
  const shortCmd = fixture.client.enqueuePermissionRequest({
    capability: 'process.execute',
    action: 'exec_command',
    target: 'git status\ngit diff --stat',
    review: {cwd: '/workspace'},
    reason: 'Inspect changes',
    commandSandbox: 'disabled',
    decisions: ['once', 'session'],
  });
  const shortView = await renderSolid(
    () => <PermissionRequestDialog request={shortCmd} width={80} onDenied={() => {}} />,
    {client: fixture.client, width: 80, rows: 24},
  );
  try {
    const lines = shortView.frame().split('\n');
    const firstCmd = lines.findIndex(line => line.includes('git status'));
    const secondCmd = lines.findIndex(line => line.includes('git diff --stat'));
    const cwdLine = lines.findIndex(line => line.includes('Cwd: /workspace'));
    expect(secondCmd).toBe(firstCmd + 1);
    expect(cwdLine).toBeGreaterThan(secondCmd);
  } finally {
    await shortView.unmount();
  }

  // Amend preserves draft across Tab/Esc toggles and keeps DialogBody PgDn scrolling working
  const longFixture = dialogFixture();
  const longReq = longFixture.client.enqueuePermissionRequest({
    capability: 'process.execute',
    action: 'exec_command',
    target: ['first-cmd-line', ...Array.from({length: 20}, (_, i) => `cmd-line-${i + 2}`), 'last-cmd-line'].join('\n'),
    review: {cwd: '/workspace'},
    reason: 'Long script',
    commandSandbox: 'disabled',
    decisions: ['once'],
  });
  const denied: string[] = [];
  const longView = await renderSolid(
    () => (
      <LiveDialog rows={16}>
        <PermissionRequestDialog request={longReq} width={80} visibleRows={3} onDenied={r => denied.push(r)} />
      </LiveDialog>
    ),
    {client: longFixture.client, width: 80, rows: 16},
  );
  try {
    await longView.press('\t');
    await longView.press('Use safer flag');
    expect(longView.frame()).toContain('Use safer flag');
    // Body remains scrollable with PgDn while amending
    await longView.press('\x1b[6~');
    expect(longView.frame()).not.toContain('cmd-line-2');
    // Esc exits amend without clearing draft; Tab reopens with draft preserved
    await longView.press('\x1b');
    expect(longView.frame()).toContain('1. Yes');
    await longView.press('\t');
    expect(longView.frame()).toContain('Use safer flag');
    await longView.press('\r');
    expect(denied).toEqual(['Use safer flag']);
  } finally {
    await longView.unmount();
  }
});

function locateText(frame: string, needle: string): {col: number; row: number} {
  const lines = frame.split('\n');
  const row = lines.findIndex(line => line.includes(needle));
  expect(row, `expected frame to contain ${JSON.stringify(needle)}`).toBeGreaterThanOrEqual(0);
  const idx = lines[row]!.indexOf(needle);
  return {col: stringCells(lines[row]!.slice(0, idx)) + 1, row};
}

test('permission request footer buttons trigger amend, submit, back, cancel and revoke while option click only highlights', async () => {
  const {PermissionRequestDialog} = await import('./main');
  const fixture = dialogFixture();
  const req = fixture.client.enqueuePermissionRequest({
    capability: 'fs.write',
    action: 'edit',
    target: 'app.ts',
    reason: 'Update handler',
    decisions: ['once', 'session'],
  });
  const denied: string[] = [];
  const view = await renderSolid(
    () => <PermissionRequestDialog request={req} width={80} onDenied={reason => denied.push(reason)} />,
    {client: fixture.client, width: 80, rows: 24},
  );
  try {
    // Clicking an OptionList row only moves highlight without approving or denying.
    const noPos = locateText(view.frame(), '4. No');
    await view.mockMouse.click(noPos.col, noPos.row);
    await view.flush();
    expect(view.frame()).toContain('❯ 4. No');
    expect(fixture.client.listPendingPermissions()).toHaveLength(1);
    expect(denied).toEqual([]);

    // Click Tab to amend on footer -> opens comment input.
    const amendPos = locateText(view.frame(), 'Tab to amend');
    await view.mockMouse.click(amendPos.col, amendPos.row);
    await view.flush();
    expect(view.frame()).toContain('Tell Cosmew what to do differently');
    await view.press('Prefer minimal diff');

    // Click Esc back on amend footer -> closes comment without denying and preserves draft.
    const backPos = locateText(view.frame(), 'Esc back');
    await view.mockMouse.click(backPos.col, backPos.row);
    await view.flush();
    expect(fixture.client.listPendingPermissions()).toHaveLength(1);
    expect(view.frame()).toContain('1. Yes');

    // Re-open comment via Tab to amend, then click Enter submit on footer -> denies with comment.
    const reopenPos = locateText(view.frame(), 'Tab to amend');
    await view.mockMouse.click(reopenPos.col, reopenPos.row);
    await view.flush();
    expect(view.frame()).toContain('Prefer minimal diff');
    const submitPos = locateText(view.frame(), 'Enter submit');
    await view.mockMouse.click(submitPos.col, submitPos.row);
    await view.flush();
    expect(denied).toEqual(['Prefer minimal diff']);
    expect(fixture.client.listPermissions()[0]?.status).toBe('denied');
  } finally {
    await view.unmount();
  }

  // Click Esc to cancel on main footer denies directly; Ctrl+X revoke grants calls revokeToolGrants.
  let activeGrants = ['fs.read:/fixture/first.ts'];
  const fixture2 = dialogFixture({
    toolGrants: {
      list: () => [...activeGrants],
      clear: () => {
        activeGrants = [];
      },
    },
  });
  expect(fixture2.client.listToolGrants()).toEqual(['fs.read:/fixture/first.ts']);

  const req2 = fixture2.client.enqueuePermissionRequest({
    capability: 'fs.read',
    action: 'read',
    target: 'second.ts',
    reason: 'Inspect',
    decisions: ['once'],
  });
  const revokeSpy = spyOn(fixture2.client, 'revokeToolGrants');
  const view2 = await renderSolid(() => <PermissionRequestDialog request={req2} width={80} onDenied={() => {}} />, {
    client: fixture2.client,
    width: 80,
    rows: 24,
  });
  try {
    expect(view2.frame()).toContain('Ctrl+X revoke grants');
    const revokePos = locateText(view2.frame(), 'Ctrl+X revoke grants');
    await view2.mockMouse.click(revokePos.col, revokePos.row);
    await view2.flush();
    expect(revokeSpy).toHaveBeenCalledTimes(1);
    expect(fixture2.client.listToolGrants()).toEqual([]);
    expect(view2.frame()).not.toContain('Ctrl+X revoke grants');
    expect(fixture2.client.listPendingPermissions()).toHaveLength(1);

    const cancelPos = locateText(view2.frame(), 'Esc to cancel');
    await view2.mockMouse.click(cancelPos.col, cancelPos.row);
    await view2.flush();
    expect(fixture2.client.listPendingPermissions()).toHaveLength(0);
    expect(fixture2.client.listPermissions().find(item => item.approvalId === req2.approvalId)?.status).toBe('denied');
  } finally {
    revokeSpy.mockRestore();
    await view2.unmount();
  }
});

test('permission rules sub-views expose clickable BreadcrumbBar back to Permissions', async () => {
  const fixture = dialogFixture();
  fixture.client.addPermissionRule('allow', 'Bash(npm test:*)');
  const view = await renderSolid(() => <PermissionRulesDialog />, {client: fixture.client, width: 80, rows: 24});
  try {
    // Enter Add rule flow -> effect step -> click ← Permissions returns to root view.
    await view.press(ENTER);
    expect(view.frame()).toContain('Add rule: choose rule type');
    expect(view.frame()).toContain('← Permissions');
    const back1 = locateText(view.frame(), '← Permissions');
    await view.mockMouse.click(back1.col, back1.row);
    await view.flush();
    expect(view.frame()).toContain('Add a new rule…');
    expect(view.frame()).not.toContain('Add rule: choose rule type');

    // Enter Remove rule flow -> click ← Permissions returns to root without deleting rule.
    await view.press(DOWN);
    await view.press(ENTER);
    expect(view.frame()).toContain('Remove allow rule');
    expect(view.frame()).toContain('← Permissions');
    const back2 = locateText(view.frame(), '← Permissions');
    await view.mockMouse.click(back2.col, back2.row);
    await view.flush();
    expect(view.frame()).toContain('[Allow] Bash(npm test:*)');
    expect(fixture.client.permissionRules().allow).toEqual(['Bash(npm test:*)']);
  } finally {
    await view.unmount();
  }
});

test('PermissionRulesDialog renders StudioTabs with attention badge, semantic StudioOverview, StudioProblemCard quick fix, and full-width ClickableFooterBar', async () => {
  const {RGBA} = await import('@opentui/core');
  const {onMount, Show} = await import('solid-js');
  const {useOverlay} = await import('../../contexts/overlay');
  const {ThemeEngine} = await import('../../theme/engine');
  const theme = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: true});
  const fixture = dialogFixture();
  fixture.client.addPermissionRule('allow', 'Bash(npm test:*)');
  const baseSnapshot = fixture.client.permissionSettings();
  const readSpy = spyOn(fixture.client, 'permissionSettings').mockReturnValue({
    ...baseSnapshot,
    pendingTrust: [
      {
        scope: 'project',
        path: '/workspace/.cosmew/settings.json',
        hash: 'sha256-test',
        grants: ['allow rule: Bash(git status:*)'],
      },
    ],
  });
  const trustSpy = spyOn(fixture.client, 'approvePendingSettings').mockImplementation(() => {});

  function RoutedPermissionsHarness() {
    const overlay = useOverlay();
    onMount(() => {
      overlay.open('permissions', () => <PermissionRulesDialog />);
    });
    return (
      <Show when={overlay.active}>
        {entry => {
          const content = entry().content;
          return typeof content === 'function' ? content() : content;
        }}
      </Show>
    );
  }

  const view = await renderSolid(() => <RoutedPermissionsHarness />, {
    client: fixture.client,
    themeEngine: theme,
    width: 120,
    rows: 30,
  });
  try {
    const frame = view.frame();
    expect(frame).toContain('Rules (1)');
    expect(frame).toContain('Mode & Trust (1) !');
    expect(frame).toContain('Blocked (0)');
    expect(frame).toContain('Workspace (1)');
    expect(frame).toContain('Mode: default · 1 rules · Sandbox OFF · 1 untrusted');
    expect(frame).toContain('⚠ Untrusted repository settings');
    expect(frame).toContain('Quick fix: open Mode & Trust');

    // Semantic overview colors use theme tokens (info for rules, warning for Sandbox OFF / untrusted).
    const spans = view.captureSpans().lines.flatMap(line => line.spans);
    const rulesSpan = spans.find(span => span.text.includes('1 rules'));
    const sandboxSpan = spans.find(span => span.text.includes('Sandbox OFF'));
    expect(rulesSpan?.fg.equals(RGBA.fromHex(theme.getActiveTokens().info))).toBe(true);
    expect(sandboxSpan?.fg.equals(RGBA.fromHex(theme.getActiveTokens().warning))).toBe(true);

    // Full-width ClickableFooterBar renders below the MasterDetailPane box.
    const lines = frame.split('\n');
    const bottomBorderRow = lines.findIndex(line => line.includes('└'));
    const footerPos = locateText(frame, 'Enter add rule');
    expect(footerPos.row).toBeGreaterThan(bottomBorderRow);
    expect(lines[footerPos.row]).toContain('c filter type');
    expect(lines[footerPos.row]).toContain('n new');
    expect(lines[footerPos.row]).toContain('Tab switch');
    expect(lines[footerPos.row]).toContain('Esc close');

    // Click StudioProblemCard quick fix -> switches to Mode & Trust without approving settings.
    const fixPos = locateText(frame, 'Quick fix: open Mode & Trust');
    await view.mockMouse.click(fixPos.col, fixPos.row);
    await view.flush();
    expect(trustSpy).not.toHaveBeenCalled();
    expect(view.frame()).toContain('Trust project settings for this session');

    // Highlight pending trust item -> Inspector shows SHA-256 StudioProblemCard above grants list.
    for (let i = 0; i < 3; i++) await view.press(DOWN);
    expect(view.frame()).toContain('⚠ Untrusted project settings (SHA-256)');
    expect(view.frame()).toContain('exact SHA-256 content');
    expect(view.frame()).toContain('allow rule: Bash(git status:*)');
    expect(trustSpy).not.toHaveBeenCalled();

    // Click Rules tab in StudioTabs -> returns to Rules.
    const rulesTabPos = locateText(view.frame(), 'Rules (1)');
    await view.mockMouse.click(rulesTabPos.col, rulesTabPos.row);
    await view.flush();
    expect(view.frame()).toContain('Add a new rule…');

    // Click `c filter type` in footer -> cycles rule filter.
    const filterPos = locateText(view.frame(), 'c filter type');
    await view.mockMouse.click(filterPos.col, filterPos.row);
    await view.flush();
    expect(view.frame()).toContain('[Allow (1)]');

    // Click `n new` in footer -> starts add flow, then Esc returns.
    const newPos = locateText(view.frame(), 'n new');
    await view.mockMouse.click(newPos.col, newPos.row);
    await view.flush();
    expect(view.frame()).toContain('Add allow rule: which settings file?');
    await view.press('\x1b');
    expect(view.frame()).toContain('Add a new rule…');

    // Focus inspector with Alt+→ -> footer switches to detail mode; click back to list restores master focus.
    await view.press('\x1b[1;3C');
    expect(view.frame()).toContain('Alt+←/Esc back to list');
    const backPos = locateText(view.frame(), 'Alt+←/Esc back to list');
    await view.mockMouse.click(backPos.col, backPos.row);
    await view.flush();
    expect(view.frame()).toContain('Tab switch');

    // Click `Tab switch` -> switches to Mode & Trust; click `Esc close` -> closes overlay.
    const tabSwitchPos = locateText(view.frame(), 'Tab switch');
    await view.mockMouse.click(tabSwitchPos.col, tabSwitchPos.row);
    await view.flush();
    expect(view.frame()).toContain('Session permission mode');
    const closePos = locateText(view.frame(), 'Esc close');
    await view.mockMouse.click(closePos.col, closePos.row);
    await view.flush();
    expect(view.frame()).not.toContain('Permissions');
  } finally {
    readSpy.mockRestore();
    trustSpy.mockRestore();
    await view.unmount();
  }
});

test('PermissionRulesDialog stays legible with compact StudioTabs and ClickableFooterBar at 40x15', async () => {
  const fixture = dialogFixture();
  fixture.client.addPermissionRule('allow', 'Bash(npm test:*)');
  const baseSnapshot = fixture.client.permissionSettings();
  const readSpy = spyOn(fixture.client, 'permissionSettings').mockReturnValue({
    ...baseSnapshot,
    pendingTrust: [
      {
        scope: 'project',
        path: '/workspace/.cosmew/settings.json',
        hash: 'sha256-compact',
        grants: ['allow rule: Bash(git status:*)'],
      },
    ],
  });
  const view = await renderSolid(
    () => (
      <LiveDialog rows={15}>
        <PermissionRulesDialog />
      </LiveDialog>
    ),
    {client: fixture.client, width: 40, rows: 15},
  );
  try {
    const frame = view.frame();
    expect(frame).toContain('[Rules(1)]');
    expect(frame).toContain('Mode(1)');
    expect(frame).toContain('Dirs(1)');
    expect(frame).toContain('Mode: default');
    expect(frame).toContain('Add a new rule…');
    expect(frame).toContain('Enter add');
    expect(frame).toContain('Tab switch');
    expect(frame).toContain('Esc close');
    await view.press('\t');
    expect(view.frame()).toContain('Sandbox OFF');
  } finally {
    readSpy.mockRestore();
    await view.unmount();
  }
});

test('PermissionRulesDialog fills full-screen 120x40 viewport with expanded list, footerDivider, ✕ Esc close, and Rich Inspector StudioMetaGrid', async () => {
  const {onMount, Show} = await import('solid-js');
  const {useOverlay} = await import('../../contexts/overlay');
  const fixture = dialogFixture();
  for (let i = 0; i < 20; i++) {
    fixture.client.addPermissionRule('allow', `Bash(cmd-${String(i).padStart(2, '0')}:*)`);
  }
  const blockedReq = fixture.client.enqueuePermissionRequest({
    capability: 'process.execute',
    action: 'exec_command',
    target: 'rm -rf /tmp/demo',
    reason: 'Denied by safety review',
    decisions: ['once'],
  });
  fixture.client.resolvePermission(blockedReq.approvalId, blockedReq.scopeHash, 'deny');

  const baseSnapshot = fixture.client.permissionSettings();
  const manyGrants = Array.from({length: 10}, (_, i) => `allow rule: Bash(grant-${String(i + 1).padStart(2, '0')}:*)`);
  const readSpy = spyOn(fixture.client, 'permissionSettings').mockReturnValue({
    ...baseSnapshot,
    additionalDirectories: ['/workspace/extra'],
    pendingTrust: [
      {
        scope: 'project',
        path: '/workspace/.cosmew/settings.json',
        hash: 'sha256-fullheight',
        grants: manyGrants,
      },
    ],
  });
  const trustSpy = spyOn(fixture.client, 'approvePendingSettings').mockImplementation(() => {});

  function RoutedFullScreenPermissions() {
    const overlay = useOverlay();
    onMount(() => {
      overlay.open('permissions', () => (
        <LiveDialog rows={40} fullScreen>
          <PermissionRulesDialog />
        </LiveDialog>
      ));
    });
    return (
      <Show when={overlay.active}>
        {entry => {
          const content = entry().content;
          return typeof content === 'function' ? content() : content;
        }}
      </Show>
    );
  }

  const view = await renderSolid(() => <RoutedFullScreenPermissions />, {
    client: fixture.client,
    width: 120,
    rows: 40,
  });
  try {
    const frame = view.frame();
    const lines = frame.split('\n');
    expect(lines).toHaveLength(40);
    expect(lines[1]).toContain('Permissions');
    expect(lines[1]).toContain('✕ Esc');
    expect(lines[38]).toContain('─'.repeat(116));
    expect(lines[39]).toContain('Enter add rule');
    expect(lines[39]).toContain('Esc close');
    // Inspector border stretches down to the rows immediately above footerDivider.
    expect(lines[36]).toContain('│');
    expect(lines[37]).toMatch(/[│└]/);

    // Expanded full-height picker shows all 20 rules at once without clamping at 10–12 rows.
    expect(frame).toContain('Add a new rule…');
    expect(frame).toContain('[Allow] Bash(cmd-00:*)');
    expect(frame).toContain('[Allow] Bash(cmd-19:*)');

    // Rules tab (add): StudioSection + StudioMetaGrid + full 6 pattern syntax examples.
    expect(frame).toContain('Rule overview');
    expect(frame).toMatch(/Precedence\s+Deny > Ask > Allow > Mode/);
    expect(frame).toMatch(/Allow \/ Ask \/ Deny\s+20 allow · 0 ask · 0 deny/);
    expect(frame).toMatch(/Layers\s+local > project > user/);
    expect(frame).toContain('Pattern syntax');
    expect(frame).toContain('Bash(npm test:*)');
    expect(frame).toContain('Read(./src/**)');
    expect(frame).toContain('Edit(./src/**)');
    expect(frame).toContain('WebFetch(domain:x)');
    expect(frame).toContain('WebSearch');
    expect(frame).toContain('mcp__server__tool');

    // Highlight an existing rule -> Rule details StudioMetaGrid.
    await view.press(DOWN);
    const ruleFrame = view.frame();
    expect(ruleFrame).toContain('Rule details');
    expect(ruleFrame).toMatch(/Effect\s+Allow/);
    expect(ruleFrame).toMatch(/Pattern\s+Bash\(cmd-00:\*\)/);
    expect(ruleFrame).toMatch(/Layer\s+local/);
    expect(ruleFrame).toMatch(/Trust\s+Trusted settings layer/);

    // Mode & Trust tab -> Mode & protection StudioMetaGrid + expanded pending trust grants (never auto-approves).
    await view.press('\t');
    const modeFrame = view.frame();
    expect(modeFrame).toContain('Mode & protection');
    expect(modeFrame).toMatch(/Active mode\s+default/);
    expect(modeFrame).toMatch(/Sandbox\s+Disabled/);
    expect(modeFrame).toMatch(/Auto-allow Bash\s+Disabled/);
    expect(modeFrame).toMatch(/Allowed domains\s+0/);
    expect(modeFrame).toMatch(/Session grants\s+0 active/);
    expect(modeFrame).toContain('grant-08');
    expect(trustSpy).not.toHaveBeenCalled();

    // Highlight pending trust entry -> SHA-256 card + up to 10 grants visible on tall screen.
    for (let i = 0; i < 3; i++) await view.press(DOWN);
    const trustFrame = view.frame();
    expect(trustFrame).toContain('⚠ Untrusted project settings (SHA-256)');
    expect(trustFrame).toContain('grant-10');
    expect(trustSpy).not.toHaveBeenCalled();

    // Blocked tab -> StudioSection + StudioMetaGrid (Action, Target, Outcome, Reason).
    await view.press('\t');
    const blockedFrame = view.frame();
    expect(blockedFrame).toContain('Blocked request details');
    expect(blockedFrame).toMatch(/Action\s+exec_command/);
    expect(blockedFrame).toMatch(/Target\s+rm -rf \/tmp\/demo/);
    expect(blockedFrame).toMatch(/Outcome\s+denied/);
    expect(blockedFrame).toMatch(/Reason\s+Denied by safety review/);

    // Workspace tab -> StudioSection + StudioMetaGrid (Directory, Scope, Hard guards).
    await view.press('\t');
    const wsFrame = view.frame();
    expect(wsFrame).toContain('Working directories & hard guards');
    expect(wsFrame).toMatch(/Directory\s+/);
    expect(wsFrame).toMatch(/Scope\s+Working directory/);
    expect(wsFrame).toMatch(/Hard guards\s+\.git, \.cosmew, ~\/\.ssh, ~\/\.aws, keychain/);

    // Click top-right ✕ Esc -> closes overlay cleanly without approving pending trust.
    const closePos = locateText(view.frame(), '✕ Esc');
    await view.mockMouse.click(closePos.col, closePos.row);
    await view.flush();
    expect(view.frame()).not.toContain('Permissions');
    expect(trustSpy).not.toHaveBeenCalled();
  } finally {
    readSpy.mockRestore();
    trustSpy.mockRestore();
    await view.unmount();
  }
});

test('PermissionRulesDialog stays safe and hides ✕ Esc and footerDivider in fullScreen 40x15', async () => {
  const fixture = dialogFixture();
  fixture.client.addPermissionRule('allow', 'Bash(npm test:*)');
  const view = await renderSolid(
    () => (
      <LiveDialog rows={15} fullScreen>
        <PermissionRulesDialog />
      </LiveDialog>
    ),
    {client: fixture.client, width: 40, rows: 15},
  );
  try {
    const frame = view.frame();
    const lines = frame.split('\n');
    expect(lines.length).toBeLessThanOrEqual(15);
    expect(frame).not.toContain('✕ Esc');
    expect(lines.some(line => line.trim() === '─'.repeat(36))).toBe(false);
    expect(frame).toContain('Add a new rule…');
    expect(frame).toContain('Enter add');
    expect(frame).toContain('Esc close');
  } finally {
    await view.unmount();
  }
});

test('generate_image permission request displays Generate image / Tạo ảnh title and question', async () => {
  const req: PermissionPromptRequest = {
    approvalId: 'appr-img',
    scopeHash: 'scope-img',
    capability: 'fs.write',
    action: 'Generate image and write file',
    target: 'public/hero.png',
    reason: 'Generate art-directed hero image',
    riskLevel: 'medium',
    decisions: ['once'],
    createdAt: '2026-12-16T00:00:00.000Z',
    expiresAt: '2026-12-16T00:05:00.000Z',
    status: 'pending',
  };

  const title = permissionTitle(req);
  expect(title).toBe('Generate image');
  expect(permissionQuestion(req, title)).toBe('Do you want to generate this image to public/hero.png?');
  expect(vietnamesePermissionTitle(title)).toBe('Tạo ảnh');
  expect(vietnamesePermissionQuestion(req, title)).toBe('Bạn có muốn tạo ảnh này vào public/hero.png không?');

  // Ensure standard Edit/Create file titles remain unchanged.
  expect(permissionTitle({...req, action: 'edit'})).toBe('Edit file');
  expect(permissionTitle({...req, action: 'write', diffPreview: '--- /dev/null\n+++ b/a.txt\n@@ -0,0 +1 @@\n+x'})).toBe(
    'Create file',
  );

  for (const [language, expectedTitle] of [
    ['en', 'Generate image'],
    ['vi', 'Tạo ảnh'],
  ] as const) {
    const fixture = dialogFixture();
    fixture.client.updateUserPreferences({uiLanguage: language});
    fixture.client.enqueuePermissionRequest({
      capability: 'fs.write',
      action: 'Generate image and write file',
      target: 'public/hero.png',
      reason: 'Generate art-directed hero image',
      decisions: ['once'],
    });
    const view = await renderSolid(() => <PermissionsDialog />, {client: fixture.client});
    try {
      const frame = view.frame();
      expect(frame).toContain(expectedTitle);
      expect(frame).toContain('public/hero.png');
    } finally {
      await view.unmount();
    }
  }
});
