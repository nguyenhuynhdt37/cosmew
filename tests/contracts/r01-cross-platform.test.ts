import {expect, spyOn, test} from 'bun:test';
import {verificationOraclePathSchema} from '@cosmew/contracts';
import {once} from 'node:events';
import {mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {Socket} from 'node:net';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {SessionGrants} from '@cosmew/security';
import {NativeCommandRuntime, ToolDispatcher, UnsupportedRuntime} from '@cosmew/tools';
import {computeWorkspaceGitDiff, WorkspaceRoot} from '@cosmew/workspace';
import {
  canInspectLocalListeners,
  inspectProc,
  linuxOwnedPids,
  matchingProcRows,
  ownedSocket,
  parseProcessEntry32W,
  parseProcStat,
  parseProcTcp,
  parseWindowsTcpTableV4,
  parseWindowsTcpTableV6,
  procSocketInode,
  windowsInspectorInvocation,
  windowsNativeOwnedPids,
  windowsOwnedPids,
  windowsSocketOwner,
} from '../../packages/tools/src/runtimes/verification-http-inspect';
import {observeLocalHttp} from '../../packages/tools/src/runtimes/verification-http';
import {isWorkspaceScoped, verificationCwd} from '../../packages/tools/src/handlers/verification-probes';
import {makeHarness} from '../fixtures/context-integrity';
import {sandboxConfig} from '../sandbox-config';
import {testSummary} from '../../packages/tools/src/exec/test-summary';

test.each([String.raw`src\cart.ts`, String.raw`.\tests\cart.test.ts`])('accepts relative oracle path %s', path => {
  expect(verificationOraclePathSchema.safeParse(path).success).toBe(true);
});

test.each([
  String.raw`C:\Windows\win.ini`,
  'C:/Windows/win.ini',
  'C:relative.ts',
  String.raw`\\server\share\a.ts`,
  String.raw`\Windows\win.ini`,
  String.raw`..\secret.ts`,
  String.raw`tests\..\secret.ts`,
  '/etc/passwd',
])('rejects unsafe oracle path %s', path => {
  expect(verificationOraclePathSchema.safeParse(path).success).toBe(false);
});

test.each(['bun.exe test', String.raw`C:\Users\dev\.bun\bin\bun.exe test`])(
  'reads Bun counts for %s without a runner banner',
  command => {
    expect(testSummary(' 2 pass\r\n 0 fail\r\n', command)).toEqual({runner: 'bun', passed: 2, failed: 0, skipped: 0});
  },
);

test('session diffs pass slash-separated paths to policy and filter protected resolved targets', () => {
  const root = mkdtempSync(join(tmpdir(), 'cosmew-r01-diff-'));
  try {
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'src', 'app.ts'), 'after\n');
    mkdirSync(join(root, '.cosmew'));
    writeFileSync(join(root, '.cosmew', 'state.json'), '{}');
    symlinkSync(join(root, '.cosmew'), join(root, 'alias'), 'junction');
    const checked: string[] = [];
    const report = computeWorkspaceGitDiff(root, {
      base: 'session',
      sessionFiles: [
        {path: 'src/app.ts', before: 'before\n'},
        {path: 'alias/state.json', before: null},
      ],
      canRead: path => {
        checked.push(path);
        return path === 'src/app.ts' || path === 'alias/state.json';
      },
    });
    expect(checked.some(path => path.includes('\\'))).toBe(false);
    expect(checked).not.toContain('.cosmew/state.json');
    expect(report.files.map(file => file.path)).toEqual(['src/app.ts']);
    expect(report.files[0]?.lines.map(line => line.content)).toEqual(['before', 'after']);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

const v4 = {host: '127.0.0.1', port: 8080} as const;
const v6 = {host: '::1', port: 8080} as const;
const procTcp = `  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 0100007F:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000 1000 0 101 1 0000000000000000 100 0 0 10 0
   1: 00000000:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000 1000 0 102 1 0000000000000000 100 0 0 10 0
   2: 0100007F:1F90 0100007F:C350 01 00000000:00000000 00:00000000 00000000 1000 0 103 1 0000000000000000 20 4 30 10 -1
   3: 0100007F:1F90 0100007F:C351 01 00000000:00000000 00:00000000 00000000 1000 0 104 1 0000000000000000 20 4 30 10 -1
   4: 0100007F:1F90 0200007F:C350 01 00000000:00000000 00:00000000 00000000 1000 0 105 1 0000000000000000 20 4 30 10 -1
   5: 0201A8C0:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000 1000 0 106 1 0000000000000000 100 0 0 10 0
   6: 0100007F:C350 0100007F:1F90 01 00000000:00000000 00:00000000 00000000 1000 0 107 1 0000000000000000 20 4 30 10 -1
   7: 0100007F:1F90 0100007F:C350 06 00000000:00000000 03:00000000 00000000 1000 0 108 3 0000000000000000`;
const procTcp6 = `  sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 00000000000000000000000001000000:1F90 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000 1000 0 201 1 0000000000000000
   1: 00000000000000000000000000000000:1F90 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000 1000 0 202 1 0000000000000000
   2: 0000000000000000FFFF00000100007F:1F90 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000 1000 0 203 1 0000000000000000
   3: 0000000000000000FFFF00000100007F:1F90 0000000000000000FFFF00000100007F:C350 01 00000000:00000000 00:00000000 00000000 1000 0 204 1 0000000000000000
   4: 00000000000000000000000001000000:1F90 00000000000000000000000001000000:C350 01 00000000:00000000 00:00000000 00000000 1000 0 205 1 0000000000000000`;

test('Linux socket rows decode kernel byte order and keep address families and peer tuples distinct', () => {
  const rows = parseProcTcp(procTcp + '\n' + procTcp6);
  const inodes = (endpoint: typeof v4 | typeof v6, clientPort?: number) =>
    matchingProcRows(rows, endpoint, clientPort).map(row => row.inode);
  expect(inodes(v4)).toEqual(['101', '102', '202', '203']);
  expect(inodes(v6)).toEqual(['201', '202']);
  expect(inodes(v4, 50000)).toEqual(['103', '204']);
  expect(inodes(v6, 50000)).toEqual(['205']);
  expect(inodes(v4, 50001)).toEqual(['104']);
  expect(inodes(v4, 50002)).toEqual([]);
  expect(procSocketInode('socket:[9876543210123]')).toBe('9876543210123');
  expect(procSocketInode('pipe:[101]')).toBeUndefined();
});

const stat = (pid: number, comm: string, ppid: number, pgid: number, start: string, state = 'S') =>
  `${pid} (${comm}) ${state} ${ppid} ${pgid} ${pgid} 0 -1 4194304 187 0 0 0 1 0 0 0 20 0 1 0 ${start} 9285632 1049`;
const rootStat = stat(40, 'bun (worker)', 1, 40, '900021');
const procStats = [
  rootStat,
  stat(41, 'process group', 1, 40, '900022'),
  stat(42, 'detached child) with spaces', 40, 42, '900023'),
  stat(43, 'grandchild', 42, 43, '900024'),
  stat(51, 'foreign', 1, 51, '900022'),
];

test('Linux socket ownership includes group members and detached descendants of a live root', () => {
  const processes = procStats.map(line => parseProcStat(line)!);
  expect(processes[0]).toEqual({pid: 40, ppid: 1, pgid: 40, start: '900021'});
  expect(processes[2]).toEqual({pid: 42, ppid: 40, pgid: 42, start: '900023'});
  expect([...linuxOwnedPids(processes, 40)].sort()).toEqual([40, 41, 42, 43]);
  expect(linuxOwnedPids(processes.slice(1), 40).size).toBe(0);
  expect(parseProcStat(stat(40, 'zombie', 1, 40, '900021', 'Z'))).toBeUndefined();
});

test.each([
  {pid: 41, fd: 'socket:[101]', endpoint: v4, clientPort: undefined, want: {pid: 41}},
  {pid: 40, fd: 'socket:[102]', endpoint: v4, clientPort: undefined, want: {pid: 40}},
  {pid: 42, fd: 'socket:[201]', endpoint: v6, clientPort: undefined, want: {pid: 42}},
  {pid: 40, fd: 'socket:[202]', endpoint: v6, clientPort: undefined, want: {pid: 40}},
  {pid: 40, fd: 'socket:[203]', endpoint: v4, clientPort: undefined, want: {pid: 40}},
  {pid: 43, fd: 'socket:[204]', endpoint: v4, clientPort: 50000, want: {pid: 43}},
  {pid: 43, fd: 'socket:[205]', endpoint: v6, clientPort: 50000, want: {pid: 43}},
  {pid: 43, fd: 'socket:[104]', endpoint: v4, clientPort: 50000, want: {}},
  {pid: 51, fd: 'socket:[101]', endpoint: v4, clientPort: undefined, want: {}},
  {pid: 40, fd: 'socket:[106]', endpoint: v4, clientPort: undefined, want: {}},
  {pid: 40, fd: 'socket:[102]', endpoint: v6, clientPort: undefined, want: {}},
  {pid: 40, fd: 'pipe:[101]', endpoint: v4, clientPort: undefined, want: {}},
])('Linux inspector ties $fd on PID $pid to an eligible socket', async ({pid, fd, endpoint, clientPort, want}) => {
  const files = new Map(procStats.map(line => [`/proc/${line.split(' ')[0]}/stat`, line]));
  files.set('/proc/net/tcp', procTcp);
  files.set('/proc/net/tcp6', procTcp6);
  const {listeners, ...inspected} = await inspectProc(40, endpoint, AbortSignal.timeout(1000), clientPort, {
    list: async path =>
      path === '/proc' ? ['net', '40', '41', '42', '43', '51'] : path === `/proc/${pid}/fd` ? ['8'] : [],
    read: async path => {
      const value = files.get(path);
      if (value === undefined) throw new Error('Unexpected proc file: ' + path);
      return value;
    },
    link: async path => {
      expect(path).toBe(`/proc/${pid}/fd/8`);
      return fd;
    },
  });
  expect(inspected).toEqual(want);
  if (clientPort === undefined) {
    expect(listeners?.rootStart).toBe('900021');
    expect(listeners?.rows.map(row => row.inode)).toEqual(
      endpoint.host === '127.0.0.1' ? ['101', '102', '202', '203'] : ['201', '202'],
    );
    expect([...listeners!.owners].map(([inode, owner]) => [inode, owner.pid])).toEqual(
      'pid' in want ? [[procSocketInode(fd)!, pid]] : [],
    );
  }
});

test('Linux inspector distinguishes inaccessible procfs from a dead task', async () => {
  const signal = AbortSignal.timeout(1000);
  const denied = Object.assign(new Error('Permission denied'), {code: 'EACCES'});
  const files = {
    list: async () => ['40'],
    read: async () => {
      throw denied;
    },
    link: async () => {
      throw denied;
    },
  };
  expect(await inspectProc(40, v4, signal, undefined, files)).toEqual({unavailable: true});
  expect(await inspectProc(40, v4, signal, undefined, {...files, list: async () => ['51']})).toEqual({});
  expect(
    await inspectProc(40, v4, signal, undefined, {
      ...files,
      read: async () => stat(40, 'dead', 1, 40, '100', 'Z'),
    }),
  ).toEqual({});
});

test.each([
  {scenario: 'replaced listener', connects: 1, bytes: ''},
  {scenario: 'shared port before connect', connects: 0, bytes: ''},
  {scenario: 'shared port after connect', connects: 1, bytes: ''},
  {scenario: 'foreign established peer', connects: 1, bytes: ''},
  {scenario: 'reused owner PID', connects: 1, bytes: ''},
  {scenario: 'reused task root PID', connects: 1, bytes: ''},
  {scenario: 'unreadable tcp6 table after connect', connects: 1, bytes: ''},
  {scenario: 'no pending connection', connects: 1, bytes: ''},
  {scenario: 'different pending client', connects: 1, bytes: ''},
  {scenario: 'same sole owned listener', connects: 1, bytes: 'G'},
])('Linux HTTP wake byte with $scenario', async ({scenario, connects, bytes}) => {
  const listener = procTcp.split('\n')[1]!;
  const wildcard6 = procTcp6.split('\n')[2]!;
  const established = procTcp.split('\n')[3]!;
  const pending = established.replace(' 01 ', ' 03 ').replace(/\b103\b/, '0');
  const abort = new AbortController();
  const finished = new Error('Socket fixture finished.');
  const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(1000)]);
  const socket = new Socket();
  Object.defineProperty(socket, 'localPort', {value: 50000});
  const write = spyOn(socket, 'write').mockReturnValue(true);
  let connections = 0;
  let listenReads = 0;
  let peerCheckAfterWrite: {host: string; port: number; clientPort: number} | undefined;
  const files = {
    list: async (path: string) =>
      path === '/proc' ? ['40', '41', '51'] : path === '/proc/41/fd' || path === '/proc/51/fd' ? ['8'] : [],
    read: async (path: string) => {
      const connected = connections > 0 && !socket.destroyed;
      switch (path) {
        case '/proc/40/stat':
          return connected && scenario === 'reused task root PID' ? stat(40, 'replacement', 1, 40, '900025') : rootStat;
        case '/proc/41/stat':
          return connected && scenario === 'reused owner PID'
            ? stat(41, 'replacement', 40, 40, '900050')
            : procStats[1]!;
        case '/proc/51/stat':
          return procStats[4]!;
        case '/proc/net/tcp':
          if (!connected && ++listenReads > 1) {
            abort.abort(finished);
            throw finished;
          }
          if (connected && scenario === 'replaced listener') return listener.replace(' 101 ', ' 301 ');
          if (scenario === 'shared port before connect') return listener + '\n' + listener.replace(' 101 ', ' 202 ');
          if (connected && scenario === 'foreign established peer') return listener + '\n' + established;
          if (connected && scenario !== 'no pending connection')
            return (
              listener + '\n' + (scenario === 'different pending client' ? pending.replace(':C350', ':C351') : pending)
            );
          return listener;
        case '/proc/net/tcp6':
          if (connected && scenario === 'unreadable tcp6 table after connect') {
            throw Object.assign(new Error('Permission denied'), {code: 'EACCES'});
          }
          return connected && scenario === 'shared port after connect' ? wildcard6 : '';
        default:
          throw new Error('Unexpected proc file: ' + path);
      }
    },
    link: async (path: string) =>
      path === '/proc/51/fd/8'
        ? scenario === 'foreign established peer'
          ? 'socket:[103]'
          : 'socket:[202]'
        : connections && scenario === 'replaced listener'
          ? 'socket:[301]'
          : 'socket:[101]',
  };
  const inspect: typeof inspectProc = (pid, endpoint, signal, clientPort) =>
    inspectProc(pid, endpoint, signal, clientPort, files);
  await expect(
    observeLocalHttp(
      new URL('http://127.0.0.1:8080/items'),
      'GET',
      undefined,
      () => ({cwd: '/fixture', processId: 40, startedAt: 1}),
      () => true,
      signal,
      {
        platform: 'linux',
        canInspectLocalListeners: () => true,
        inspectProc: inspect,
        ownedSocket: async (pid, endpoint, signal, clientPort) => {
          if (clientPort !== undefined && write.mock.calls.length) {
            peerCheckAfterWrite = {...endpoint, clientPort};
            abort.abort(finished);
            signal.throwIfAborted();
          }
          return (await inspect(pid, endpoint, signal, clientPort)).pid;
        },
        openSocket: async () => {
          connections++;
          return socket;
        },
      },
    ),
  ).rejects.toBe(finished);
  expect(write.mock.calls.map(([chunk]) => chunk).join('')).toBe(bytes);
  expect(connections).toBe(connects);
  expect(socket.destroyed).toBe(connects > 0);
  expect(peerCheckAfterWrite).toEqual(bytes ? {host: '127.0.0.1', port: 8080, clientPort: 50000} : undefined);
});

test('Linux listener capability requires both procfs TCP tables', () => {
  expect(canInspectLocalListeners({platform: 'linux', exists: path => path.startsWith('/proc/')})).toBe(true);
  expect(canInspectLocalListeners({platform: 'linux', exists: path => path === '/usr/bin/lsof'})).toBe(false);
  expect(canInspectLocalListeners({platform: 'linux', exists: path => path !== '/proc/net/tcp6'})).toBe(false);
  expect(canInspectLocalListeners({platform: 'linux', exists: () => false})).toBe(false);
  expect(canInspectLocalListeners({platform: 'darwin', exists: path => path === '/usr/sbin/lsof'})).toBe(true);
});

const systemRoot = String.raw`D:\Windows`;

test('Windows listener capability recognizes both native DLLs on supported architectures', () => {
  const exists = (path: string) =>
    path === `${systemRoot}\\System32\\iphlpapi.dll` || path === `${systemRoot}\\System32\\kernel32.dll`;
  const options = {platform: 'win32', env: {SystemRoot: systemRoot}, exists} as const;
  expect(canInspectLocalListeners({...options, arch: 'x64'})).toBe(true);
  expect(canInspectLocalListeners({...options, arch: 'arm64'})).toBe(true);
  expect(canInspectLocalListeners({...options, arch: 'ia32'})).toBe(false);
  expect(canInspectLocalListeners({...options, arch: 'x64', exists: path => path.endsWith('iphlpapi.dll')})).toBe(
    false,
  );
  expect(
    canInspectLocalListeners({...options, arch: 'x64', env: {SystemRoot: String.raw`..\Windows`}, exists: () => true}),
  ).toBe(false);
});

test('Windows native IPv4 TCP rows decode the state, network-order ports and owning PID', () => {
  const table = Buffer.from(
    [
      '03000000',
      '02000000 7f000001 1f900000 00000000 00000000 28000000',
      '05000000 7f000001 1f900000 7f000001 c3500000 2a000000',
      '0b000000 7f000001 1f900000 7f000001 c3510000 2b000000',
    ]
      .join('')
      .replaceAll(' ', ''),
    'hex',
  );
  expect(parseWindowsTcpTableV4(table)).toEqual([
    {state: 'LISTEN', pid: 40, local: {address: '127.0.0.1', port: 8080}, remote: {address: '0.0.0.0', port: 0}},
    {
      state: 'ESTABLISHED',
      pid: 42,
      local: {address: '127.0.0.1', port: 8080},
      remote: {address: '127.0.0.1', port: 50000},
    },
  ]);
  expect(parseWindowsTcpTableV4(table.subarray(0, -1))).toEqual([]);
});

test('Windows native IPv6 TCP rows decode loopback and mapped IPv4 without mixing scope IDs and ports', () => {
  const loopback = '00000000000000000000000000000001';
  const wildcard = '00000000000000000000000000000000';
  const mapped = '00000000000000000000ffff7f000001';
  const table = Buffer.from(
    [
      '02000000',
      `${loopback} 00000000 1f900000 ${wildcard} 00000000 00000000 02000000 28000000`,
      `${mapped} 00000000 1f900000 ${mapped} 00000000 c3500000 05000000 2a000000`,
    ]
      .join('')
      .replaceAll(' ', ''),
    'hex',
  );
  expect(parseWindowsTcpTableV6(table)).toEqual([
    {state: 'LISTEN', pid: 40, local: {address: '::1', port: 8080}, remote: {address: '::', port: 0}},
    {
      state: 'ESTABLISHED',
      pid: 42,
      local: {address: '127.0.0.1', port: 8080},
      remote: {address: '127.0.0.1', port: 50000},
    },
  ]);
  expect(parseWindowsTcpTableV6(table.subarray(0, 3))).toEqual([]);
});

test('Windows native PROCESSENTRY32W uses the 568-byte 64-bit layout', () => {
  const entry = Buffer.alloc(568, 0xcc);
  entry.writeUInt32LE(568, 0);
  entry.writeUInt32LE(42, 8);
  entry.writeUInt32LE(40, 32);
  expect(parseProcessEntry32W(entry)).toEqual({pid: 42, ppid: 40});
  expect(parseProcessEntry32W(entry.subarray(0, 567))).toBeUndefined();
  entry.writeUInt32LE(556, 0);
  expect(parseProcessEntry32W(entry)).toBeUndefined();
});

test('Windows native ownership rejects older children of recycled PIDs and their subtrees', () => {
  const created = 134300000000000000n;
  const processes = [
    {pid: 43, ppid: 42, created: created + 2n},
    {pid: 40, ppid: 8, created},
    {pid: 42, ppid: 40, created: created + 1n},
    {pid: 50, ppid: 8, created: created + 1n},
    {pid: 51, ppid: 40, created: created - 1n},
    {pid: 52, ppid: 51, created: created + 3n},
    {pid: 53, ppid: 42, created},
  ];
  expect([...windowsNativeOwnedPids(processes, 40)]).toEqual([40, 42, 43]);
  expect(
    windowsNativeOwnedPids(
      processes.filter(row => row.pid !== 40),
      40,
    ).size,
  ).toBe(0);
});

test.skipIf(process.platform !== 'win32')(
  'Windows finds a real child Bun server and rejects a foreign server',
  async () => {
    const child = Bun.spawn(
      [
        process.execPath,
        '-e',
        `
    const server = Bun.serve({hostname: '127.0.0.1', port: 0, fetch: () => new Response('child')});
    console.log(server.port);
  `,
      ],
      {stdout: 'pipe', stderr: 'inherit', timeout: 8000},
    );
    const host = '127.0.0.1';
    const signal = AbortSignal.timeout(7000);
    try {
      let output = '';
      for await (const chunk of child.stdout) {
        output += Buffer.from(chunk).toString('utf8');
        if (output.includes('\n')) break;
      }
      const childPort = Number(output.trim());
      expect(childPort).toBeGreaterThan(0);
      const foreign = Bun.serve({hostname: host, port: 0, fetch: () => new Response('foreign')});
      try {
        const foreignPort = foreign.port;
        if (!foreignPort) throw new Error('Foreign server did not bind a port.');
        for (const [port, pid] of [
          [childPort, child.pid],
          [foreignPort, undefined],
        ] as const) {
          const endpoint = {host, port} as const;
          expect(await ownedSocket(child.pid, endpoint, signal)).toBe(pid);
          const socket = new Socket();
          try {
            const connected = once(socket, 'connect', {signal});
            socket.connect(port, host);
            await connected;
            const clientPort = socket.localPort;
            if (!clientPort) throw new Error('Client socket did not bind a port.');
            const serverPid = pid ?? process.pid;
            let established = await ownedSocket(serverPid, endpoint, signal, clientPort);
            for (let attempt = 1; attempt < 4 && established === undefined; attempt++) {
              await Bun.sleep(25);
              established = await ownedSocket(serverPid, endpoint, signal, clientPort);
            }
            expect(established).toBe(serverPid);
            if (pid === undefined) expect(await ownedSocket(child.pid, endpoint, signal, clientPort)).toBeUndefined();
          } finally {
            socket.destroy();
          }
        }
      } finally {
        foreign.stop(true);
      }
    } finally {
      child.kill();
      await child.exited;
    }
  },
  10000,
);

test('Windows inspector invokes a fixed PowerShell script with a clean validated environment', () => {
  const invocation = windowsInspectorInvocation(40, v4, 50000, {
    SystemRoot: systemRoot,
    PATH: 'repo',
    API_KEY: 'secret',
  });
  expect(invocation?.file).toBe(String.raw`D:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`);
  expect(invocation?.cwd).toBe(String.raw`D:\Windows\System32`);
  expect(invocation?.args.slice(0, 3)).toEqual(['-NoProfile', '-NonInteractive', '-Command']);
  expect(invocation?.args).toHaveLength(4);
  expect(invocation?.args[3]).toContain('[System.Globalization.CultureInfo]::InvariantCulture');
  expect(invocation?.args).toEqual(windowsInspectorInvocation(8, v6, undefined, {SystemRoot: systemRoot})?.args);
  expect(invocation?.env).toEqual({
    SystemRoot: systemRoot,
    WINDIR: systemRoot,
    SystemDrive: 'D:',
    ComSpec: String.raw`D:\Windows\System32\cmd.exe`,
    PATH: String.raw`D:\Windows\System32;D:\Windows\System32\Wbem;D:\Windows\System32\WindowsPowerShell\v1.0`,
    COSMEW_INSPECT_ROOT_PID: '40',
    COSMEW_INSPECT_PORT: '8080',
    COSMEW_INSPECT_CLIENT_PORT: '50000',
    COSMEW_INSPECT_HOST: '127.0.0.1',
  });
  expect(windowsInspectorInvocation(0, v4)).toBeUndefined();
  expect(windowsInspectorInvocation(40, {...v4, port: 8080.25})).toBeUndefined();
  expect(windowsInspectorInvocation(40, v4, 65536)).toBeUndefined();
  expect(windowsInspectorInvocation(40, {...v4, host: '127.0.0.1; dir' as typeof v4.host})).toBeUndefined();
  expect(windowsInspectorInvocation(40, v4, undefined, {SystemRoot: String.raw`..\Windows`})).toBeUndefined();
  const temp = windowsInspectorInvocation(40, v4, undefined, {
    SystemRoot: systemRoot,
    TEMP: String.raw`D:\Host Temp`,
    TMP: String.raw`..\Project Temp`,
  });
  expect(temp?.env.TEMP).toBe(String.raw`D:\Host Temp`);
  expect(temp?.env.TMP).toBeUndefined();
  expect(
    canInspectLocalListeners({
      platform: 'win32',
      env: {SystemRoot: systemRoot},
      exists: path => path === invocation?.file,
    }),
  ).toBe(true);
});

const windowsProcesses = [
  {ProcessId: 43, ParentProcessId: 42, Created: '2026-12-01T01:00:03.0000000Z'},
  {ProcessId: 40, ParentProcessId: 8, Created: '2026-12-01T01:00:01.0000000Z'},
  {ProcessId: 42, ParentProcessId: 40, Created: '2026-12-01T01:00:02.0000000Z'},
  {ProcessId: 50, ParentProcessId: 8, Created: '2026-12-01T01:00:02.0000000Z'},
  {ProcessId: 51, ParentProcessId: 40, Created: '2026-12-01T01:00:00.0000000Z'},
];

test('Windows traverses process ancestry and rejects children of a recycled or absent parent PID', () => {
  expect([...windowsOwnedPids(windowsProcesses, 40)]).toEqual([40, 42, 43]);
  expect([...windowsOwnedPids(windowsProcesses[1], 40)]).toEqual([40]);
  expect(
    windowsOwnedPids(
      windowsProcesses.filter(row => row.ProcessId !== 40),
      40,
    ).size,
  ).toBe(0);
});

const windowsTCP = (
  LocalAddress: string,
  RemoteAddress: string,
  RemotePort: number,
  State: string,
  OwningProcess = 43,
) => ({LocalAddress, LocalPort: 8080, RemoteAddress, RemotePort, State, OwningProcess});

test.each([
  {family: 'IPv4', row: windowsTCP('127.0.0.1', '0.0.0.0', 0, 'Listen'), endpoint: v4, want: 43},
  {family: 'IPv4 wildcard', row: windowsTCP('0.0.0.0', '0.0.0.0', 0, 'Listen'), endpoint: v4, want: 43},
  {family: 'IPv6', row: windowsTCP('::1', '::', 0, 'Listen'), endpoint: v6, want: 43},
  {family: 'IPv6 wildcard', row: windowsTCP('::', '::', 0, 'Listen'), endpoint: v6, want: 43},
  {family: 'mapped', row: windowsTCP('::FFFF:127.0.0.1', '::', 0, 'Listen'), endpoint: v4, want: 43},
  {family: 'other loopback', row: windowsTCP('127.0.0.2', '0.0.0.0', 0, 'Listen'), endpoint: v4, want: undefined},
  {family: 'non-loopback', row: windowsTCP('192.168.1.2', '0.0.0.0', 0, 'Listen'), endpoint: v4, want: undefined},
  {family: 'wrong family', row: windowsTCP('::1', '::', 0, 'Listen'), endpoint: v4, want: undefined},
  {family: 'foreign PID', row: windowsTCP('127.0.0.1', '0.0.0.0', 0, 'Listen', 50), endpoint: v4, want: undefined},
])('Get-NetTCPConnection LISTEN checks $family', ({row, endpoint, want}) => {
  expect(windowsSocketOwner({processes: windowsProcesses, connections: row}, 40, endpoint)).toBe(want);
});

test('Get-NetTCPConnection requires the exact accepted endpoints and an owned PID', () => {
  const connections = [
    windowsTCP('::1', '::1', 50000, 'Established', 42),
    windowsTCP('127.0.0.1', '127.0.0.2', 50000, 'Established'),
    windowsTCP('127.0.0.1', '127.0.0.1', 50000, 'Established', 50),
    windowsTCP('::ffff:7f00:1', '::FFFF:127.0.0.1', 50000, 'Established'),
    windowsTCP('127.0.0.1', '127.0.0.1', 50001, 'TimeWait'),
  ];
  const payload = {processes: windowsProcesses, connections};
  expect(windowsSocketOwner(payload, 40, v4, 50000)).toBe(43);
  expect(windowsSocketOwner(payload, 40, v6, 50000)).toBe(42);
  expect(windowsSocketOwner(payload, 40, v4, 50001)).toBeUndefined();
  expect(windowsSocketOwner(payload, 40, v4)).toBeUndefined();
  expect(windowsSocketOwner({...payload, processes: windowsProcesses.slice(2)}, 40, v4, 50000)).toBeUndefined();
});

test('netstat fallback uses the same tuple, family and owning-PID constraints', () => {
  const text = `Active Connections\r
  Proto  Local Address          Foreign Address        State           PID\r
  TCP    127.0.0.1:8080         0.0.0.0:0              LISTENING       50\r
  TCP    0.0.0.0:8080           0.0.0.0:0              LISTENING       42\r
  TCP    127.0.0.1:8080         127.0.0.1:50000        ESTABLISHED     50\r
  TCP    127.0.0.1:8080         127.0.0.2:50001        ESTABLISHED     42\r
  TCP    192.168.0.2:8080       192.168.0.3:50001      ESTABLISHED     42\r
  TCPv6  [::1]:8080             [::]:0                 LISTENING       43\r
  TCP    [::1]:8080             [::1]:50000            ESTABLISHED     42\r
  TCPv6  [::ffff:127.0.0.1]:8080 [::ffff:7f00:1]:50002  ESTABLISHED     43\r
  TCP    [fe80::1%3]:8080       [::]:0                 LISTENING       42`;
  const payload = {processes: windowsProcesses, netstat: text.split('\n')};
  expect(windowsSocketOwner(payload, 40, v4)).toBe(42);
  expect(windowsSocketOwner(payload, 40, v6)).toBe(43);
  expect(windowsSocketOwner(payload, 40, v6, 50000)).toBe(42);
  expect(windowsSocketOwner(payload, 40, v4, 50002)).toBe(43);
  expect(windowsSocketOwner(payload, 40, v4, 50000)).toBeUndefined();
  expect(windowsSocketOwner(payload, 40, v4, 50001)).toBeUndefined();
  expect(windowsSocketOwner({...payload, connections: null}, 40, v4)).toBeUndefined();
});

test('probe cwd recognizes Windows workspace paths and rejects escapes', () => {
  expect(verificationCwd(String.raw`sub\nested`, 'win32')).toBe('sub/nested');
  expect(verificationCwd('.\\', 'win32')).toBe('.');
  expect(verificationCwd('.\\', 'linux')).toBe('.\\');
  expect(isWorkspaceScoped(String.raw`sub\nested`)).toBe(true);
  expect(isWorkspaceScoped(String.raw`..\outside`)).toBe(false);
  expect(isWorkspaceScoped(String.raw`foo\..\..\outside`)).toBe(false);
  expect(isWorkspaceScoped(String.raw`C:\outside`)).toBe(false);
  expect(isWorkspaceScoped(String.raw`\\server\share`)).toBe(false);
});

const testCode = 'import {test, expect} from "bun:test"; test("cart", () => expect(1).toBe(1));';
const done = {text: 'Done.'};

async function inWorkspace(run: (h: ReturnType<typeof makeHarness>) => Promise<void>, hostPath?: string) {
  const root = mkdtempSync(join(tmpdir(), 'cosmew-r01-platform-'));
  let runtime: NativeCommandRuntime | undefined;
  const h = makeHarness(root, {
    tools: ['read', 'edit', 'write', 'exec_command'],
    verification: {mode: 'strict', budget: {maxSteps: 0}},
    commandRuntime: workspace => (runtime = new NativeCommandRuntime({workspaceRoot: workspace, hostPath})),
  });
  try {
    mkdirSync(join(h.workspace, 'tests'));
    mkdirSync(join(h.workspace, 'src'));
    writeFileSync(join(h.workspace, 'tests/cart.test.ts'), testCode);
    writeFileSync(join(h.workspace, 'package.json'), '{"scripts":{"test":"bun test"}}');
    await run(h);
  } finally {
    h.close();
    await runtime?.shutdown();
    rmSync(root, {recursive: true, force: true});
  }
}

test.each([
  [String.raw`bun test tests\cart.test.ts`, 'bun test tests/cart.test.ts', 'tests/cart.test.ts'],
  [String.raw`bun.exe test .\tests\cart.test.ts`, 'bun.exe test tests/cart.test.ts', 'tests/cart.test.ts'],
  ['node.exe --test', 'node.exe --test', undefined],
  [String.raw`node.exe --test tests\cart.test.ts`, 'node.exe --test tests/cart.test.ts', 'tests/cart.test.ts'],
  ['python.exe -m pytest', 'python.exe -m pytest', undefined],
  ['npm.cmd run test', 'npm.cmd run test', 'package.json'],
] as const)('recognizes %s and pins only the canonical oracle arguments', async (userCommand, command, oracle) => {
  await inWorkspace(async h => {
    await h.send('Run `' + userCommand + '`.', [done]);
    const criterion = h.verification()?.criteria[0];
    expect(criterion?.commands).toEqual([command]);
    expect(criterion?.oracles).toEqual(oracle ? [expect.objectContaining({path: oracle, status: 'pinned'})] : []);
  });
});

test.each([
  String.raw`bun.exe test tests\cart.test.ts; echo ok`,
  String.raw`bun.exe test tests\cart.test.ts & echo ok`,
  String.raw`bun.exe test tests\cart.test.ts$(whoami)`,
  String.raw`bun.exe test tests\..\cart.test.ts`,
  String.raw`bun.exe test .\-args.ts`,
  String.raw`bun.exe test --reporter=foo`,
])('does not turn shell composition, traversal or an option into a runner criterion (%s)', async command => {
  await inWorkspace(async h => {
    await h.send('Run `' + command + '`.', [done]);
    expect(h.verification()?.criteria[0]?.commands).toBeUndefined();
  });
});

test('Windows-style user paths authorize only the requested test edit and match fresh command evidence', async () => {
  await inWorkspace(async h => {
    const path = 'tests/cart.test.ts';
    await h.send(String.raw`Update .\tests\cart.test.ts and run bun test tests\cart.test.ts.`, [
      {id: 'read-cart', name: 'read', input: {path}},
      {id: 'edit-cart', name: 'edit', input: {path, old_string: '"cart"', new_string: '"updated cart"'}},
      {id: 'bun-check', name: 'exec_command', input: {cmd: 'bun test tests/cart.test.ts'}},
      done,
    ]);
    expect(h.verification()).toMatchObject({
      status: 'pass',
      criteria: [{writePath: path, oracles: [{path, status: 'authorized_edit'}]}],
    });
  });
});

test('Windows-style user paths cannot authorize an edit to a different oracle', async () => {
  await inWorkspace(async h => {
    const path = 'tests/cart.test.ts';
    await h.send(String.raw`Fix src\cart.ts and run bun test .\tests\cart.test.ts.`, [
      {id: 'write-cart', name: 'write', input: {path: 'src/cart.ts', content: 'export const cart = 1;'}},
      {id: 'read-test', name: 'read', input: {path}},
      {id: 'edit-test', name: 'edit', input: {path, old_string: '"cart"', new_string: '"changed oracle"'}},
      {id: 'bun-check', name: 'exec_command', input: {cmd: 'bun test tests/cart.test.ts'}},
      done,
    ]);
    expect(h.verification()).toMatchObject({
      status: 'unknown',
      criteria: [{writePath: 'src/cart.ts', oracles: [{path, status: 'modified'}]}],
    });
  });
});

test.skipIf(process.platform !== 'win32')(
  'executes an actual Bun test with an unquoted Windows path',
  async () => {
    const system = process.env.SystemRoot || process.env.SYSTEMROOT || 'C:\\Windows';
    const nativePath = [dirname(process.execPath), join(system, 'System32', 'WindowsPowerShell', 'v1.0')].join(';');
    await inWorkspace(async h => {
      const cmd = String.raw`bun.exe test .\tests\cart.test.ts`;
      await h.send('Run `' + cmd + '`.', [{id: 'bun-check', name: 'exec_command', input: {cmd}}, done]);
      expect(h.verification()).toMatchObject({
        status: 'pass',
        criteria: [{oracles: [{path: 'tests/cart.test.ts', status: 'pinned'}]}],
      });
    }, nativePath);
  },
  12000,
);

async function terminalUnsupported(simulateAllocationFailure: boolean) {
  const root = mkdtempSync(join(tmpdir(), 'cosmew-r01-terminal-'));
  const native = new NativeCommandRuntime({workspaceRoot: root});
  const dispatcher = new ToolDispatcher({
    workspace: new WorkspaceRoot(root),
    commands: simulateAllocationFailure ? native : new UnsupportedRuntime('No native PTY'),
    sandbox: () => sandboxConfig({enabled: false}),
    grants: new SessionGrants(),
    approve: async () => 'once',
    redact: text => text,
  });
  const spawn = simulateAllocationFailure
    ? spyOn(Bun, 'spawn').mockImplementation(() => {
        throw new TypeError('PTY allocation unavailable');
      })
    : undefined;
  try {
    const terminal = dispatcher.verificationProbes().some(tool => tool.name === 'verify_terminal');
    expect(terminal).toBe(simulateAllocationFailure);
    const result = await dispatcher.invoke(
      {
        id: 'terminal',
        name: 'verify_terminal',
        input: {cmd: 'bun --version', assertions: [{kind: 'text_present', text: 'version'}]},
      },
      undefined,
      undefined,
      undefined,
      {propose: async () => false},
    );
    expect(result).toMatchObject({status: 'error', code: 'UNSUPPORTED'});
    expect(result.sessionId).toBeUndefined();
    expect(native.backgroundTasks()).toEqual([]);
    if (spawn) expect(spawn).toHaveBeenCalledTimes(1);
  } finally {
    spawn?.mockRestore();
    await native.shutdown();
    rmSync(root, {recursive: true, force: true});
  }
}

test('verify_terminal is unavailable when the runtime reports no PTY', () => terminalUnsupported(false));
test.skipIf(process.platform === 'win32')('native spawn allocation failure returns UNSUPPORTED without a session', () =>
  terminalUnsupported(true),
);
