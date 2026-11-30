import {expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {SessionGrants} from '@cosmew/security';
import {ToolDispatcher, type ToolDispatcherOptions} from '@cosmew/tools';
import {WorkspaceRoot} from '@cosmew/workspace';

test('settings inspection is audited and policy-scoped; the raw state stays inaccessible', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cosmew-settings-view-'));
  try {
    const workspace = join(root, 'project');
    const state = join(root, '.cosmew');
    mkdirSync(workspace);
    mkdirSync(state);
    const path = join(state, 'mcp.json');
    const raw = '{"credential":"private-fixture-value"}';
    writeFileSync(path, raw);
    const approvals: string[] = [];
    const audit: string[] = [];
    const views: string[] = [];
    let policy: 'ask' | 'deny' | undefined;
    const opts: ToolDispatcherOptions = {
      workspace: new WorkspaceRoot(workspace),
      stateDirectory: realpathSync.native(state),
      sandbox: () => ({
        enabled: false,
        autoAllowBash: false,
        excludedCommands: [],
        allowUnsandboxed: true,
        additionalDirectories: [],
        network: false,
        permissionMode: 'acceptEdits',
      }),
      grants: new SessionGrants(),
      readPolicy: () => 'allow',
      writePolicy: () => 'allow',
      toolPolicy: () => policy,
      approve: async request => {
        approvals.push(`${request.capability}:${request.target}`);
        if (request.target === 'permissions') policy = 'deny';
        return 'session';
      },
      redact: text => text,
      audit: record => audit.push(record.phase),
      settingsView: section => {
        views.push(section);
        return {section};
      },
    };
    const dispatcher = new ToolDispatcher(opts);
    const invoke = (name: string, input: unknown) => dispatcher.invoke({id: crypto.randomUUID(), name, input});
    const inspect = (section: string) => invoke('inspect_settings', {section});

    expect(await inspect('mcp')).toMatchObject({status: 'ok', content: '{"section":"mcp"}'});
    expect(audit).toEqual(['requested', 'decided', 'completed']);
    expect(approvals).toEqual([]);
    expect(await invoke('inspect_settings', {section: 'mcp', path})).toMatchObject({
      status: 'error',
      code: 'INVALID_INPUT',
    });
    expect(await inspect(path)).toMatchObject({status: 'error', code: 'INVALID_INPUT'});
    expect(await invoke('read', {path})).toMatchObject({
      status: 'denied',
      content: expect.stringContaining('inspect_settings'),
    });
    expect((await invoke('write', {path, content: 'changed'})).status).toBe('denied');
    expect(readFileSync(path, 'utf8')).toBe(raw);

    policy = 'ask';
    expect((await inspect('mcp')).status).toBe('ok');
    expect((await inspect('mcp')).status).toBe('ok');
    expect(approvals).toEqual(['settings.read:mcp']);
    expect((await inspect('permissions')).status).toBe('denied');
    expect(approvals).toEqual(['settings.read:mcp', 'settings.read:permissions']);
    expect((await inspect('mcp')).status).toBe('denied');
    expect(views).toEqual(['mcp', 'mcp', 'mcp']);

    const abort = new AbortController();
    abort.abort();
    policy = undefined;
    await expect(
      dispatcher.invoke({id: crypto.randomUUID(), name: 'inspect_settings', input: {section: 'model'}}, abort.signal),
    ).rejects.toMatchObject({name: 'AbortError'});
    expect(views).toEqual(['mcp', 'mcp', 'mcp']);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});
