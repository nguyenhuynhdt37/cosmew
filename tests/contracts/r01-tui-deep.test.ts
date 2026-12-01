import {afterEach, expect, test} from 'bun:test';
import {existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {verificationProbeSchema} from '@cosmew/contracts';
import type {CommandRequest, TerminalProbeControl} from '@cosmew/contracts';
import {SessionGrants} from '@cosmew/security';
import {NativeCommandRuntime, ToolDispatcher, type ToolDispatcherOptions} from '@cosmew/tools';
import {WorkspaceRoot} from '@cosmew/workspace';
import {sandboxConfig} from '../sandbox-config';

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function harness(
  makeRuntime = (root: string): NativeCommandRuntime => new NativeCommandRuntime({workspaceRoot: root}),
  overrides: Partial<ToolDispatcherOptions> = {},
) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cosmew-r01-tui-')));
  const runtime = makeRuntime(root);
  cleanups.push(
    () => rmSync(root, {recursive: true, force: true}),
    () => runtime.shutdown(),
  );
  const dispatcher = new ToolDispatcher({
    workspace: new WorkspaceRoot(root),
    commands: runtime,
    sandbox: () => sandboxConfig({enabled: false}),
    grants: new SessionGrants(),
    approve: async () => 'once',
    redact: text => text,
    ...overrides,
  });
  const invoke = (input: object) =>
    dispatcher.invoke(
      {id: crypto.randomUUID(), name: 'verify_terminal', input: {cmd: 'bun menu.ts', login: false, ...input}},
      undefined,
      undefined,
      undefined,
      {propose: async () => false},
    );
  return {root, runtime, invoke};
}

/** Deterministic PTY port for evaluating the dispatcher on hosts without native PTYs. */
class ScriptedTerminal extends NativeCommandRuntime {
  writes: string[] = [];
  launches = 0;
  constructor(
    root: string,
    private initialPaint: string,
    private response?: string | ((keys: string) => string | undefined),
  ) {
    super({workspaceRoot: root});
  }
  override capabilities() {
    return {...super.capabilities(), tty: true};
  }
  override async runTerminalProbe(request: CommandRequest, control: TerminalProbeControl) {
    this.launches++;
    const paint = (value: string) => control.onData(Buffer.from(value));
    paint(this.initialPaint);
    await control.run(
      {
        write: keys => {
          this.writes.push(keys);
          const response = typeof this.response === 'function' ? this.response(keys) : this.response;
          if (response) paint(response);
        },
        resize: () => {},
        alive: () => true,
      },
      AbortSignal.timeout(request.timeoutMs),
    );
    return {kind: 'running' as const, exitCode: null, signal: null, output: '', omittedBytes: 0, durationMs: 0};
  }
}

const present = (text: string) => ({kind: 'text_present' as const, text});
const highlighted = (text: string) => ({kind: 'highlighted_contains' as const, text});
const quiet = (quietMs: number) => ({waitStable: {quietMs}});
const secret = 'fixture-registered-secret';
const redact = (text: string) => text.replaceAll(secret, '[REDACTED]');

test.each(['[', '(a+)+', '^(a|aa)+$', secret])(
  'rejects unsafe or secret terminal regex %s before launch',
  async pattern => {
    let approvals = 0;
    const h = harness(root => new ScriptedTerminal(root, 'menu'), {
      redact,
      approve: async () => {
        approvals++;
        return 'once';
      },
    });
    const result = await h.invoke({assertions: [{kind: 'matches_regex', pattern}]});
    expect(result.code).toBe('INVALID_INPUT');
    expect(result.content).not.toContain(secret);
    expect(approvals).toBe(0);
    expect((h.runtime as ScriptedTerminal).launches).toBe(0);
  },
);

test('checks regex against redacted text and withholds highlights split by a secret boundary', async () => {
  const paint = '\x1b[7m' + secret.slice(0, 10) + '\x1b[27m' + secret.slice(10);
  const h = harness(root => new ScriptedTerminal(root, paint), {redact});
  const result = await h.invoke({assertions: [{kind: 'matches_regex', pattern: '^\\[REDACTED\\]$'}]});
  expect(result.status, result.content).toBe('ok');
  expect(result.verification?.probe).toMatchObject({
    observation: {screen: '[REDACTED]', highlighted: []},
    assertions: [{passed: true}],
  });
  expect(JSON.stringify(result)).not.toContain(secret);
});

test('evaluates screen regex, cursor and focus while tracking bounded step history', async () => {
  const h = harness(root => new ScriptedTerminal(root, 'Menu\r\n\x1b[7mSelected 42\x1b[m'));
  const predicates = [
    {kind: 'matches_regex', pattern: '^Selected [0-9]+$'},
    {kind: 'cursor_col', equals: 12},
    highlighted('Selected'),
    {kind: 'no_flicker'},
  ];
  const result = await h.invoke({
    steps: Array.from({length: 32}, () => ({waitFor: present('Menu')})),
    assertions: predicates,
  });
  expect(result.status, result.content).toBe('ok');
  const probe = result.verification?.probe;
  expect(verificationProbeSchema.safeParse(probe).success).toBe(true);
  expect(probe).toMatchObject({
    assertions: predicates.map(assertion => ({assertion, passed: true})),
    observation: {cursorCol: 12, highlighted: ['Selected 42'], renderHealth: {flickerDetected: false}},
  });
  expect(probe?.kind === 'terminal' && probe.observation.timeline?.map(frame => frame.stepIndex)).toEqual(
    Array.from({length: 16}, (_, i) => i + 16),
  );
});

test('no_flicker fails a six-redraw burst by default and accepts a configured limit', async () => {
  const h = harness(root => new ScriptedTerminal(root, '\x1b[2J'.repeat(6) + 'Menu'));
  const result = await h.invoke({assertions: [{kind: 'no_flicker'}], timeout_ms: 1000});
  expect(result.status).toBe('error');
  expect(result.verification?.probe).toMatchObject({
    observation: {renderHealth: {redrawBursts: 1, flickerDetected: true}},
    assertions: [{passed: false}],
  });
  expect((await h.invoke({assertions: [{kind: 'no_flicker', maxRedrawBursts: 1}]})).status).toBe('ok');
});

test('mouse input uses approved SGR 1006 sequences and timeline text is redacted', async () => {
  const approvals: string[] = [];
  const h = harness(root => new ScriptedTerminal(root, 'Menu', '\x1b[H\x1b[2J' + secret), {
    redact,
    approve: async spec => {
      if (spec.review?.arguments) approvals.push(spec.review.arguments);
      return 'once';
    },
  });
  const mouse = [
    {action: 'double_click', col: 3, row: 2, button: 'right'},
    {action: 'wheel_up', col: 4, row: 2},
    {action: 'wheel_down', col: 5, row: 2},
    {action: 'drag', col: 2, row: 3, button: 'middle', toCol: 6, toRow: 7},
  ];
  const blocked = await h.invoke({steps: [{mouse: mouse[0]}, {keys: secret}], assertions: [present('Menu')]});
  expect(blocked.code).toBe('INVALID_INPUT');
  expect(approvals).toEqual([]);
  const result = await h.invoke({
    steps: mouse.map(value => ({mouse: value})),
    assertions: [present('missing')],
    timeout_ms: 1000,
  });
  expect(result.status).toBe('error');
  for (const {action} of mouse) expect(approvals.join(' ')).toContain(action);
  expect((h.runtime as ScriptedTerminal).writes.join('')).toBe(
    '\x1b[<2;3;2M\x1b[<2;3;2m\x1b[<2;3;2M\x1b[<2;3;2m\x1b[<64;4;2M\x1b[<65;5;2M\x1b[<1;2;3M\x1b[<33;6;7M\x1b[<1;6;7m',
  );
  expect(JSON.stringify({approvals, result})).not.toContain(secret);
  expect(result.content).toContain('Timeline');
  expect(result.content).toContain('[REDACTED]');
  expect(result.verification?.probe).toMatchObject({
    observation: {
      timeline: [
        expect.objectContaining({changedLines: ['1 - Menu', '1 + [REDACTED]']}),
        ...Array.from({length: 3}, () => expect.anything()),
      ],
    },
  });
});

test('declining mouse approval prevents launch and mouse writes', async () => {
  const input = {steps: [{mouse: {action: 'click', col: 1, row: 1}}], assertions: [present('Menu')]};
  const declined = harness(root => new ScriptedTerminal(root, 'Menu'), {
    approve: async spec => (spec.reason.startsWith('verification-terminal-keys') ? 'deny' : 'once'),
  });
  expect((await declined.invoke(input)).status).toBe('denied');
  expect((declined.runtime as ScriptedTerminal).launches).toBe(0);
});

test('permission changes between double-click pairs stop the second pair', async () => {
  let deny = false;
  const h = harness(
    root =>
      new ScriptedTerminal(root, 'Menu', () => {
        deny = true;
        return 'Clicked';
      }),
    {toolPolicy: name => (name === 'write_stdin' && deny ? 'deny' : undefined)},
  );
  const result = await h.invoke({
    steps: [{mouse: {action: 'double_click', col: 3, row: 2}}],
    assertions: [present('Menu')],
  });
  expect(result.code).toBe('VERIFY_TERMINAL_UNAVAILABLE');
  expect(result.content).toContain('Terminal input permission changed');
  expect((h.runtime as ScriptedTerminal).writes).toEqual(['\x1b[<0;3;2M\x1b[<0;3;2m']);
});

test('waitStable times out on a silent terminal after input, even if its prior screen is quiet', async () => {
  const h = harness(root => new ScriptedTerminal(root, 'Menu'));
  const result = await h.invoke({
    steps: [quiet(50), {keys: 'x'}, {waitStable: {quietMs: 50, timeoutMs: 100}}],
    assertions: [present('Menu')],
    timeout_ms: 3000,
  });
  expect(result.code).toBe('TIMEOUT');
  expect(result.content).toContain('Terminal step 3');
  expect(result.verification?.probe).toMatchObject({
    observation: {timeline: [{action: 'waitStable 50ms'}, {action: 'keys'}, {action: 'waitStable 50ms'}]},
  });
});

test('waitStable can settle after control bytes on a blank screen', async () => {
  const h = harness(root => new ScriptedTerminal(root, '\x1b]0;Title\x07', 'Menu'));
  const result = await h.invoke({
    steps: [quiet(50), {keys: 'x'}],
    assertions: [present('Menu')],
    timeout_ms: 1500,
  });
  expect(result.status, result.content).toBe('ok');
});

const bun = process.platform === 'win32' ? 'bun' : "'" + process.execPath.replaceAll("'", "'\\''") + "'";
const screenSize = (cols: number, rows: number) => ({resize: {cols, rows}});
const see = (waitFor: ReturnType<typeof present> | ReturnType<typeof highlighted>) => ({waitFor});

test('native PTY verifies focus, SGR mouse, streaming stability, resizes, Unicode, and stress input', async () => {
  const h = harness();
  if (!h.runtime.capabilities().tty) return;
  const nfd = 'Tie\u0302\u0301ng Vie\u0323\u0302t';
  const nfc = nfd.normalize('NFC');
  writeFileSync(
    join(h.root, 'menu.ts'),
    `const nfd = ${JSON.stringify(nfd)}, nfc = ${JSON.stringify(nfc)};
process.stdin.setRawMode(true);
let selected = 'First', pending = '', count = 0, wheel = false, click = false, stream = 'idle', size = '';
function paint() {
  size = process.stdout.columns + 'x' + process.stdout.rows;
  process.stdout.write('\\x1b[H\\x1b[2JMenu ' + size + '\\r\\n\\x1b[7m' + selected + '\\x1b[m\\r\\n' +
    nfd + ' / ' + nfc + '\\r\\n' + (wheel ? 'wheel received ' : '') + (click ? 'click received' : '') +
    '\\r\\nstream ' + stream + '\\r\\nstress ' + count);
}
function streamPaint() {
  stream = '0';
  let frames = 0;
  const timer = setInterval(() => {
    stream = ++frames < 10 ? String(frames) : 'complete';
    paint();
    if (frames === 10) clearInterval(timer);
  }, 25);
}
process.stdin.on('data', chunk => {
  pending += chunk.toString();
  while (pending) {
    const event = /^(?:\\x1b\\[<\\d+;\\d+;\\d+[Mm]|\\x1b\\[[AB]|[^\\x1b])/.exec(pending)?.[0];
    if (!event) break;
    pending = pending.slice(event.length);
    if (event === '\\x1b[B') selected = 'Second';
    if (event === '\\x1b[<65;3;4M') wheel = true;
    if (event === '\\x1b[<0;2;2m') { click = true; selected = 'Clicked'; }
    if (event === 's') streamPaint();
    if (event === 'x') count++;
    if (event === 'f') {
      stream = 'flicker sent';
      process.stdout.write('\\x1b[2J'.repeat(6));
    }
  }
  paint();
});
process.stdout.on('resize', () => {
  if (size !== process.stdout.columns + 'x' + process.stdout.rows) paint();
});
paint();
`,
  );
  const steps = [
    see(present('Menu 120x40')),
    see(highlighted('First')),
    {keys: '\x1b[B'},
    see(highlighted('Second')),
    {mouse: {action: 'wheel_down', col: 3, row: 4}},
    see(present('wheel received')),
    {mouse: {action: 'click', col: 2, row: 2}},
    see(highlighted('Clicked')),
    {keys: 's'},
    quiet(150),
    see(present('stream complete')),
    screenSize(80, 24),
    see(present('Menu 80x24')),
    screenSize(60, 20),
    see(present('Menu 60x20')),
    {keys: 'x'.repeat(240)},
    see(present('stress 240')),
  ];
  const call = {cmd: `${bun} --no-env-file menu.ts`, timeout_ms: 15000};
  const result = await h.invoke({...call, steps, assertions: [present(nfd), present(nfc), present('stress 240')]});
  expect(result.status, result.content).toBe('ok');
  expect(result.verification?.probe).toMatchObject({
    observation: {
      cols: 60,
      rows: 20,
      highlighted: ['Clicked'],
      timeline: expect.arrayContaining([
        expect.objectContaining({
          action: 'waitStable 150ms',
          changedLines: expect.arrayContaining(['5 + stream complete']),
        }),
        expect.objectContaining({
          action: 'waitFor text_present',
          changedLines: expect.arrayContaining(['6 + stress 240']),
        }),
      ]),
    },
  });

  const failure = await h.invoke({
    ...call,
    steps: [see(present('Menu 120x40')), {keys: 'f'}, see(present('stream flicker sent'))],
    assertions: [{kind: 'no_flicker'}],
  });
  expect(failure.code, failure.content).toBe('VERIFY_ASSERTION_FAILED');
  expect(failure.content).toContain('Timeline');
  expect(failure.content).toContain('5 - stream idle\n  5 + stream flicker sent');
  expect(failure.verification?.probe).toMatchObject({
    observation: {
      renderHealth: {flickerDetected: true},
      timeline: expect.arrayContaining([expect.objectContaining({action: 'keys'})]),
    },
    assertions: [{passed: false}],
  });
}, 40000);

test('native verify_terminal opens the Cosmew login picker and Escape restores the composer', async () => {
  const h = harness(root => {
    const home = join(root, 'home');
    mkdirSync(home, {mode: 0o700});
    return new NativeCommandRuntime({workspaceRoot: root, home});
  });
  if (!h.runtime.capabilities().tty) return;
  const state = join(h.root, 'state');
  const networkAttempts = join(h.root, 'network-attempted');
  mkdirSync(state, {mode: 0o700});
  writeFileSync(
    join(state, 'settings.json'),
    JSON.stringify({
      onboardingCompleted: ['theme', 'auth', 'security'],
    }),
    {mode: 0o600},
  );
  writeFileSync(
    join(h.root, 'isolate.ts'),
    `
import {writeFileSync} from 'node:fs';
process.env.COSMEW_HOME = process.env.COSMEW_STATE_DIR = ${JSON.stringify(state)};
process.env.COSMEW_BACKEND_PROCESS = '0';
process.env.COSMEW_COMMAND_BACKEND = 'none';
process.env.COSMEW_UI = 'solid';
globalThis.fetch = async () => {
  writeFileSync(${JSON.stringify(networkAttempts)}, 'unexpected fetch');
  throw new Error('Network is disabled in this test');
};
`,
  );
  writeFileSync(
    join(h.root, 'run.ts'),
    `await import(${JSON.stringify(pathToFileURL(resolve('apps/cli/src/index.ts')).href)});`,
  );
  const composer = present('Suggestion · Explain this codebase');
  const dialog = present('Connect a provider');
  const result = await h.invoke({
    cmd: `${bun} --no-env-file --preload ./isolate.ts ./run.ts`,
    timeout_ms: process.platform === 'win32' ? 28000 : 20000,
    steps: [
      see(present('Yes, I trust this folder')),
      {keys: '\x1b[B'},
      see(present('❯ Yes, I trust this folder')),
      {keys: '\r'},
      see(composer),
      {keys: '/login\r'},
      see(dialog),
      see(highlighted('❯ OpenAI')),
      {keys: '\x1b'},
      quiet(150),
    ],
    assertions: [composer, {kind: 'text_absent', text: dialog.text}],
  });
  expect(result.status, result.content).toBe('ok');
  expect(existsSync(networkAttempts)).toBe(false);
  expect(result.verification?.probe).toMatchObject({
    observation: {
      timeline: expect.arrayContaining([
        expect.objectContaining({
          action: 'waitFor highlighted_contains',
          screenExcerpt: expect.stringContaining('❯ OpenAI'),
        }),
      ]),
    },
    assertions: [{passed: true}, {passed: true}],
  });
}, 45000);
