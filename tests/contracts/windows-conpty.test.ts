import {expect, test} from 'bun:test';
import {tmpdir} from 'node:os';
import {
  WINDOWS_CONPTY_LAYOUT,
  WindowsConPtyError,
  canLoadWindowsConPty,
  encodeWindowsEnvBlock,
  isWindowsConPtyAvailable,
  packCoord,
  quoteWindowsArgv,
  readWindowsProcessInformation,
  spawnWindowsConPty,
  windowsJobLimitInformation,
  windowsSecurityAttributes,
  windowsStartupInfoEx,
} from '../../packages/tools/src/exec/runtime/windows-conpty';

/** Reference splitter with the documented `CommandLineToArgvW` / MSVC 2008+ rules. */
function parseWindowsCommandLine(line: string): string[] {
  let i = 0;
  let program = '';
  if (line[0] === '"') {
    for (i = 1; i < line.length && line[i] !== '"'; i++) program += line[i];
    i++;
  } else {
    for (; i < line.length && line[i] !== ' ' && line[i] !== '\t'; i++) program += line[i];
  }
  const args = [program];
  for (;;) {
    while (line[i] === ' ' || line[i] === '\t') i++;
    if (i >= line.length) return args;
    let arg = '';
    let quoted = false;
    while (i < line.length && (quoted || (line[i] !== ' ' && line[i] !== '\t'))) {
      if (line[i] === '\\') {
        let count = 0;
        for (; line[i] === '\\'; i++) count++;
        if (line[i] === '"') {
          arg += '\\'.repeat(count >> 1);
          if (count & 1) {
            arg += '"';
            i++;
          }
        } else {
          arg += '\\'.repeat(count);
        }
      } else if (line[i] === '"') {
        if (quoted && line[i + 1] === '"') {
          arg += '"';
          i += 2;
        } else {
          quoted = !quoted;
          i++;
        }
      } else {
        arg += line[i++];
      }
    }
    args.push(arg);
  }
}

test('packCoord packs COORD by value as (rows << 16) | cols and clamps to [1, 32767]', () => {
  expect(packCoord(120, 40)).toBe((40 << 16) | 120);
  expect(packCoord(80, 24)).toBe(0x00180050);
  expect(packCoord(80.9, 24.2)).toBe(0x00180050);
  expect(packCoord(0, 0)).toBe(0x00010001);
  expect(packCoord(-5, 99999)).toBe(0x7fff0001);
  expect(packCoord(32767, 32767)).toBe(0x7fff7fff);
  expect(packCoord(Number.NaN, Number.POSITIVE_INFINITY)).toBe(0x7fff0001);
  expect(packCoord(Number.NEGATIVE_INFINITY, 1)).toBe(0x00010001);
});

test('quoteWindowsArgv follows CommandLineToArgvW quoting rules', () => {
  const bun = 'C:\\bun\\bun.exe';
  const quote = (...args: string[]) => quoteWindowsArgv([bun, ...args]);
  expect(quote()).toBe('C:\\bun\\bun.exe');
  expect(quoteWindowsArgv(['C:\\Program Files\\bun.exe', 'x'])).toBe('"C:\\Program Files\\bun.exe" x');
  expect(quote('plain', 'a b')).toBe('C:\\bun\\bun.exe plain "a b"');
  expect(quote('tab\there')).toBe('C:\\bun\\bun.exe "tab\there"');
  expect(quote('', 'x')).toBe('C:\\bun\\bun.exe "" x');
  expect(quote('say "hi"')).toBe('C:\\bun\\bun.exe "say \\"hi\\""');
  expect(quote('a\\"b')).toBe('C:\\bun\\bun.exe "a\\\\\\"b"');
  expect(quote('C:\\dir name\\')).toBe('C:\\bun\\bun.exe "C:\\dir name\\\\"');
  expect(quote('C:\\dir\\')).toBe('C:\\bun\\bun.exe C:\\dir\\');
  expect(quote('a\\\\b c')).toBe('C:\\bun\\bun.exe "a\\\\b c"');
  expect(quote('line\nbreak')).toBe('C:\\bun\\bun.exe "line\nbreak"');
  const invalid: string[][] = [[], [''], ['C:\\a"b.exe'], [bun, 'x\0y'], ['C:\\a\0.exe']];
  for (const argv of invalid) expect(() => quoteWindowsArgv(argv)).toThrow(WindowsConPtyError);
  expect(() => quote('x'.repeat(32767))).toThrow(WindowsConPtyError);
});

test('quoteWindowsArgv round-trips through a reference CommandLineToArgvW splitter', () => {
  const alphabet = ['a', ' ', '\t', '"', '\\', 'é', '😀', '\n'];
  let seed = 20261202;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (let round = 0; round < 2000; round++) {
    const argv = ['C:\\Program Files\\Bun\\bun.exe'];
    for (let count = Math.floor(random() * 4); count > 0; count--) {
      let arg = '';
      for (let length = Math.floor(random() * 7); length > 0; length--) {
        arg += alphabet[Math.floor(random() * alphabet.length)]!;
      }
      argv.push(arg);
    }
    expect(parseWindowsCommandLine(quoteWindowsArgv(argv))).toEqual(argv);
  }
});

test('encodeWindowsEnvBlock writes a sorted UTF-16LE block with a double-NUL terminator', () => {
  const decode = (block: Uint8Array) => Buffer.from(block).toString('utf16le');
  expect(Array.from(encodeWindowsEnvBlock({}))).toEqual([0, 0, 0, 0]);
  const block = encodeWindowsEnvBlock({b: '2', AB: 'x', A_: 'y', a: '1', Path: 'C:\\Windows'});
  expect(decode(block)).toBe('a=1\0AB=x\0A_=y\0b=2\0Path=C:\\Windows\0\0');
  expect(block.length % 2).toBe(0);
  expect(Array.from(block.slice(-4))).toEqual([0, 0, 0, 0]);
  const unicode = encodeWindowsEnvBlock({Ü: 'ö😀'});
  expect(Buffer.from(unicode).toString('hex')).toBe('dc003d00f6003dd800de00000000');
  const invalid: Record<string, string>[] = [
    {'': 'x'},
    {'=C:': 'C:\\'},
    {'A=B': 'x'},
    {'A\0': 'x'},
    {A: 'x\0y'},
    {Path: 'a', PATH: 'b'},
  ];
  for (const env of invalid) expect(() => encodeWindowsEnvBlock(env)).toThrow(WindowsConPtyError);
});

for (const arch of ['x64', 'arm64'] as const) {
  test(`Windows ${arch} ConPTY struct layouts and constants`, () => {
    const layout = WINDOWS_CONPTY_LAYOUT[arch];
    expect(layout.pointerSize).toBe(8);
    expect(layout.hpconSize).toBe(8);
    expect(layout.securityAttributes).toEqual({size: 24, nLength: 0, lpSecurityDescriptor: 8, bInheritHandle: 16});
    expect(layout.startupInfo).toMatchObject({
      size: 104,
      cb: 0,
      lpReserved: 8,
      lpDesktop: 16,
      lpTitle: 24,
      dwX: 32,
      dwFlags: 60,
      wShowWindow: 64,
      cbReserved2: 66,
      lpReserved2: 72,
      hStdInput: 80,
      hStdOutput: 88,
      hStdError: 96,
    });
    expect(layout.startupInfoEx).toEqual({size: 112, startupInfo: 0, lpAttributeList: 104});
    expect(layout.processInformation).toEqual({size: 24, hProcess: 0, hThread: 8, dwProcessId: 16, dwThreadId: 20});
    expect(layout.jobBasicLimit).toMatchObject({size: 64, limitFlags: 16, affinity: 48, schedulingClass: 60});
    expect(layout.jobExtendedLimit).toEqual({
      size: 144,
      basicLimitInformation: 0,
      ioInfo: 64,
      processMemoryLimit: 112,
      jobMemoryLimit: 120,
      peakProcessMemoryUsed: 128,
      peakJobMemoryUsed: 136,
    });
    expect(WINDOWS_CONPTY_LAYOUT.PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE).toBe(0x00020016n);
    expect(WINDOWS_CONPTY_LAYOUT.EXTENDED_STARTUPINFO_PRESENT).toBe(0x00080000);
    expect(WINDOWS_CONPTY_LAYOUT.CREATE_UNICODE_ENVIRONMENT).toBe(0x00000400);
    expect(WINDOWS_CONPTY_LAYOUT.CREATE_SUSPENDED).toBe(0x00000004);
    expect(WINDOWS_CONPTY_LAYOUT.STARTF_USESTDHANDLES).toBe(0x00000100);
    expect(WINDOWS_CONPTY_LAYOUT.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE).toBe(0x00002000);
    expect(WINDOWS_CONPTY_LAYOUT.JobObjectExtendedLimitInformation).toBe(9);

    expect(windowsSecurityAttributes(arch).toString('hex')).toBe('18000000' + '00'.repeat(20));

    const startup = windowsStartupInfoEx(arch, 0x123456789ab0n);
    expect(startup.length).toBe(112);
    expect(startup.readUInt32LE(0)).toBe(112);
    expect(startup.subarray(4, 60).every(byte => byte === 0)).toBe(true);
    expect(startup.readUInt32LE(60)).toBe(0x100);
    expect(startup.subarray(64, 104).every(byte => byte === 0)).toBe(true); // Null std handles.
    expect(startup.subarray(104).toString('hex')).toBe('b09a785634120000');

    const job = windowsJobLimitInformation(arch);
    expect(job.length).toBe(144);
    expect(job.readUInt32LE(16)).toBe(0x2000);
    expect(job.subarray(0, 16).every(byte => byte === 0)).toBe(true);
    expect(job.subarray(20).every(byte => byte === 0)).toBe(true);

    const information = Buffer.from('b09a785634120000785634120000000039300000d4310000', 'hex');
    expect(readWindowsProcessInformation(arch, information)).toEqual({
      process: 0x123456789ab0n,
      thread: 0x12345678n,
      pid: 12345,
      tid: 12756,
    });
  });
}

test('canLoadWindowsConPty only accepts win32 x64/arm64 with a local System32 kernel32.dll', () => {
  const kernel = 'C:\\Windows\\System32\\kernel32.dll';
  const probed: string[] = [];
  const exists = (path: string) => {
    probed.push(path);
    return path === kernel;
  };
  for (const arch of ['x64', 'arm64']) {
    expect(canLoadWindowsConPty('win32', arch, 'C:\\Windows', exists)).toBe(true);
    expect(canLoadWindowsConPty('win32', arch, 'C:\\Windows\\', exists)).toBe(true);
    expect(canLoadWindowsConPty('win32', arch, 'C:/Windows', exists)).toBe(true);
  }
  expect(new Set(probed)).toEqual(new Set([kernel]));
  expect(canLoadWindowsConPty('win32', 'x64', 'D:\\Windows', exists)).toBe(false);
  probed.length = 0;
  expect(canLoadWindowsConPty('darwin', 'x64', 'C:\\Windows', exists)).toBe(false);
  expect(canLoadWindowsConPty('linux', 'arm64', 'C:\\Windows', exists)).toBe(false);
  expect(canLoadWindowsConPty('cygwin', 'x64', 'C:\\Windows', exists)).toBe(false);
  expect(canLoadWindowsConPty('win32', 'ia32', 'C:\\Windows', exists)).toBe(false);
  expect(canLoadWindowsConPty('win32', 'arm', 'C:\\Windows', exists)).toBe(false);
  for (const root of [
    '',
    'Windows',
    'C:Windows',
    '\\Windows',
    '/Windows',
    '\\\\server\\share\\Windows',
    '//server/share/Windows',
    '\\\\?\\C:\\Windows',
    '\\\\.\\C:\\Windows',
    'C:\\Win\\..\\Windows',
    'C:\\Windows.',
    'C:\\Windows\0',
    'C:\\Win*dows',
  ])
    expect(
      canLoadWindowsConPty('win32', 'x64', root, () => true),
      JSON.stringify(root),
    ).toBe(false);
  expect(probed).toEqual([]);
});

test.skipIf(process.platform === 'win32')('ConPTY is unavailable and fails closed off Windows', () => {
  expect(isWindowsConPtyAvailable()).toBe(false);
  const options = {cwd: 'C:\\', env: {}, cols: 80, rows: 24, onData() {}};
  expect(() => spawnWindowsConPty(['C:\\bun.exe'], options)).toThrow(WindowsConPtyError);
});

const windowsTest = test.skipIf(process.platform !== 'win32');

function stripVt(text: string): string {
  return text.replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g, '');
}

function launch(script: string, cols = 120, rows = 40) {
  const chunks: Uint8Array[] = [];
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) if (value !== undefined) env[name] = value;
  const child = spawnWindowsConPty([process.execPath, '-e', script], {
    cwd: tmpdir(),
    env,
    cols,
    rows,
    onData: chunk => {
      chunks.push(chunk);
    },
  });
  const raw = () => Buffer.concat(chunks).toString('utf8');
  const waitFor = async (pattern: RegExp, timeoutMs = 15000): Promise<RegExpMatchArray> => {
    const deadline = performance.now() + timeoutMs;
    for (;;) {
      const match = stripVt(raw()).match(pattern);
      if (match) return match;
      if (performance.now() > deadline) {
        throw new Error(`Timed out waiting for ${pattern}; output: ${JSON.stringify(raw().slice(-2000))}`);
      }
      await Bun.sleep(10);
    }
  };
  return {child, raw, waitFor};
}

async function within<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out`)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitDead(pid: number, ms = 5000): Promise<boolean> {
  const deadline = performance.now() + ms;
  while (alive(pid)) {
    if (performance.now() > deadline) return false;
    await Bun.sleep(25);
  }
  return true;
}

windowsTest('Windows ConPTY is available on supported hosts', () => {
  expect(isWindowsConPtyAvailable()).toBe(true);
  expect(isWindowsConPtyAvailable()).toBe(true); // Cached probe.
  expect(canLoadWindowsConPty(process.platform, process.arch)).toBe(true);
});

windowsTest('Windows ConPTY rejects relative programs and working directories before creating handles', () => {
  const options = {cwd: tmpdir(), env: {}, cols: 80, rows: 24, onData() {}};
  expect(() => spawnWindowsConPty(['bun.exe'], options)).toThrow(WindowsConPtyError);
  expect(() => spawnWindowsConPty([process.execPath], {...options, cwd: 'relative'})).toThrow(WindowsConPtyError);
});

windowsTest(
  'Windows ConPTY gives the child a TTY, VT output, interactive input, resize and a clean exit',
  async () => {
    const script = `
      process.stdin.setRawMode?.(true);
      const size = () => {
        const fresh = process.stdout.getWindowSize?.();
        return (fresh?.[0] ?? process.stdout.columns) + 'x' + (fresh?.[1] ?? process.stdout.rows);
      };
      const tty = 'tty=' + process.stdout.isTTY + ':stdin=' + process.stdin.isTTY;
      process.stdout.write('READY:' + tty + ':' + size() + '\\n');
      process.stdout.on('resize', () => process.stdout.write('RESIZED:' + size() + '\\n'));
      let input = '';
      process.stdin.on('data', data => {
        input += String(data);
        if (input.includes('ping')) {
          input = input.replace('ping', '');
          process.stdout.write('PONG:' + size() + '\\n');
        }
        if (input.includes('quit')) process.exit(0);
      });`;
    const {child, raw, waitFor} = launch(script, 100, 30);
    let exited = false;
    try {
      expect(child.pid).toBeGreaterThan(0);
      expect(child.exitCode).toBeNull();
      expect(child.terminal.closed).toBe(false);
      await waitFor(/READY:tty=true:stdin=true:100x30/);
      expect(raw()).toContain('\x1b[');
      child.terminal.resize(80, 24);
      await waitFor(/RESIZED:80x24/);
      expect(child.terminal.write('ping\r')).toBe(5);
      const pong = await waitFor(/PONG:(\d+x\d+)/);
      expect(pong[1]).toBe('80x24');
      expect(child.terminal.write(new TextEncoder().encode('quit\r'))).toBe(5);
      expect(await within(child.exited, 15000, 'exit')).toBe(0);
      exited = true;
      expect(child.exitCode).toBe(0);
      expect(child.signalCode).toBeNull();
      expect(child.terminal.closed).toBe(true);
      expect(child.terminal.write('late')).toBe(0);
    } finally {
      if (!exited) child.kill();
    }
  },
  30000,
);

windowsTest(
  'Windows ConPTY reports a non-zero exit code',
  async () => {
    const {child} = launch('process.exit(7)');
    expect(await within(child.exited, 15000, 'exit')).toBe(7);
    expect(child.exitCode).toBe(7);
    expect(child.signalCode).toBeNull();
  },
  30000,
);

windowsTest(
  'Windows ConPTY kill() terminates the child and a detached grandchild without hanging',
  async () => {
    const script = `
      const {spawn} = require('node:child_process');
      const options = {detached: true, stdio: 'ignore'};
      const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], options);
      grandchild.unref();
      process.stdout.write('PIDS:' + process.pid + ':' + grandchild.pid + '\\n');
      setInterval(() => {}, 1000);`;
    const {child, waitFor} = launch(script);
    const pids: number[] = [];
    try {
      const match = await waitFor(/PIDS:(\d+):(\d+)/);
      pids.push(Number(match[1]), Number(match[2]));
      expect(pids[0]).toBe(child.pid);
      expect(alive(pids[1]!)).toBe(true);
      const started = performance.now();
      child.kill('SIGKILL');
      expect(child.terminal.closed).toBe(true);
      expect(child.terminal.write('ignored')).toBe(0);
      const code = await within(child.exited, 5000, 'exit after kill');
      expect(performance.now() - started).toBeLessThan(5000);
      expect(code).toBe(1);
      expect(child.exitCode).toBe(1);
      expect(child.signalCode).toBe('SIGKILL');
      expect(await waitDead(pids[0]!)).toBe(true);
      expect(await waitDead(pids[1]!)).toBe(true);
      child.kill(); // Idempotent after exit.
    } finally {
      child.kill();
      for (const pid of pids) {
        try {
          process.kill(pid);
        } catch {
          // Already gone.
        }
      }
    }
  },
  30000,
);

windowsTest(
  'Windows ConPTY terminal.close() ends the session and the process exits',
  async () => {
    const {child, waitFor} = launch(`process.stdout.write('UP\\n'); setInterval(() => {}, 1000);`);
    try {
      await waitFor(/UP/);
      child.terminal.close();
      child.terminal.close(); // Idempotent.
      expect(child.terminal.closed).toBe(true);
      await within(child.exited, 10000, 'exit after close');
      expect(await waitDead(child.pid)).toBe(true);
    } finally {
      child.kill();
    }
  },
  30000,
);
