import {afterEach, describe, expect, test} from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  FutrynError,
  HOOK_EVENTS,
  parseHookHandlerDefinition,
  type ConfiguredHook,
  type PermissionMode,
} from '@cosmew/contracts';
import {openPrivateDatabase, SqliteSettings} from '@cosmew/persistence';
import {
  CosmewIpcHost,
  RemoteCosmewClient,
  type FutrynClient,
  type RemoteBackendMessage,
  type RemoteClientMessage,
} from '@cosmew/sdk';
import {parseHooksSnippet, Redactor, settingsHash} from '@cosmew/security';
import {buildSampleHookInput, CURATED_HOOK_TEMPLATES, HookExecutor, searchHookTemplates} from '@cosmew/tools';
import {discoverHookImports} from '../../apps/cli/src/bootstrap/hooks-import';
import {HooksManager, type PluginHooksEntry} from '../../apps/cli/src/bootstrap/hooks-manager';
import {FilePermissionSettings} from '../../apps/cli/src/bootstrap/permission-settings';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {hooksCli} from '../../apps/cli/src/hooks-cli';
import {memoryVault} from '../fixtures';

// Hook commands run through cmd.exe on Windows and /bin/sh elsewhere (HookExecutor). Node escapes double quotes
// as \" for cmd.exe, so fixtures use unquoted temp paths (no spaces) instead of JSON.stringify.
const SHELL_SEP = process.platform === 'win32' ? ' & ' : '; ';
// The curated guard templates are POSIX-shell scripts (`command -v ... >/dev/null`), so their live runs are POSIX-only.
const POSIX_SHELL = process.platform !== 'win32';

const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    try {
      await fn();
    } catch {
      /* best-effort test cleanup */
    }
  }
});

function createTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  cleanups.push(() => rmSync(dir, {recursive: true, force: true}));
  return dir;
}

function patchEnv(key: string, value: string | undefined): void {
  const had = Object.prototype.hasOwnProperty.call(process.env, key);
  const previous = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
  cleanups.push(() => {
    if (had && previous !== undefined) process.env[key] = previous;
    else delete process.env[key];
  });
}

function forceNonTty(): void {
  const stdinDesc = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
  const stdoutDesc = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
  Object.defineProperty(process.stdin, 'isTTY', {value: false, configurable: true});
  Object.defineProperty(process.stdout, 'isTTY', {value: false, configurable: true});
  cleanups.push(() => {
    if (stdinDesc) Object.defineProperty(process.stdin, 'isTTY', stdinDesc);
    else delete (process.stdin as {isTTY?: boolean}).isTTY;
    if (stdoutDesc) Object.defineProperty(process.stdout, 'isTTY', stdoutDesc);
    else delete (process.stdout as {isTTY?: boolean}).isTTY;
  });
}

async function captureCli(run: () => Promise<void>): Promise<{stdout: string; exitCode: number | string | undefined}> {
  let stdout = '';
  const origWrite = process.stdout.write.bind(process.stdout);
  const prevExitCode = process.exitCode;
  process.exitCode = 0;
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    return true;
  }) as typeof process.stdout.write;
  try {
    await run();
    return {stdout, exitCode: process.exitCode};
  } finally {
    process.stdout.write = origWrite;
    process.exitCode = prevExitCode ?? 0;
  }
}

function createHooksHarness(options?: {
  initialMode?: PermissionMode;
  pluginHooks?: () => PluginHooksEntry[];
  resolveHost?: HookExecutor['options'] extends never
    ? never
    : (host: string) => Promise<Array<{address: string; family: 4 | 6}>>;
}) {
  const root = createTempDir('cosmew-hooks-harness-');
  const stateDirectory = join(root, 'state');
  const workspace = join(root, 'workspace');
  const home = join(root, 'home');
  mkdirSync(stateDirectory, {recursive: true, mode: 0o700});
  mkdirSync(workspace, {recursive: true});
  mkdirSync(home, {recursive: true});

  const db = openPrivateDatabase(stateDirectory);
  cleanups.push(() => db.close());

  const store = new SqliteSettings(db);
  const permissionSettings = new FilePermissionSettings({
    workspace,
    stateDirectory,
    store,
    home,
  });

  let permissionMode: PermissionMode = options?.initialMode ?? 'default';
  const redactor = new Redactor();
  const hookExecutor = new HookExecutor({
    workspace,
    stateDirectory,
    getSettings: () => permissionSettings.snapshot(),
    getPermissionMode: () => permissionMode,
    redact: text => redactor.text(text),
    resolveHost: options?.resolveHost,
  });
  cleanups.push(() => hookExecutor.shutdown());

  const manager = new HooksManager({
    permissionSettings,
    hookExecutor,
    workspace,
    getPermissionMode: () => permissionMode,
    pluginHooks: options?.pluginHooks,
    redact: text => redactor.text(text),
  });

  return {
    root,
    stateDirectory,
    workspace,
    home,
    permissionSettings,
    hookExecutor,
    manager,
    redactor,
    setMode(mode: PermissionMode) {
      permissionMode = mode;
    },
  };
}

const offlineFetch = (async () => {
  throw new Error('offline fixture fetch');
}) as unknown as typeof fetch;

async function connectRemoteClient(client: FutrynClient): Promise<RemoteCosmewClient> {
  const requests = new Set<(message: RemoteClientMessage) => void>();
  const replies = new Set<(message: RemoteBackendMessage) => void>();
  const roundTrip = <T>(message: T): T => JSON.parse(JSON.stringify(message));
  const host = new CosmewIpcHost(client, {
    send: message => replies.forEach(listener => listener(roundTrip(message))),
    onMessage(listener) {
      requests.add(listener);
      return () => requests.delete(listener);
    },
  });
  cleanups.push(() => host.dispose());
  const remote = await RemoteCosmewClient.connect({
    send: message => requests.forEach(listener => listener(roundTrip(message))),
    onMessage(listener) {
      replies.add(listener);
      return () => replies.delete(listener);
    },
    onExit: () => () => {},
    close: () => replies.clear(),
  });
  cleanups.push(() => remote.shutdown());
  return remote;
}

describe('ADR 0184 — Hooks Studio Parity: Templates, Sample Inputs & Snippet Parser', () => {
  test('all 14 CURATED_HOOK_TEMPLATES pass parseHookHandlerDefinition with 0 diagnostics, searchHookTemplates filters accurately, and buildSampleHookInput covers all 20 HOOK_EVENTS', () => {
    expect(CURATED_HOOK_TEMPLATES).toHaveLength(14);
    const ids = new Set<string>();
    for (const template of CURATED_HOOK_TEMPLATES) {
      expect(ids.has(template.id)).toBe(false);
      ids.add(template.id);

      const diagnostics: string[] = [];
      const parsed = parseHookHandlerDefinition(
        template.definition,
        {
          event: template.event,
          scope: 'user',
          matcher: template.matcher,
          maxCommandChars: 2000,
          timeoutMode: 'reject',
          labelPrefix: `template.${template.id}`,
        },
        diagnostics,
      );
      expect(parsed).toBeDefined();
      expect(diagnostics).toEqual([]);
    }

    // searchHookTemplates filters by query, category, and event.
    expect(searchHookTemplates()).toHaveLength(14);
    expect(searchHookTemplates({category: 'security'}).map(t => t.id)).toEqual([
      'dangerous-command-guard',
      'protect-sensitive-files',
    ]);
    const stopTemplates = searchHookTemplates({event: 'Stop'});
    expect(stopTemplates.length).toBeGreaterThanOrEqual(4);
    expect(stopTemplates.every(t => t.event === 'Stop')).toBe(true);
    expect(
      searchHookTemplates({query: 'prettier', category: 'formatting', event: 'PostToolUse'}).map(t => t.id),
    ).toEqual(['prettier-format']);
    expect(searchHookTemplates({query: 'definitely-no-template-matches-this'})).toEqual([]);

    // buildSampleHookInput covers all 20 HOOK_EVENTS.
    expect(HOOK_EVENTS).toHaveLength(20);
    for (const event of HOOK_EVENTS) {
      const sample = buildSampleHookInput(event);
      expect(sample.event).toBe(event);
      expect(sample.sessionId).toBeTruthy();
      expect(sample.cwd).toBeTruthy();
      expect(sample.permissionMode).toBe('default');

      const overridden = buildSampleHookInput(event, {cwd: '/custom/ws', permissionMode: 'acceptEdits'});
      expect(overridden.event).toBe(event);
      expect(overridden.cwd).toBe('/custom/ws');
      expect(overridden.permissionMode).toBe('acceptEdits');
    }
  });

  test('parseHooksSnippet parses all 3 JSON shapes + code fence and blocks payloads exceeding 256 KiB', () => {
    // 1. Wrapped {"hooks": {...}}
    const wrapped = parseHooksSnippet(
      JSON.stringify({
        hooks: {
          PreToolUse: [
            {
              matcher: 'Bash',
              hooks: [{type: 'command', command: 'echo wrapped-check', timeout: 10}],
            },
          ],
        },
      }),
    );
    expect(wrapped.problems).toEqual([]);
    expect(wrapped.entries).toHaveLength(1);
    expect(wrapped.entries[0]).toMatchObject({
      event: 'PreToolUse',
      matcher: 'Bash',
      definition: {type: 'command', command: 'echo wrapped-check', timeout: 10},
    });

    // 2. Direct event-keyed {"PreToolUse": [...]}
    const directEventMap = parseHooksSnippet(
      JSON.stringify({
        PreToolUse: [
          {
            matcher: 'Edit|Write',
            hooks: [{type: 'command', command: 'echo direct-map'}],
          },
        ],
      }),
    );
    expect(directEventMap.problems).toEqual([]);
    expect(directEventMap.entries).toHaveLength(1);
    expect(directEventMap.entries[0]).toMatchObject({
      event: 'PreToolUse',
      matcher: 'Edit|Write',
      definition: {type: 'command', command: 'echo direct-map'},
    });

    // 3. Single hook object with `event` field (and Markdown code fence)
    const singleFenced = parseHooksSnippet(
      [
        '```json',
        JSON.stringify({
          event: 'Stop',
          type: 'command',
          command: 'echo finished-turn',
          async: true,
        }),
        '```',
      ].join('\n'),
    );
    expect(singleFenced.problems).toEqual([]);
    expect(singleFenced.entries).toHaveLength(1);
    expect(singleFenced.entries[0]).toMatchObject({
      event: 'Stop',
      definition: {type: 'command', command: 'echo finished-turn', async: true},
    });

    // 4. Rejects snippet larger than 256 KiB.
    const oversized = `{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"${'x'.repeat(260 * 1024)}"}]}]}}`;
    const tooBig = parseHooksSnippet(oversized);
    expect(tooBig.entries).toEqual([]);
    expect(tooBig.problems.some(p => /256 KiB/i.test(p))).toBe(true);
  });
});

describe('ADR 0184 — FilePermissionSettings Hook CRUD & Zero Auto-Trust', () => {
  test('user addHook activates immediately & preserves unrelated settings; project/local addHook NEVER auto-trusts', () => {
    const h = createHooksHarness();
    const userSettingsPath = h.permissionSettings.pathOf('user');
    mkdirSync(join(userSettingsPath, '..'), {recursive: true});
    writeFileSync(
      userSettingsPath,
      JSON.stringify(
        {
          customUnrelatedFlag: 'keep-me',
          permissions: {deny: ['Bash(sudo:*)']},
        },
        null,
        2,
      ),
    );

    // 1. Add user hook -> active immediately and preserves unrelated keys.
    const userEntry = h.permissionSettings.addHook(
      'user',
      'PreToolUse',
      {type: 'command', command: 'echo user-hook'},
      'Bash',
    );
    expect(userEntry.trusted).toBe(true);
    expect(userEntry.scope).toBe('user');
    const rawUserAfter = JSON.parse(readFileSync(userSettingsPath, 'utf8')) as Record<string, unknown>;
    expect(rawUserAfter.customUnrelatedFlag).toBe('keep-me');
    expect((rawUserAfter.permissions as {deny: string[]}).deny).toEqual(['Bash(sudo:*)']);

    const snapAfterUser = h.permissionSettings.snapshot();
    expect(snapAfterUser.hooks).toHaveLength(1);
    expect(snapAfterUser.pendingTrust).toEqual([]);

    // 2. Add project hook -> NEVER auto-trusts (trusted === false, pendingTrust.length > 0).
    const projectEntry = h.permissionSettings.addHook(
      'project',
      'PreToolUse',
      {type: 'command', command: 'echo project-hook'},
      'Bash',
    );
    expect(projectEntry.trusted).toBe(false);
    const snapAfterProject = h.permissionSettings.snapshot();
    expect(snapAfterProject.pendingTrust.length).toBeGreaterThan(0);
    expect(snapAfterProject.pendingTrust.some(p => p.path === h.permissionSettings.pathOf('project'))).toBe(true);
    expect((snapAfterProject.hooks ?? []).some(hook => hook.command === 'echo project-hook')).toBe(false);

    // 3. Even if local settings file was previously trusted, adding a local hook MUST NOT auto-trust the new hash.
    h.permissionSettings.addRule('local', 'allow', 'Bash(git status)');
    const localPath = h.permissionSettings.pathOf('local');
    const preLocalText = readFileSync(localPath, 'utf8');
    h.permissionSettings.trust(localPath, settingsHash(preLocalText), true);
    expect(h.permissionSettings.snapshot().pendingTrust.some(p => p.path === localPath)).toBe(false);

    const localEntry = h.permissionSettings.addHook('local', 'Stop', {type: 'command', command: 'echo local-hook'});
    expect(localEntry.trusted).toBe(false);
    const snapAfterLocal = h.permissionSettings.snapshot();
    expect(snapAfterLocal.pendingTrust.some(p => p.path === localPath)).toBe(true);
    expect(snapAfterLocal.pendingTrust).toHaveLength(2);
    expect((snapAfterLocal.hooks ?? []).some(hook => hook.command === 'echo local-hook')).toBe(false);
  });

  test('setHookEnabled disables execution in HookExecutor.run and re-enabling a repo hook never auto-trusts', async () => {
    const h = createHooksHarness();
    const markerFile = join(h.root, 'hook-ran-marker.txt');

    const userHook = h.permissionSettings.addHook(
      'user',
      'PreToolUse',
      {type: 'command', command: `echo ran >> ${markerFile}`},
      'Bash',
    );

    // Active hook executes during HookExecutor.run()
    await h.hookExecutor.run({
      event: 'PreToolUse',
      toolName: 'Bash',
      toolInput: {command: 'echo hello'},
    });
    expect(existsSync(markerFile)).toBe(true);
    unlinkSync(markerFile);

    // Disable hook -> HookExecutor.run() skips it completely
    const disabled = h.permissionSettings.setHookEnabled(userHook.id, false);
    expect(disabled.configured.enabled).toBe(false);
    const outcomeWhileDisabled = await h.hookExecutor.run({
      event: 'PreToolUse',
      toolName: 'Bash',
      toolInput: {command: 'echo hello'},
    });
    expect(outcomeWhileDisabled.events).toEqual([]);
    expect(existsSync(markerFile)).toBe(false);

    // Re-enabling a previously trusted repo hook MUST NOT auto-trust.
    const repoHook = h.permissionSettings.addHook('project', 'Stop', {
      type: 'command',
      command: 'echo repo-hook',
      enabled: false,
    });
    const projPath = h.permissionSettings.pathOf('project');
    h.permissionSettings.trust(projPath, settingsHash(readFileSync(projPath, 'utf8')), true);
    expect(h.permissionSettings.listHooks().find(e => e.id === repoHook.id)?.trusted).toBe(true);

    const reenabledRepo = h.permissionSettings.setHookEnabled(repoHook.id, true);
    expect(reenabledRepo.configured.enabled).not.toBe(false);
    expect(reenabledRepo.trusted).toBe(false);
    expect(h.permissionSettings.snapshot().pendingTrust.some(p => p.path === projPath)).toBe(true);
  });

  test('updateHook edits command, event, and scope cleanly; removeHook deletes from both settings.json and standalone hooks.json', () => {
    const h = createHooksHarness();

    // 1. In-place command update
    const created = h.permissionSettings.addHook('user', 'PreToolUse', {type: 'command', command: 'echo v1'}, 'Bash');
    const editedCmd = h.permissionSettings.updateHook(
      created.id,
      'PreToolUse',
      {type: 'command', command: 'echo v2'},
      'Bash',
    );
    expect(editedCmd.id).toBe(created.id);
    expect(editedCmd.configured.command).toBe('echo v2');

    // 2. Event change within same file
    const movedEvent = h.permissionSettings.updateHook(
      editedCmd.id,
      'PostToolUse',
      {type: 'command', command: 'echo post-v2'},
      'Edit',
    );
    expect(movedEvent.event).toBe('PostToolUse');
    expect(movedEvent.matcher).toBe('Edit');
    expect(h.permissionSettings.listHooks().map(e => e.id)).toEqual([movedEvent.id]);

    // 3. Scope move user -> local (must become untrusted in local!)
    const movedScope = h.permissionSettings.updateHook(
      movedEvent.id,
      'PostToolUse',
      {type: 'command', command: 'echo moved-local'},
      'Edit',
      'local',
    );
    expect(movedScope.scope).toBe('local');
    expect(movedScope.trusted).toBe(false);
    expect(h.permissionSettings.listHooks().filter(e => e.scope === 'user')).toEqual([]);
    expect(h.permissionSettings.listHooks().filter(e => e.scope === 'local')).toHaveLength(1);

    // 4. Remove from settings.local.json
    expect(h.permissionSettings.removeHook(movedScope.id)).toBe(true);
    expect(h.permissionSettings.listHooks()).toEqual([]);

    // 5. Remove from standalone user hooks.json
    const standalonePath = join(h.stateDirectory, 'hooks.json');
    writeFileSync(
      standalonePath,
      JSON.stringify(
        {
          Stop: [{hooks: [{type: 'command', command: 'echo standalone-stop'}]}],
        },
        null,
        2,
      ),
    );
    const listedStandalone = h.permissionSettings.listHooks();
    expect(listedStandalone).toHaveLength(1);
    expect(listedStandalone[0]!.id).toContain(':hooks:Stop:');
    expect(h.permissionSettings.removeHook(listedStandalone[0]!.id)).toBe(true);
    expect(h.permissionSettings.listHooks()).toEqual([]);
    expect(JSON.parse(readFileSync(standalonePath, 'utf8'))).toEqual({});
  });
});

describe('ADR 0184 — HooksManager Actions, Plugin Ownership Guard & HookExecutor.testHook Security', () => {
  test('exercises all HooksManager actions and blocks edit/remove/disable/enable on plugin: hooks with FutrynError(POLICY)', async () => {
    const pluginHook: ConfiguredHook = {
      event: 'PreToolUse',
      matcher: 'Bash',
      command: 'echo from-plugin',
      timeoutMs: 5000,
      scope: 'plugin',
      pluginId: 'acme-plug',
    };
    const h = createHooksHarness({
      pluginHooks: () => [
        {
          pluginId: 'acme-plug',
          enabled: true,
          trustState: 'untrusted',
          hooks: [pluginHook],
        },
      ],
    });

    // snapshot
    const snapRes = await h.manager.manage({type: 'snapshot'});
    expect(snapRes.ok).toBe(true);
    expect(snapRes.snapshot.untrustedPluginCount).toBe(1);
    const pluginView = snapRes.snapshot.hooks.find(item => item.id === 'plugin:acme-plug:PreToolUse:0');
    expect(pluginView).toMatchObject({scope: 'plugin', editable: false, status: 'plugin-untrusted'});

    // Policy guard: edit / remove / disable / enable on plugin: hooks must reject with FutrynError('POLICY').
    const policyActions = [
      {
        type: 'edit' as const,
        id: 'plugin:acme-plug:PreToolUse:0',
        event: 'PreToolUse' as const,
        definition: {type: 'command' as const, command: 'echo hijack'},
      },
      {type: 'remove' as const, id: 'plugin:acme-plug:PreToolUse:0'},
      {type: 'disable' as const, id: 'plugin:acme-plug:PreToolUse:0'},
      {type: 'enable' as const, id: 'plugin:acme-plug:PreToolUse:0'},
    ];
    for (const action of policyActions) {
      let caught: unknown;
      try {
        await h.manager.manage(action);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(FutrynError);
      expect((caught as FutrynError).code).toBe('POLICY');
    }

    // templates
    const tplRes = await h.manager.manage({type: 'templates', category: 'security'});
    expect(tplRes.ok).toBe(true);
    expect(tplRes.templates?.map(t => t.id)).toEqual(['dangerous-command-guard', 'protect-sensitive-files']);
    expect(tplRes.templates!.every(t => t.installed === false)).toBe(true);

    // add (user)
    const guardTpl = tplRes.templates!.find(t => t.id === 'dangerous-command-guard')!;
    const addRes = await h.manager.manage({
      type: 'add',
      scope: 'user',
      event: guardTpl.event,
      matcher: guardTpl.matcher,
      definition: guardTpl.definition,
    });
    expect(addRes.ok).toBe(true);
    expect(addRes.hook?.status).toBe('active');
    const guardId = addRes.hook!.id;

    // templates now flags dangerous-command-guard as installed: true
    const tplAfterAdd = await h.manager.manage({type: 'templates', query: 'dangerous-command-guard'});
    expect(tplAfterAdd.templates?.[0]?.installed).toBe(true);

    // parse-snippet marks already configured hook and discovers new one
    const snippetRes = await h.manager.manage({
      type: 'parse-snippet',
      text: JSON.stringify([
        {event: guardTpl.event, matcher: guardTpl.matcher, definition: guardTpl.definition},
        {event: 'Stop', type: 'command', command: 'echo snippet-new'},
      ]),
    });
    expect(snippetRes.ok).toBe(true);
    expect(snippetRes.candidates).toHaveLength(2);
    expect(snippetRes.candidates![0]!.alreadyConfigured).toBe(true);
    expect(snippetRes.candidates![1]!.alreadyConfigured).toBe(false);

    // test dry-run & live
    const dryRes = await h.manager.manage({
      type: 'test',
      id: guardId,
      live: false,
      sampleInput: {toolName: 'Bash', toolInput: {command: 'rm -rf /'}},
    });
    expect(dryRes.ok).toBe(true);
    expect(dryRes.testResult).toMatchObject({mode: 'dry-run', matched: true, executed: false, valid: true});

    if (POSIX_SHELL) {
      const liveBlockRes = await h.manager.manage({
        type: 'test',
        id: guardId,
        live: true,
        sampleInput: {toolName: 'Bash', toolInput: {command: 'rm -rf /'}},
      });
      expect(liveBlockRes.ok).toBe(false);
      expect(liveBlockRes.testResult).toMatchObject({
        mode: 'live',
        matched: true,
        executed: true,
        exitCode: 2,
        blocked: true,
      });
      expect(liveBlockRes.testResult?.reason).toMatch(/rm -rf/i);

      const liveSafeRes = await h.manager.manage({
        type: 'test',
        id: guardId,
        live: true,
        sampleInput: {toolName: 'Bash', toolInput: {command: 'git status --short'}},
      });
      expect(liveSafeRes.ok).toBe(true);
      expect(liveSafeRes.testResult).toMatchObject({
        mode: 'live',
        matched: true,
        executed: true,
        exitCode: 0,
        blocked: false,
      });
    }

    // disable -> enable -> edit -> validate -> import-scan -> import -> remove
    const disRes = await h.manager.manage({type: 'disable', id: guardId});
    expect(disRes.hook?.status).toBe('disabled');

    const enRes = await h.manager.manage({type: 'enable', id: guardId});
    expect(enRes.hook?.status).toBe('active');

    const editRes = await h.manager.manage({
      type: 'edit',
      id: guardId,
      event: 'PreToolUse',
      matcher: 'Bash',
      definition: {type: 'command', command: 'cosmew-missing-bin-xyz --flag'},
    });
    expect(editRes.ok).toBe(true);

    const valRes = await h.manager.manage({type: 'validate', id: editRes.hook!.id});
    expect(valRes.issues?.some(i => i.severity === 'warning' && /not found in PATH/i.test(i.message))).toBe(true);

    // import-scan & import (with deduplication + zero auto-trust on local scope)
    const fakeHome = join(h.root, 'home');
    mkdirSync(join(fakeHome, '.claude'), {recursive: true});
    writeFileSync(
      join(fakeHome, '.claude', 'settings.json'),
      JSON.stringify({
        hooks: {
          Stop: [{hooks: [{type: 'command', command: 'echo imported-stop'}]}],
        },
      }),
    );
    patchEnv('HOME', fakeHome);
    patchEnv('USERPROFILE', fakeHome);
    patchEnv('CODEX_HOME', join(fakeHome, '.codex'));

    const scanRes = await h.manager.manage({type: 'import-scan'});
    expect(scanRes.ok).toBe(true);
    const claudeCand = scanRes.importSources?.find(s => s.id === 'claude-code')?.candidates[0];
    expect(claudeCand).toBeDefined();

    const imp1 = await h.manager.manage({
      type: 'import',
      scope: 'local',
      items: [{event: claudeCand!.event, definition: claudeCand!.definition}],
    });
    expect(imp1.ok).toBe(true);
    expect(imp1.snapshot.untrustedRepoCount).toBe(1);

    // Re-importing the exact same item deduplicates cleanly.
    const imp2 = await h.manager.manage({
      type: 'import',
      scope: 'local',
      items: [{event: claudeCand!.event, definition: claudeCand!.definition}],
    });
    expect(imp2.message).toContain('duplicate');
    expect(imp2.snapshot.untrustedRepoCount).toBe(1);

    const remRes = await h.manager.manage({type: 'remove', id: editRes.hook!.id});
    expect(remRes.ok).toBe(true);
    expect(remRes.snapshot.hooks.some(item => item.id === editRes.hook!.id)).toBe(false);
  });

  test('HookExecutor.testHook blocks live execution in plan mode, redacts registered secrets in stdout/stderr, and blocks SSRF HTTP URLs', async () => {
    const h = createHooksHarness({
      resolveHost: async host => {
        if (host === 'rebind.example') return [{address: '169.254.169.254', family: 4}];
        return [{address: '10.0.0.5', family: 4}];
      },
    });

    // 1. Live test MUST be refused in plan mode (side-effect marker file must NOT be created).
    const planMarker = join(h.root, 'plan-mode-must-not-run.txt');
    h.setMode('plan');
    const planResult = await h.hookExecutor.testHook(
      {
        event: 'PreToolUse',
        matcher: 'Bash',
        command: `echo leaked > ${planMarker}`,
        timeoutMs: 5000,
        scope: 'user',
      },
      buildSampleHookInput('PreToolUse', {toolName: 'Bash', cwd: h.workspace}),
      {live: true},
    );
    expect(planResult.mode).toBe('live');
    expect(planResult.executed).toBe(false);
    expect(planResult.valid).toBe(false);
    expect(planResult.issues.some(i => i.severity === 'error' && /plan mode/i.test(i.message))).toBe(true);
    expect(existsSync(planMarker)).toBe(false);

    // 2. Live test redacts 100% of registered secrets in stdout, stderr, and block reason.
    h.setMode('default');
    const secret = 'sk-cosmew-top-secret-fixture-value-424242';
    h.redactor.register(secret);
    const redactResult = await h.hookExecutor.testHook(
      {
        event: 'PreToolUse',
        matcher: 'Bash',
        command: `echo stdout=${secret}${SHELL_SEP}echo stderr=${secret} 1>&2${SHELL_SEP}exit 2`,
        timeoutMs: 5000,
        scope: 'user',
      },
      buildSampleHookInput('PreToolUse', {toolName: 'Bash', cwd: h.workspace}),
      {live: true},
    );
    expect(redactResult.executed).toBe(true);
    expect(redactResult.exitCode).toBe(2);
    expect(redactResult.blocked).toBe(true);
    expect(redactResult.stdout).not.toContain(secret);
    expect(redactResult.stderr).not.toContain(secret);
    expect(redactResult.reason ?? '').not.toContain(secret);
    expect(JSON.stringify(redactResult)).not.toContain(secret);

    // 3. SSRF blocking for HTTP hooks (metadata IP, private IP, plain http non-loopback, .internal, DNS rebind).
    const ssrfUrls = [
      'https://169.254.169.254/latest/meta-data/',
      'https://10.0.0.1/internal-webhook',
      'http://example.com/insecure-webhook',
      'https://metadata.google.internal/computeMetadata/v1/',
      'https://rebind.example/hook',
    ];
    for (const url of ssrfUrls) {
      const httpHook: ConfiguredHook = {
        event: 'Stop',
        handlerType: 'http',
        command: url,
        httpUrl: url,
        timeoutMs: 5000,
        scope: 'user',
      };
      const ssrfRes = await h.hookExecutor.testHook(httpHook, buildSampleHookInput('Stop', {cwd: h.workspace}), {
        live: true,
      });
      expect(ssrfRes.executed).toBe(false);
      expect(ssrfRes.valid).toBe(false);
      expect(ssrfRes.issues.some(i => i.severity === 'error')).toBe(true);
    }
  });
});

describe('ADR 0184 — discoverHookImports Security & Workspace Scoping', () => {
  test('scans user ~/.claude/settings.json & ~/.codex/hooks.json, blocks symlinks & workspace paths by default, and flags untrustedWorkspace when includeWorkspace is true', () => {
    const root = createTempDir('cosmew-hooks-import-');
    const fakeHome = join(root, 'home');
    const workspace = join(root, 'workspace');
    mkdirSync(join(fakeHome, '.claude'), {recursive: true});
    mkdirSync(join(fakeHome, '.codex'), {recursive: true});
    mkdirSync(join(workspace, '.claude'), {recursive: true});

    writeFileSync(
      join(fakeHome, '.claude', 'settings.json'),
      JSON.stringify({
        hooks: {
          PreToolUse: [{matcher: 'Bash', hooks: [{type: 'command', command: 'echo claude-home-hook'}]}],
        },
      }),
    );
    writeFileSync(
      join(fakeHome, '.codex', 'hooks.json'),
      JSON.stringify({
        Stop: [{hooks: [{type: 'command', command: 'echo codex-home-hook'}]}],
      }),
    );
    writeFileSync(
      join(workspace, '.claude', 'settings.json'),
      JSON.stringify({
        hooks: {
          PostToolUse: [{matcher: 'Edit', hooks: [{type: 'command', command: 'echo workspace-repo-hook'}]}],
        },
      }),
    );

    // 1. Default scan: includes claude-code & codex, excludes workspace .claude/settings.json.
    const defaultSources = discoverHookImports(new Set(), workspace, {
      home: fakeHome,
      environment: {HOME: fakeHome, CODEX_HOME: join(fakeHome, '.codex')},
    });
    expect(defaultSources.map(s => s.id).sort()).toEqual(['claude-code', 'codex']);
    expect(defaultSources.find(s => s.id === 'claude-code')!.candidates[0]!.summary).toBe('echo claude-home-hook');
    expect(defaultSources.find(s => s.id === 'codex')!.candidates[0]!.summary).toBe('echo codex-home-hook');
    expect(defaultSources.every(s => !s.untrustedWorkspace)).toBe(true);

    // 2. Explicit includeWorkspace: true includes claude-project flagged with untrustedWorkspace: true.
    const withWsSources = discoverHookImports(new Set(), workspace, {
      includeWorkspace: true,
      home: fakeHome,
      environment: {HOME: fakeHome, CODEX_HOME: join(fakeHome, '.codex')},
    });
    const projectSrc = withWsSources.find(s => s.id === 'claude-project');
    expect(projectSrc).toBeDefined();
    expect(projectSrc!.untrustedWorkspace).toBe(true);
    expect(projectSrc!.candidates).toHaveLength(1);
    expect(projectSrc!.candidates[0]!.untrustedWorkspace).toBe(true);
    expect(projectSrc!.candidates[0]!.summary).toBe('echo workspace-repo-hook');

    // 3. Rejects CODEX_HOME pointing inside the workspace.
    const wsCodexTrap = join(workspace, '.codex-trap');
    mkdirSync(wsCodexTrap, {recursive: true});
    writeFileSync(
      join(wsCodexTrap, 'hooks.json'),
      JSON.stringify({Stop: [{hooks: [{type: 'command', command: 'echo trap'}]}]}),
    );
    const trapSources = discoverHookImports(new Set(), workspace, {
      home: fakeHome,
      environment: {HOME: fakeHome, CODEX_HOME: wsCodexTrap},
    });
    const trapCodex = trapSources.find(s => s.id === 'codex');
    expect(trapCodex?.candidates).toEqual([]);
    expect(trapCodex?.problems.some(p => /inside the workspace/i.test(p))).toBe(true);

    // 4. Rejects symlinked config file.
    const outsideTarget = join(root, 'target-settings.json');
    writeFileSync(
      outsideTarget,
      JSON.stringify({hooks: {Stop: [{hooks: [{type: 'command', command: 'echo symlinked'}]}]}}),
    );
    unlinkSync(join(fakeHome, '.claude', 'settings.json'));
    symlinkSync(outsideTarget, join(fakeHome, '.claude', 'settings.json'));

    const symlinkSources = discoverHookImports(new Set(), workspace, {
      home: fakeHome,
      environment: {HOME: fakeHome, CODEX_HOME: join(fakeHome, '.codex')},
    });
    const claudeSymlink = symlinkSources.find(s => s.id === 'claude-code');
    expect(claudeSymlink?.candidates).toEqual([]);
    expect(claudeSymlink?.problems.some(p => /symbolic link|regular file/i.test(p))).toBe(true);
  });
});

describe('ADR 0184 — Hooks CLI Full Lifecycle & Remote IPC Integration', () => {
  test('hooksCli runs full lifecycle templates -> install -> list -> disable -> enable -> test (dry & live) -> validate -> remove, and rejects non-TTY import without --yes', async () => {
    const root = createTempDir('cosmew-hooks-cli-');
    const stateDirectory = join(root, 'state');
    const workspace = join(root, 'workspace');
    const fakeHome = join(root, 'home');
    mkdirSync(stateDirectory, {recursive: true, mode: 0o700});
    mkdirSync(workspace, {recursive: true});
    mkdirSync(fakeHome, {recursive: true});

    const cliOpts = {stateDirectory, workspace, pluginHooks: () => []};

    // 1. templates --json
    const tplOut = await captureCli(() => hooksCli(['templates', '--json'], cliOpts));
    const templates = JSON.parse(tplOut.stdout) as Array<{id: string}>;
    expect(templates).toHaveLength(14);
    expect(templates.some(t => t.id === 'dangerous-command-guard')).toBe(true);

    // 2. install dangerous-command-guard
    const instOut = await captureCli(() => hooksCli(['install', 'dangerous-command-guard', '--json'], cliOpts));
    const instJson = JSON.parse(instOut.stdout) as {ok: boolean; hook: {id: string; status: string}};
    expect(instJson.ok).toBe(true);
    expect(instJson.hook.status).toBe('active');
    const hookId = instJson.hook.id;

    // 3. list --all --json
    const listOut = await captureCli(() => hooksCli(['list', '--all', '--json'], cliOpts));
    const listJson = JSON.parse(listOut.stdout) as {activeCount: number; hooks: Array<{id: string; status: string}>};
    expect(listJson.activeCount).toBe(1);
    expect(listJson.hooks.map(h => h.id)).toEqual([hookId]);

    // 4. disable -> enable
    const disOut = await captureCli(() => hooksCli(['disable', hookId, '--json'], cliOpts));
    expect((JSON.parse(disOut.stdout) as {hook: {status: string}}).hook.status).toBe('disabled');

    const enOut = await captureCli(() => hooksCli(['enable', hookId, '--json'], cliOpts));
    expect((JSON.parse(enOut.stdout) as {hook: {status: string}}).hook.status).toBe('active');

    // 5. test dry-run
    const dryOut = await captureCli(() =>
      hooksCli(
        [
          'test',
          hookId,
          '--tool',
          'Bash',
          '--input-json',
          JSON.stringify({toolInput: {command: 'rm -rf /'}}),
          '--json',
        ],
        cliOpts,
      ),
    );
    const dryJson = JSON.parse(dryOut.stdout) as {mode: string; matched: boolean; executed: boolean; valid: boolean};
    expect(dryJson).toMatchObject({mode: 'dry-run', matched: true, executed: false, valid: true});

    if (POSIX_SHELL) {
      // 6. test live (blocking destructive command -> exit=2, blocked=true, CLI exitCode=1)
      const liveBlockOut = await captureCli(() =>
        hooksCli(
          [
            'test',
            hookId,
            '--live',
            '--tool',
            'Bash',
            '--input-json',
            JSON.stringify({toolInput: {command: 'rm -rf /'}}),
            '--json',
          ],
          cliOpts,
        ),
      );
      const liveBlockJson = JSON.parse(liveBlockOut.stdout) as {
        mode: string;
        executed: boolean;
        blocked: boolean;
        exitCode: number;
      };
      expect(liveBlockJson).toMatchObject({mode: 'live', executed: true, blocked: true, exitCode: 2});
      expect(liveBlockOut.exitCode).toBe(1);

      // 7. test live (safe command -> exit=0, blocked=false)
      const liveOkOut = await captureCli(() =>
        hooksCli(
          [
            'test',
            hookId,
            '--live',
            '--tool',
            'Bash',
            '--input-json',
            JSON.stringify({toolInput: {command: 'git status'}}),
            '--json',
          ],
          cliOpts,
        ),
      );
      const liveOkJson = JSON.parse(liveOkOut.stdout) as {executed: boolean; blocked: boolean; exitCode: number};
      expect(liveOkJson).toMatchObject({executed: true, blocked: false, exitCode: 0});
    }

    // 8. validate
    const valOut = await captureCli(() => hooksCli(['validate', '--json'], cliOpts));
    expect((JSON.parse(valOut.stdout) as {ok: boolean}).ok).toBe(true);

    // 9. remove
    const remOut = await captureCli(() => hooksCli(['remove', hookId, '--json'], cliOpts));
    expect((JSON.parse(remOut.stdout) as {ok: boolean}).ok).toBe(true);
    const listAfterRem = await captureCli(() => hooksCli(['list', '--all', '--json'], cliOpts));
    expect((JSON.parse(listAfterRem.stdout) as {hooks: unknown[]}).hooks).toEqual([]);

    // 10. import without --yes in non-TTY MUST be rejected with INVALID_INPUT.
    mkdirSync(join(fakeHome, '.claude'), {recursive: true});
    writeFileSync(
      join(fakeHome, '.claude', 'settings.json'),
      JSON.stringify({
        hooks: {Stop: [{hooks: [{type: 'command', command: 'echo cli-imported'}]}]},
      }),
    );
    patchEnv('HOME', fakeHome);
    patchEnv('USERPROFILE', fakeHome);
    patchEnv('CODEX_HOME', join(fakeHome, '.codex'));
    forceNonTty();

    let importErr: unknown;
    try {
      await captureCli(() => hooksCli(['import'], cliOpts));
    } catch (error) {
      importErr = error;
    }
    expect(importErr).toBeInstanceOf(FutrynError);
    expect((importErr as FutrynError).code).toBe('INVALID_INPUT');
    expect((importErr as FutrynError).message).toContain('--yes');

    // With --yes --json it succeeds cleanly.
    const impYesOut = await captureCli(() => hooksCli(['import', '--yes', '--json'], cliOpts));
    const impYesJson = JSON.parse(impYesOut.stdout) as {ok: boolean; snapshot: {activeCount: number}};
    expect(impYesJson.ok).toBe(true);
    expect(impYesJson.snapshot.activeCount).toBe(1);
  });

  test('RemoteCosmewClient round-trips hooksManager and manageHooks (templates, add, test live, local zero-auto-trust, remove) over IPC', async () => {
    const root = createTempDir('cosmew-hooks-ipc-');
    const stateDir = join(root, 'state');
    const workspace = join(root, 'workspace');
    mkdirSync(workspace, {recursive: true});

    const app = startup(stateDir, {
      vault: memoryVault(),
      offline: true,
      fetch: offlineFetch,
      skillsHome: stateDir,
      memoriesHome: stateDir,
    });
    cleanups.push(async () => {
      await app.shutdownCommands();
      app.db.close();
    });

    const client = app.createFutrynClient(workspace);
    const remote = await connectRemoteClient(client);

    const initialSnap = await remote.hooksManager();
    expect(initialSnap.supported).toBe(true);
    expect(initialSnap.hooks).toEqual([]);

    const tplRes = await remote.manageHooks({type: 'templates'});
    expect(tplRes.ok).toBe(true);
    expect(tplRes.templates).toHaveLength(14);
    const guard = tplRes.templates!.find(t => t.id === 'dangerous-command-guard')!;

    // Add user hook & live-test over IPC
    const addedUser = await remote.manageHooks({
      type: 'add',
      scope: 'user',
      event: guard.event,
      matcher: guard.matcher,
      definition: guard.definition,
    });
    expect(addedUser.ok).toBe(true);
    expect(addedUser.hook?.status).toBe('active');

    if (POSIX_SHELL) {
      const tested = await remote.manageHooks({
        type: 'test',
        id: addedUser.hook!.id,
        live: true,
        sampleInput: {toolName: 'Bash', toolInput: {command: 'rm -rf /'}},
      });
      expect(tested.ok).toBe(false);
      expect(tested.testResult).toMatchObject({mode: 'live', executed: true, exitCode: 2, blocked: true});
    }

    // Add local hook over IPC -> zero auto-trust preserved
    const addedLocal = await remote.manageHooks({
      type: 'add',
      scope: 'local',
      event: 'Stop',
      definition: {type: 'command', command: 'echo local-ipc-hook'},
    });
    expect(addedLocal.ok).toBe(true);
    expect(addedLocal.hook?.status).toBe('untrusted');
    expect(addedLocal.snapshot.untrustedRepoCount).toBe(1);

    const removed = await remote.manageHooks({type: 'remove', id: addedUser.hook!.id});
    expect(removed.ok).toBe(true);
    expect(removed.snapshot.activeCount).toBe(0);
  });
});
