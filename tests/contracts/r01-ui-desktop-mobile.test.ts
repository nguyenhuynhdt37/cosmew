import {afterEach, expect, test} from 'bun:test';
import {mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import * as contracts from '@cosmew/contracts';
import type {Attachment, RuntimeCriterion} from '@cosmew/contracts';
import {SessionGrants} from '@cosmew/security';
import {ToolDispatcher, type ToolDispatcherOptions} from '@cosmew/tools';
import {WorkspaceRoot} from '@cosmew/workspace';
import {
  runtimeCriterion,
  runtimeObservations,
  runtimeVerdict,
} from '../../packages/core/src/agent/runtime-verification';
import {deriveContinuationLedger} from '../../packages/core/src/context/continuation-ledger';
import {makeHarness} from '../fixtures/context-integrity';
import {sandboxConfig} from '../sandbox-config';

const redact = (text: string) => text.replaceAll('fixture-secret', '[REDACTED]');
const desktop = {app: 'Notes', bundleId: 'com.apple.Notes', window: 'Settings'};
const mobile = {app: 'com.example.shop', deviceId: 'emulator-5554', os: 'Android'};
const desktopCriterion = 'Desktop window `Settings` shows `Dark mode`.';
const mobileCriterion = 'Mobile app `com.example.shop` on `emulator-5554` shows `Checkout`.';
const desktopHeader = 'App: Notes\nBundle ID: com.apple.Notes\nWindow: Settings';
const mobileHeader = 'App: com.example.shop\nDevice ID: emulator-5554\nOS: Android';
const desktopNames = [
  'desktop_focus_window',
  'desktop_accessibility_tree',
  'desktop_click',
  'desktop_screenshot',
  'desktop_crash_logs',
];
const mobileNames = [
  'mobile_launch_app',
  'mobile_ui_hierarchy',
  'mobile_rotate',
  'mobile_swipe',
  'mobile_screenshot',
  'mobile_logcat',
];
const cleanup: (() => void)[] = [];
const name = (tool: string, server = 'ui') => 'mcp__' + server + '__' + tool;
const spec = (tool: string, server = 'ui', identity = 'connection') => ({
  name: name(tool, server),
  description: tool,
  inputSchema: {type: 'object', additionalProperties: true},
  identity,
});
const dispatch = {propose: async () => false};

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

function root() {
  const path = realpathSync.native(mkdtempSync(join(tmpdir(), 'cosmew-r01-ui-')));
  cleanup.push(() => rmSync(path, {recursive: true, force: true}));
  return path;
}

function fixture(mcp: NonNullable<ToolDispatcherOptions['mcp']>, options: Partial<ToolDispatcherOptions> = {}) {
  const dispatcher = new ToolDispatcher({
    workspace: new WorkspaceRoot(root()),
    grants: new SessionGrants(),
    redact,
    approve: async () => 'once',
    sessionId: () => 'owner',
    sandbox: () => sandboxConfig({enabled: false}),
    mcp,
    ...options,
  });
  let index = 0;
  return {
    dispatcher,
    invoke(tool: string, input: Record<string, unknown> = {}, verification = true) {
      return dispatcher.invoke(
        {name: name(tool), id: 'ui-' + ++index, input},
        undefined,
        undefined,
        undefined,
        verification ? dispatch : undefined,
      );
    },
  };
}

function grade(raw: string, results: Awaited<ReturnType<ReturnType<typeof fixture>['invoke']>>[], writeAt = Infinity) {
  const criterion = runtimeCriterion(raw);
  expect(criterion?.kind).toBe(raw.startsWith('Desktop') ? 'desktop' : 'mobile');
  const ledger = deriveContinuationLedger({messages: [], turns: []});
  for (const [index, result] of results.entries()) {
    const probe = contracts.verificationProbeSchema.parse(result.verification?.probe);
    ledger.runtimeProbes.push({callId: result.callId, startedSeq: 2 + index * 2, seq: 3 + index * 2, probe});
  }
  const generationAt = (_ledger: typeof ledger, seq = Infinity) => Number(writeAt < Infinity && seq >= writeAt);
  return runtimeVerdict(
    criterion!,
    runtimeObservations(criterion!, 1, ledger, generationAt(ledger), generationAt),
    true,
    true,
    true,
  );
}

// Real 32 × 24 RGB PNGs. Inverting the two halves changes every pixel. The third image is solid white.
const pngs = [
  'iVBORw0KGgoAAAANSUhEUgAAACAAAAAYCAIAAAAUMWhjAAAAJklEQVR4nGNgIBH8JxGQav6oBaMWjFowasGoBaMWjFowasEAWQAAKpF7vUrX/4sAAAAASUVORK5CYII=',
  'iVBORw0KGgoAAAANSUhEUgAAACAAAAAYCAIAAAAUMWhjAAAAI0lEQVR4nGP4TyJgIBWMWjBqwagFoxaMWjBqwagFoxYMDQsAXyp7vXgnIlgAAAAASUVORK5CYII=',
  'iVBORw0KGgoAAAANSUhEUgAAACAAAAAYCAIAAAAUMWhjAAAAIklEQVR4nGP4T2PAMGrBqAWjFoxaMGrBqAWjFoxaMDQsAACAo/d5ePaf+gAAAABJRU5ErkJggg==',
];
const screenshot = (text: string, index: number): {text: string; attachments: Attachment[]} => ({
  text,
  attachments: [{name: 'screen.png', mime: 'image/png', data: pngs[index]!}],
});

test('qualified UI tools classify without claiming generic browser tools', () => {
  expect(contracts.uiProbeTool(name('desktop_resize_window'))).toEqual({
    platform: 'desktop',
    server: 'ui',
    action: 'interact',
  });
  expect(contracts.uiProbeTool(name('simulator_screenshot'))).toEqual({
    platform: 'mobile',
    server: 'ui',
    action: 'screenshot',
  });
  for (const tool of [...desktopNames, ...mobileNames]) {
    expect(contracts.uiProbeTool(name(tool))).toBeDefined();
    expect(contracts.browserProbeTool(name(tool))).toBeUndefined();
  }
  expect(contracts.uiProbeTool('desktop_screenshot')).toBeUndefined();
  expect(contracts.uiProbeTool(name('take_snapshot'))).toBeUndefined();
});

test.each([
  ['Desktop app `MyApp` shows `Settings`', {kind: 'desktop', app: 'MyApp', text: 'Settings'}],
  ['Ứng dụng desktop `MyApp` hiển thị `Settings`', {kind: 'desktop', app: 'MyApp', text: 'Settings'}],
  ['Cửa sổ `Preferences` hiển thị `Dark mode`', {kind: 'desktop', window: 'Preferences', text: 'Dark mode'}],
  ['Mobile app `Shop` shows `Checkout`', {kind: 'mobile', app: 'Shop', text: 'Checkout'}],
  [
    'Ứng dụng mobile `Shop` trên `emulator-5554` hiển thị `Checkout`',
    {kind: 'mobile', app: 'Shop', device: 'emulator-5554', text: 'Checkout'},
  ],
  ['Ứng dụng mobile `Shop` hiển thị `Checkout`', {kind: 'mobile', app: 'Shop', text: 'Checkout'}],
] satisfies [string, RuntimeCriterion][])('recognizes the runtime condition %s', (raw, criterion) => {
  expect(runtimeCriterion(raw)).toEqual(criterion);
});

test('Desktop UI snapshots pass before fresh native crashes and blank screenshots defeat them', async () => {
  let shot = 0;
  const {invoke} = fixture({
    tools: () => desktopNames.map(tool => spec(tool)),
    async call(tool) {
      if (tool === name('desktop_accessibility_tree'))
        return desktopHeader + '\n### Accessibility tree\n- checkbox: Dark mode';
      if (tool === name('desktop_screenshot')) return screenshot(desktopHeader, shot++);
      if (tool === name('desktop_crash_logs')) return 'EXC_BAD_ACCESS: fixture-secret\nNSException: fixture-secret';
      return desktopHeader;
    },
  });
  const focus = await invoke('desktop_focus_window', desktop);
  const before = await invoke('desktop_screenshot', desktop);
  const click = await invoke('desktop_click', {...desktop, x: 4, y: 8});
  const tree = await invoke('desktop_accessibility_tree', desktop);
  const changed = await invoke('desktop_screenshot', desktop);
  const logs = await invoke('desktop_crash_logs', desktop);
  const blank = await invoke('desktop_screenshot', desktop);
  const intact = [focus, before, click, tree, changed];
  expect(tree.verification?.probe).toMatchObject({
    target: {...desktop, focusCallId: focus.callId},
    observation: {targetConfirmed: true},
  });
  const observation = tree.verification?.probe?.observation;
  expect(observation && 'actionTrail' in observation && observation.actionTrail).toContain('interact desktop_click');
  expect(changed.verification?.probe?.observation).toMatchObject({
    visual: {decoded: true, blankScreen: false, pixelDiffRatio: 1, unchangedAfterAction: false},
  });
  expect(grade(desktopCriterion, intact).status).toBe('pass');
  expect(grade(desktopCriterion, intact, 5).status).toBe('unknown');
  expect(grade('Desktop window `Other` shows `Dark mode`', intact).status).toBe('unknown');
  expect(logs.verification?.probe?.observation).toMatchObject({
    crashLogs: ['EXC_BAD_ACCESS: [REDACTED]', 'NSException: [REDACTED]'],
  });
  expect(grade(desktopCriterion, [...intact, logs])).toMatchObject({
    status: 'fail',
    reason: expect.stringContaining('EXC_BAD_ACCESS'),
  });
  expect(blank.verification?.probe?.observation).toMatchObject({visual: {blankScreen: true, blankKind: 'white'}});
  expect(grade(desktopCriterion, [...intact, blank])).toMatchObject({
    status: 'fail',
    reason: expect.stringContaining('blank screen'),
  });
});

test('Mobile UI tracks swipes, orientation, screenshots and logcat for the launched device', async () => {
  let shot = 0;
  const {invoke} = fixture({
    tools: () => mobileNames.map(tool => spec(tool)),
    async call(tool) {
      if (tool === name('mobile_ui_hierarchy'))
        return JSON.stringify({
          metadata: {...mobile, orientation: 'landscape', viewport: '800x600'},
          snapshot: '- button: Checkout',
        });
      if (tool === name('mobile_screenshot')) return screenshot(mobileHeader, shot++);
      if (tool === name('mobile_logcat'))
        return mobileHeader + '\n\nFATAL EXCEPTION: main\nANR in com.example.shop\nTypeError: fixture-secret';
      return mobileHeader;
    },
  });
  const focus = await invoke('mobile_launch_app', mobile);
  const before = await invoke('mobile_screenshot', mobile);
  const swipe = await invoke('mobile_swipe', mobile);
  const rotate = await invoke('mobile_rotate', {...mobile, orientation: 'landscape'});
  const tree = await invoke('mobile_ui_hierarchy');
  const changed = await invoke('mobile_screenshot');
  const logs = await invoke('mobile_logcat');
  const intact = [focus, before, swipe, rotate, tree, changed];
  expect(tree.verification?.probe).toMatchObject({
    target: {...mobile, focusCallId: focus.callId},
    observation: {targetConfirmed: true, orientation: 'landscape', viewport: '800x600'},
  });
  expect(changed.verification?.probe?.observation).toMatchObject({visual: {pixelDiffRatio: 1}});
  expect(grade(mobileCriterion, intact).status).toBe('pass');
  expect(logs.verification?.probe?.observation).toMatchObject({
    crashLogs: ['FATAL EXCEPTION: main', 'ANR in com.example.shop'],
    runtimeErrors: ['TypeError: [REDACTED]'],
  });
  expect(grade(mobileCriterion, [...intact, logs])).toMatchObject({
    status: 'fail',
    reason: expect.stringContaining('FATAL EXCEPTION'),
  });
});

test.each([
  'overlap',
  'foreign session',
  'changed identity',
  'unknown tool',
  'failed interact',
  'mismatched report',
  'unconfirmed retarget',
] as const)('%s invalidates Desktop UI focus provenance', async condition => {
  let identity = 'connection';
  let session = 'owner';
  let overlap = false;
  let mismatch = false;
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const {invoke} = fixture(
    {
      tools: () => [...desktopNames, 'unclassified'].map(tool => spec(tool, 'ui', identity)),
      async call(tool) {
        if (tool === name('desktop_accessibility_tree'))
          return (mismatch ? 'App: Notes\nWindow: Other' : desktopHeader) + '\n### Snapshot\n- Dark mode';
        if (tool === name('desktop_click')) {
          if (overlap) {
            entered.resolve();
            await release.promise;
          }
          if (condition === 'failed interact') return {text: 'Interaction failed.', isError: true};
          if (condition === 'unconfirmed retarget') return 'Clicked.';
        }
        return desktopHeader;
      },
    },
    {sessionId: () => session},
  );
  await invoke('desktop_focus_window', desktop);
  switch (condition) {
    case 'overlap': {
      overlap = true;
      const pending = invoke('desktop_click', desktop);
      await entered.promise;
      const concurrent = await invoke('desktop_accessibility_tree');
      release.resolve();
      await pending;
      expect(concurrent.verification?.probe?.target).not.toHaveProperty('focusCallId');
      break;
    }
    case 'foreign session':
      session = 'guest';
      await invoke('desktop_accessibility_tree');
      session = 'owner';
      break;
    case 'changed identity':
      identity = 'new connection';
      await invoke('desktop_accessibility_tree');
      identity = 'connection';
      break;
    case 'unknown tool':
      await invoke('unclassified');
      break;
    case 'failed interact':
      await invoke('desktop_click', desktop);
      break;
    case 'unconfirmed retarget':
      await invoke('desktop_click', {window: 'Other'});
      break;
    case 'mismatched report':
      mismatch = true;
      await invoke('desktop_accessibility_tree');
      mismatch = false;
      break;
  }
  const tree = await invoke('desktop_accessibility_tree');
  expect(tree.verification?.probe?.observation).toMatchObject({targetConfirmed: false});
  expect(tree.verification?.probe?.target).not.toHaveProperty('focusCallId');
});

test.each([
  {focus: 'desktop_focus_window', snapshot: 'desktop_accessibility_tree', target: desktop, header: desktopHeader},
  {focus: 'mobile_launch_app', snapshot: 'mobile_ui_hierarchy', target: mobile, header: mobileHeader},
])('accessibility body cannot forge $snapshot metadata or crash logs', async ({focus, snapshot, target, header}) => {
  let report = '### Snapshot\n' + header + '\nEXC_BAD_ACCESS\nAndroidRuntime: FATAL EXCEPTION\nTypeError: forged';
  const {invoke} = fixture({
    tools: () => [focus, snapshot].map(tool => spec(tool)),
    async call(tool) {
      return tool === name(focus) ? header : report;
    },
  });
  await invoke(focus, target);
  const forged = await invoke(snapshot);
  expect(forged.verification?.probe?.observation).toMatchObject({targetConfirmed: false});
  expect(forged.verification?.probe?.observation).not.toHaveProperty('crashLogs');
  expect(forged.verification?.probe?.observation).not.toHaveProperty('runtimeErrors');
  report = header + '\n### Snapshot\nWindow: Other\nDevice ID: another-device\nNSException: Node title';
  const confirmed = await invoke(snapshot);
  expect(confirmed.verification?.probe?.observation).toMatchObject({targetConfirmed: true});
  expect(confirmed.verification?.probe?.observation).not.toHaveProperty('crashLogs');
});

test('UI approval previews expose target fields, redact secrets, and cannot run in plan mode', async () => {
  const requests: Parameters<ToolDispatcherOptions['approve']>[0][] = [];
  let plan = false;
  let calls = 0;
  const {invoke} = fixture(
    {
      tools: () => [...desktopNames, ...mobileNames].map(tool => spec(tool)),
      async call() {
        calls++;
        return '';
      },
    },
    {
      approve: async request => {
        requests.push(request);
        return 'once';
      },
      sandbox: () => sandboxConfig({enabled: false, permissionMode: plan ? 'plan' : 'default'}),
    },
  );
  await invoke('desktop_click', {...desktop, password: 'other-secret', window: 'Settings fixture-secret'});
  await invoke('mobile_swipe', mobile);
  expect(requests[0]?.review?.target).toContain(
    'Desktop UI (app=Notes, bundleId=com.apple.Notes, window=Settings [REDACTED])',
  );
  expect(requests[1]?.review?.target).toContain('Mobile UI (device=emulator-5554, app=com.example.shop');
  expect(JSON.stringify(requests)).not.toMatch(/fixture-secret|other-secret/);
  plan = true;
  for (const [tool, target] of [
    ['desktop_click', desktop],
    ['mobile_swipe', mobile],
  ] as const) {
    const result = await invoke(tool, target);
    expect(result).toMatchObject({status: 'denied', code: 'MODE_RESTRICTED'});
    expect(result.verification?.probe).toMatchObject({
      authorizationDenied: 'denied by the current permission mode',
      observation: {observed: false},
    });
  }
  expect(calls).toBe(2);
  expect(requests).toHaveLength(2);
});

test('discovery sorts allowed UI tools and requires an observer on the same server', () => {
  const {dispatcher} = fixture(
    {
      tools: () => [
        ...[...desktopNames, ...mobileNames].reverse().map(tool => spec(tool)),
        spec('desktop_type'),
        spec('mobile_back'),
        spec('desktop_focus_window', 'incomplete'),
        spec('mobile_launch_app', 'incomplete'),
        spec('mobile_logs', 'denied'),
        ...[spec('desktop_snapshot', 'plugin'), spec('mobile_snapshot', 'plugin')].map(tool => ({
          ...tool,
          configurationOrigin: 'plugin' as const,
        })),
        spec('desktop_snapshot', 'observer-only'),
      ],
      async call() {
        return '';
      },
    },
    {
      toolPolicy: tool =>
        ['desktop_type', 'mobile_back'].some(denied => tool === name(denied)) || tool === name('mobile_logs', 'denied')
          ? 'deny'
          : undefined,
    },
  );
  expect(dispatcher.verificationDesktopTools()).toEqual([
    name('desktop_focus_window'),
    name('desktop_snapshot', 'observer-only'),
    ...desktopNames.slice(1).map(tool => name(tool)),
  ]);
  expect(dispatcher.verificationMobileTools()).toEqual(mobileNames.map(tool => name(tool)));
});

test('Strict shows /mcp guidance for absent adapters and Off keeps the same provider bytes with a UI catalog', async () => {
  const prompt = '- ' + desktopCriterion + '\n- ' + mobileCriterion;
  const replies = [{text: 'Done.'}];
  const h = makeHarness(root(), {tools: 'read', verification: {mode: 'strict', budget: {maxSteps: 0}}});
  cleanup.push(h.close);
  await h.send(prompt, replies);
  expect(h.verification()?.criteria.map(({status, reason}) => [status, reason])).toEqual([
    ['blocked', 'Desktop UI verification requires a configured Desktop MCP adapter via /mcp.'],
    ['blocked', 'Mobile UI verification requires a configured Mobile/Emulator MCP adapter via /mcp.'],
  ]);
  const mcp = {
    tools: () => [...desktopNames, ...mobileNames].map(tool => spec(tool)),
    async call() {
      throw new Error('Unexpected MCP call');
    },
  };
  const ordinary = makeHarness(root(), {tools: 'read', mcp});
  const off = makeHarness(root(), {tools: 'read', mcp, verification: {mode: 'off'}});
  cleanup.push(ordinary.close, off.close);
  const baseline = await ordinary.send(prompt, replies);
  const result = await off.send(prompt, replies);
  // The scripted request embeds the workspace path. Compare bytes after substituting that volatile value.
  expect(result.serialized?.map(text => text.replaceAll(off.workspace, ordinary.workspace))).toEqual(
    baseline.serialized,
  );
  expect(result.events.some(event => event.type.startsWith('verification.'))).toBe(false);
});

test('approval for an implicit UI target uses the confirmed selection even with verification Off', async () => {
  const requests: Parameters<ToolDispatcherOptions['approve']>[0][] = [];
  const {invoke} = fixture(
    {
      tools: () => desktopNames.map(tool => spec(tool)),
      async call() {
        return desktopHeader;
      },
    },
    {
      approve: async request => {
        requests.push(request);
        return 'once';
      },
    },
  );
  await invoke('desktop_focus_window', desktop, false);
  const click = await invoke('desktop_click', {x: 4, y: 8}, false);
  expect(requests.at(-1)?.review?.target).toBe('Desktop UI (app=Notes, bundleId=com.apple.Notes, window=Settings)');
  expect(click.verification).toBeUndefined();
  const tree = await invoke('desktop_accessibility_tree');
  expect(tree.verification?.probe?.observation).toMatchObject({targetConfirmed: false});
});

test('a separate structured MCP report can confirm a snapshot without parsing the tree as metadata', async () => {
  const {invoke} = fixture({
    tools: () => desktopNames.map(tool => spec(tool)),
    async call(tool) {
      if (tool !== name('desktop_accessibility_tree')) return desktopHeader;
      const text = '### Accessibility tree\n- checkbox: Dark mode\nWindow: Other\nEXC_BAD_ACCESS: node label';
      const structuredContent = {metadata: desktop};
      return {text: text + '\n' + JSON.stringify(structuredContent), report: {text, structuredContent}};
    },
  });
  const focus = await invoke('desktop_focus_window', desktop);
  const tree = await invoke('desktop_accessibility_tree');
  expect(grade(desktopCriterion, [focus, tree]).status).toBe('pass');
  expect(tree.verification?.probe?.observation).not.toHaveProperty('crashLogs');
  expect(tree).not.toHaveProperty('mcpReport');
});

test('Strict discovers UI probes in model notices and binds genuine Dispatcher evidence', async () => {
  const h = makeHarness(root(), {
    tools: ['write', ...desktopNames.map(tool => name(tool)), ...mobileNames.map(tool => name(tool))],
    verification: {mode: 'strict', budget: {maxSteps: 0}},
    mcp: {
      tools: () =>
        [
          ...desktopNames,
          ...mobileNames.slice(0, 2),
          'desktop_double_click',
          'desktop_drag',
          'desktop_hotkey',
          'desktop_key',
          'desktop_scroll',
          'desktop_resize_window',
        ].map(tool => spec(tool)),
      async call(tool) {
        return tool === name('desktop_accessibility_tree')
          ? desktopHeader + '\n### Snapshot\nDark mode'
          : desktopHeader;
      },
    },
  });
  cleanup.push(h.close);
  const result = await h.send('- ' + desktopCriterion + '\n- ' + mobileCriterion, [
    {id: 'focus', name: name('desktop_focus_window'), input: desktop},
    {id: 'snapshot', name: name('desktop_accessibility_tree'), input: {}},
    {text: 'Dark mode is visible.'},
  ]);
  expect(h.verification()?.criteria.map(({status}) => status)).toEqual(['pass', 'unknown']);
  const prompt = JSON.stringify(result.requests);
  expect(prompt).toContain('Desktop probes: ' + name('desktop_focus_window'));
  expect(prompt).toContain('Mobile probes: ' + name('mobile_launch_app'));
  const tools = /Desktop probes: ([^.]+)\./.exec(prompt)?.[1]?.split(', ');
  expect(tools).toHaveLength(8);
});

test('an implicit target change during approval denies the call before execution', async () => {
  const entered = Promise.withResolvers<void>();
  const approved = Promise.withResolvers<void>();
  let clicks = 0;
  const {invoke} = fixture(
    {
      tools: () => desktopNames.map(tool => spec(tool)),
      async call(tool, input) {
        if (tool === name('desktop_click')) clicks++;
        return input.window === 'Other' ? 'App: Notes\nBundle ID: com.apple.Notes\nWindow: Other' : desktopHeader;
      },
    },
    {
      approve: async request => {
        if (request.tool === name('desktop_click')) {
          entered.resolve();
          await approved.promise;
        }
        return 'once';
      },
    },
  );
  await invoke('desktop_focus_window', desktop);
  const pending = invoke('desktop_click', {x: 4, y: 8});
  await entered.promise;
  await invoke('desktop_focus_window', {...desktop, window: 'Other'});
  approved.resolve();
  expect(await pending).toMatchObject({status: 'denied', code: 'DENIED'});
  expect(clicks).toBe(0);
});

test('the exact UI selector previewed in approval is the one sent to MCP', async () => {
  const input = {...desktop};
  let clicked: unknown;
  const {invoke} = fixture(
    {
      tools: () => desktopNames.map(tool => spec(tool)),
      async call(_tool, args) {
        clicked = args.window;
        return desktopHeader;
      },
    },
    {
      approve: async request => {
        expect(request.review?.target).toContain('window=Settings');
        input.window = 'Other';
        return 'once';
      },
    },
  );
  await invoke('desktop_click', input);
  expect(clicked).toBe('Settings');
});

test('a confirmed nonblank screenshot can establish explicitly reported visible text', async () => {
  const {invoke} = fixture({
    tools: () => mobileNames.map(tool => spec(tool)),
    async call(tool) {
      if (tool !== name('mobile_screenshot')) return JSON.stringify(mobile);
      return screenshot(JSON.stringify({...mobile, visibleText: 'Checkout'}), 0);
    },
  });
  const focus = await invoke('mobile_launch_app', mobile);
  const screen = await invoke('mobile_screenshot');
  expect(grade(mobileCriterion, [focus, screen]).status).toBe('pass');
  expect(grade('Mobile app `com.example.shop` on `emulator-5555` shows `Checkout`.', [focus, screen]).status).toBe(
    'unknown',
  );
});

test('an explicitly requested error does not override matching fresh UI evidence', async () => {
  const {invoke} = fixture({
    tools: () => desktopNames.map(tool => spec(tool)),
    async call(tool) {
      if (tool === name('desktop_accessibility_tree'))
        return JSON.stringify({...desktop, snapshot: '- alert: EXC_BAD_ACCESS'});
      if (tool === name('desktop_crash_logs')) return 'EXC_BAD_ACCESS: fixture-secret';
      return desktopHeader;
    },
  });
  const focus = await invoke('desktop_focus_window', desktop);
  const snapshot = await invoke('desktop_accessibility_tree');
  const logs = await invoke('desktop_crash_logs');
  expect(grade('Desktop window `Settings` shows `EXC_BAD_ACCESS`.', [focus, snapshot, logs]).status).toBe('pass');
});

test('another dispatcher sharing the same MCP connection invalidates the original session focus', async () => {
  const mcp = {
    tools: () => desktopNames.map(tool => spec(tool)),
    async call(tool: string) {
      return tool === name('desktop_accessibility_tree') ? desktopHeader + '\n### Snapshot\nDark mode' : desktopHeader;
    },
  };
  const owner = fixture(mcp);
  const child = fixture(mcp, {sessionId: () => 'other-owner'});
  await owner.invoke('desktop_focus_window', desktop);
  await child.invoke('desktop_click', desktop, false);
  const tree = await owner.invoke('desktop_accessibility_tree');
  expect(tree.verification?.probe?.observation).toMatchObject({targetConfirmed: false});
  expect(tree.verification?.probe?.target).not.toHaveProperty('focusCallId');
});
