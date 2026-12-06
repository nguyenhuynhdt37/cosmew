/** @jsxImportSource @opentui/solid */
import {expect, spyOn, test, jest} from 'bun:test';
import {createSignal} from 'solid-js';
import {Text, LiveDialog} from '../../ui';
import {renderSolid} from '../../testing/render-solid';
import {dialogFixture} from '../../../core/features/picker/test-fixture';
import {PermissionsDialog, PermissionRulesDialog, usePermissions} from '.';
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
  const {ThemeEngine} = await import('../../../theme/theme');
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
  const {selection} = await import('../../../core/features/picker/test-fixture');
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
  const {ThemeEngine} = await import('../../../theme/theme');
  const {PermissionRequestDialog} = await import('.');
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
  const {PermissionRequestDialog} = await import('.');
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
