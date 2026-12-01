import {dlopen} from 'bun:ffi';
import {execFile} from 'node:child_process';
import {existsSync} from 'node:fs';
import {readdir, readFile, readlink} from 'node:fs/promises';
import {isIP} from 'node:net';
import {win32} from 'node:path';
import {promisify} from 'node:util';

export type Endpoint = {host: '127.0.0.1' | '::1'; port: number};
type ProcessEntry = {pid: number; ppid: number};
type TcpRow = {local: EndpointAddress; remote: EndpointAddress; state: 'LISTEN' | 'ESTABLISHED'};
type EndpointAddress = {address: string; port: number};
type LinuxProcess = ProcessEntry & {pgid: number; start: string};
type ProcRow = Omit<TcpRow, 'state'> & {state: TcpRow['state'] | 'SYN_RECV'; inode?: string};
type WindowsRow = TcpRow & {pid: number};
type WindowsProcess = ProcessEntry & {created: bigint};

const exec = promisify(execFile);
const MAX_WINDOWS_OUTPUT = 4 * 1024 * 1024;
const WINDOWS_TCP_DLL = 'iphlpapi.dll';
const WINDOWS_PROCESS_DLL = 'kernel32.dll';
const LSOF_PATHS = ['/usr/sbin/lsof', '/usr/bin/lsof'];

type InspectorOptions = {
  platform?: NodeJS.Platform;
  arch?: NodeJS.Architecture;
  env?: NodeJS.ProcessEnv;
  exists?: (path: string) => boolean;
};

export function canInspectLocalListeners({
  platform = process.platform,
  arch = process.arch,
  env = process.env,
  exists = existsSync,
}: InspectorOptions = {}): boolean {
  if (platform === 'win32') {
    const system = windowsSystemDirectory(env);
    return (
      !!system &&
      (((arch === 'x64' || arch === 'arm64') &&
        exists(win32.join(system, WINDOWS_TCP_DLL)) &&
        exists(win32.join(system, WINDOWS_PROCESS_DLL))) ||
        exists(win32.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe')))
    );
  }
  if (platform === 'linux') return ['/proc/self/stat', '/proc/net/tcp', '/proc/net/tcp6'].every(exists);
  return platform === 'darwin' && LSOF_PATHS.some(exists);
}

function validPid(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 0xffffffff;
}

function validPort(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 65535;
}

function matchesSocket(
  row: ProcRow,
  endpoint: Endpoint,
  clientPort?: number,
  state: ProcRow['state'] = 'ESTABLISHED',
): boolean {
  if (row.local.port !== endpoint.port) return false;
  if (clientPort !== undefined)
    return (
      row.state === state &&
      row.local.address === endpoint.host &&
      row.remote.address === endpoint.host &&
      row.remote.port === clientPort
    );
  return (
    row.state === 'LISTEN' &&
    (row.local.address === endpoint.host ||
      (endpoint.host === '127.0.0.1' && row.local.address === '0.0.0.0') ||
      // An IPv6 wildcard may be dual-stack. The accepted peer must still match exactly.
      row.local.address === '::')
  );
}

function normalizeAddress(address: string): string | undefined {
  const family = isIP(address);
  if (family === 4) return address;
  if (family !== 6 || address.includes('%')) return;
  const canonical = new URL(`http://[${address}]/`).hostname.slice(1, -1);
  return canonical === '::ffff:7f00:1' ? '127.0.0.1' : canonical;
}

function ownedProcessTree<T extends ProcessEntry>(
  entries: readonly T[],
  rootPid: number,
  isChild: (parent: T, child: T) => boolean,
): Set<number> {
  const root = entries.find(process => process.pid === rootPid);
  const owned = new Set<number>();
  if (!root) return owned;
  const children = new Map<number, T[]>();
  for (const entry of entries) {
    const siblings = children.get(entry.ppid) ?? [];
    siblings.push(entry);
    children.set(entry.ppid, siblings);
  }
  const queue = [root];
  owned.add(rootPid);
  for (const parent of queue)
    for (const child of children.get(parent.pid) ?? []) {
      if (owned.has(child.pid) || !isChild(parent, child)) continue;
      owned.add(child.pid);
      queue.push(child);
    }
  return owned;
}

export function parseProcStat(text: string): LinuxProcess | undefined {
  const open = text.indexOf(' (');
  const close = text.lastIndexOf(')');
  if (open < 1 || close <= open || text[close + 1] !== ' ') return;
  const pid = Number(text.slice(0, open));
  const fields = text
    .slice(close + 2)
    .trim()
    .split(/\s+/);
  const [state, parent, group] = fields;
  const start = fields[19]; // /proc/<pid>/stat field 22
  const ppid = Number(parent);
  const pgid = Number(group);
  if (
    validPid(pid) &&
    (ppid === 0 || validPid(ppid)) &&
    validPid(pgid) &&
    /^[A-Za-z]$/.test(state ?? '') &&
    !/^[ZXx]$/.test(state!) &&
    start &&
    /^\d+$/.test(start)
  )
    return {pid, ppid, pgid, start};
}

export function linuxOwnedPids(entries: readonly LinuxProcess[], rootPid: number): Set<number> {
  const owned = ownedProcessTree(entries, rootPid, (parent, child) => BigInt(child.start) >= BigInt(parent.start));
  if (owned.size) for (const entry of entries) if (entry.pgid === rootPid) owned.add(entry.pid);
  return owned;
}

function procAddress(hex: string): EndpointAddress | undefined {
  const match = /^([a-f\d]{8}|[a-f\d]{32}):([a-f\d]{4})$/i.exec(hex);
  if (!match) return;
  const bytes = Buffer.from(match[1]!, 'hex').swap32();
  const address =
    bytes.length === 4
      ? [...bytes].join('.')
      : Array.from({length: 8}, (_, i) => bytes.readUInt16BE(i * 2).toString(16)).join(':');
  const canonical = normalizeAddress(address)!;
  return {address: canonical === '::ffff:0:0' ? '0.0.0.0' : canonical, port: Number.parseInt(match[2]!, 16)};
}

export function parseProcTcp(text: string): ProcRow[] {
  const rows: ProcRow[] = [];
  for (const line of text.split('\n')) {
    const [, localHex, remoteHex, stateHex, , , , , , inode] = line.trim().split(/\s+/);
    const state =
      stateHex === '0A' ? 'LISTEN' : stateHex === '01' ? 'ESTABLISHED' : stateHex === '03' ? 'SYN_RECV' : undefined;
    if (!state || !localHex || !remoteHex) continue;
    const local = procAddress(localHex);
    const remote = procAddress(remoteHex);
    const socketInode = inode && /^[1-9]\d*$/.test(inode) ? inode : undefined;
    // A row without a file descriptor still provides evidence about the socket's state.
    if (local && remote) rows.push({local, remote, state, inode: socketInode});
  }
  return rows;
}

export function procSocketInode(link: string): string | undefined {
  return /^socket:\[([1-9]\d*)\]$/.exec(link)?.[1];
}

export function matchingProcRows(rows: readonly ProcRow[], endpoint: Endpoint, clientPort?: number): ProcRow[] {
  return rows.filter(row => matchesSocket(row, endpoint, clientPort));
}

type ProcListeners = {
  rootStart: string;
  rows: readonly ProcRow[];
  owners: ReadonlyMap<string, LinuxProcess>;
  establishedPorts: ReadonlySet<number>;
  synRecvPorts: ReadonlySet<number>;
};
type ProcInspection = {pid?: number; unavailable?: true; listeners?: ProcListeners};

function errorCode(error: unknown): unknown {
  return error instanceof Error ? Reflect.get(error, 'code') : undefined;
}

const disappeared = (error: unknown) => ['ENOENT', 'ESRCH'].includes(String(errorCode(error)));

type ProcFiles = {
  list: (path: string) => Promise<string[]>;
  read: (path: string, signal: AbortSignal) => Promise<string>;
  link: (path: string) => Promise<string>;
};

const procFiles: ProcFiles = {
  list: path => readdir(path),
  read: (path, signal) => readFile(path, {encoding: 'utf8', signal}),
  link: readlink,
};

export async function inspectProc(
  rootPid: number,
  endpoint: Endpoint,
  signal: AbortSignal,
  clientPort?: number,
  files: ProcFiles = procFiles,
): Promise<ProcInspection> {
  const stat = async (pid: number) => parseProcStat(await files.read(`/proc/${pid}/stat`, signal));
  try {
    const ids = await files.list('/proc');
    if (!ids.includes(String(rootPid))) return {};
    const root = await stat(rootPid);
    if (!root || root.pid !== rootPid) return {};
    const table = (family: 'tcp' | 'tcp6') => files.read(`/proc/net/${family}`, signal);
    const tcp = await table('tcp');
    const tcp6 = await table('tcp6').catch(error => {
      if (clientPort !== undefined && disappeared(error) && endpoint.host === '127.0.0.1') return '';
      throw error;
    });
    const sockets = parseProcTcp(tcp + '\n' + tcp6);
    const rows = matchingProcRows(sockets, endpoint, clientPort);
    const inodes = new Set(rows.flatMap(row => (row.inode ? [row.inode] : [])));
    const owners = new Map<string, LinuxProcess>();
    const result: ProcInspection = {};
    if (clientPort === undefined) {
      const establishedPorts = new Set(
        sockets.flatMap(row => (matchesSocket(row, endpoint, row.remote.port) ? [row.remote.port] : [])),
      );
      const synRecvPorts = new Set(
        sockets.flatMap(row => (matchesSocket(row, endpoint, row.remote.port, 'SYN_RECV') ? [row.remote.port] : [])),
      );
      result.listeners = {rootStart: root.start, rows, owners, establishedPorts, synRecvPorts};
    }
    if (!inodes.size) return result;
    const processes = [root];
    let unreadable = false;
    for (const id of ids) {
      signal.throwIfAborted();
      const pid = Number(id);
      if (!/^\d+$/.test(id) || !validPid(pid) || pid === rootPid) continue;
      const entry = await stat(pid).catch(error => {
        signal.throwIfAborted();
        // An inaccessible foreign process cannot hide a positively identified owner.
        if (!disappeared(error)) unreadable = true;
      });
      if (entry && entry.pid === pid) processes.push(entry);
    }
    const owned = linuxOwnedPids(processes, rootPid);
    for (const entry of processes) {
      if (!owned.has(entry.pid)) continue;
      const directory = `/proc/${entry.pid}/fd`;
      try {
        for (const fd of await files.list(directory)) {
          signal.throwIfAborted();
          const link = await files.link(`${directory}/${fd}`).catch(error => {
            if (!disappeared(error)) throw error;
          });
          const inode = link && procSocketInode(link);
          if (
            inode &&
            inodes.has(inode) &&
            !owners.has(inode) &&
            (await stat(entry.pid))?.start === entry.start &&
            (await stat(rootPid))?.start === root.start
          ) {
            result.pid ??= entry.pid;
            if (!result.listeners) return result;
            owners.set(inode, entry);
            if (owners.size === inodes.size) return result;
          }
        }
      } catch (error) {
        signal.throwIfAborted();
        if (!disappeared(error)) unreadable = true;
      }
    }
    if (!result.pid && unreadable) result.unavailable = true;
    return result;
  } catch (error) {
    signal.throwIfAborted();
    // A vanished task is a negative result. Failure to read procfs may use lsof.
    if (disappeared(error) && processIsAlive(rootPid) === false) return {};
    return {unavailable: true};
  }
}

function processIsAlive(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

function windowsLocalPath(value?: string): string | undefined {
  const root = value?.replace(/[\\/]+$/, '');
  // Require a local drive and ordinary components. Never resolve this executable through PATH or cwd.
  if (
    !root ||
    !/^[A-Za-z]:[\\/](?:[^\\/:*?"<>|\x00-\x1f]+[\\/])*[^\\/:*?"<>|\x00-\x1f]+$/.test(root) ||
    root
      .split(/[\\/]/)
      .slice(1)
      .some(part => /[ .]$/.test(part))
  )
    return;
  return win32.normalize(root);
}

function windowsSystemDirectory(env: NodeJS.ProcessEnv): string | undefined {
  const root = windowsLocalPath(env.SystemRoot || env.SYSTEMROOT || 'C:\\Windows');
  return root && win32.join(root, 'System32');
}

const windowsTcpSymbols = {
  GetExtendedTcpTable: {args: ['buffer', 'buffer', 'i32', 'u32', 'i32', 'u32'], returns: 'u32'},
} as const;

const windowsProcessSymbols = {
  CreateToolhelp32Snapshot: {args: ['u32', 'u32'], returns: 'u64'},
  Process32FirstW: {args: ['u64', 'buffer'], returns: 'i32'},
  Process32NextW: {args: ['u64', 'buffer'], returns: 'i32'},
  OpenProcess: {args: ['u32', 'i32', 'u32'], returns: 'u64'},
  GetProcessTimes: {args: ['u64', 'buffer', 'buffer', 'buffer', 'buffer'], returns: 'i32'},
  CloseHandle: {args: ['u64'], returns: 'i32'},
} as const;

function loadWindowsNativeInspector() {
  if (process.arch !== 'x64' && process.arch !== 'arm64') return null;
  const system = windowsSystemDirectory(process.env);
  if (!system) return null;
  try {
    const tcp = dlopen(win32.join(system, WINDOWS_TCP_DLL), windowsTcpSymbols);
    try {
      return {tcp, processes: dlopen(win32.join(system, WINDOWS_PROCESS_DLL), windowsProcessSymbols)};
    } catch {
      tcp.close();
      return null;
    }
  } catch {
    return null;
  }
}

type WindowsNativeInspector = NonNullable<ReturnType<typeof loadWindowsNativeInspector>>;
type WindowsKernel = WindowsNativeInspector['processes']['symbols'];
let windowsNativeInspector: WindowsNativeInspector | null | undefined;

const AF_INET = 2;
const AF_INET6 = 23;
const PROCESS_ENTRY_SIZE = 568;
const windowsTcpLayouts = {
  [AF_INET]: {size: 24, state: 0, local: 4, localPort: 8, remote: 12, remotePort: 16, pid: 20},
  [AF_INET6]: {size: 56, local: 0, localPort: 20, remote: 24, remotePort: 44, state: 48, pid: 52},
} as const;

function parseWindowsTcpTable(table: Buffer, family: typeof AF_INET | typeof AF_INET6): WindowsRow[] {
  const layout = windowsTcpLayouts[family];
  if (table.length < 4) return [];
  const count = table.readUInt32LE();
  if (count * layout.size > table.length - 4) return [];
  const address = (offset: number) =>
    family === AF_INET
      ? table.subarray(offset, offset + 4).join('.')
      : normalizeAddress(Array.from({length: 8}, (_, i) => table.readUInt16BE(offset + i * 2).toString(16)).join(':'))!;
  const rows: WindowsRow[] = [];
  for (let i = 0; i < count; i++) {
    const row = 4 + i * layout.size;
    const code = table.readUInt32LE(row + layout.state);
    const state = code === 2 ? 'LISTEN' : code === 5 ? 'ESTABLISHED' : undefined;
    const pid = table.readUInt32LE(row + layout.pid);
    if (!state || !validPid(pid)) continue;
    rows.push({
      state,
      pid,
      local: {address: address(row + layout.local), port: table.readUInt16BE(row + layout.localPort)},
      remote: {address: address(row + layout.remote), port: table.readUInt16BE(row + layout.remotePort)},
    });
  }
  return rows;
}

export function parseWindowsTcpTableV4(table: Buffer): WindowsRow[] {
  return parseWindowsTcpTable(table, AF_INET);
}

export function parseWindowsTcpTableV6(table: Buffer): WindowsRow[] {
  return parseWindowsTcpTable(table, AF_INET6);
}

export function parseProcessEntry32W(entry: Buffer): ProcessEntry | undefined {
  if (entry.length < PROCESS_ENTRY_SIZE || entry.readUInt32LE() !== PROCESS_ENTRY_SIZE) return;
  const pid = entry.readUInt32LE(8);
  if (!validPid(pid)) return;
  return {pid, ppid: entry.readUInt32LE(32)};
}

export function windowsNativeOwnedPids(entries: readonly WindowsProcess[], rootPid: number): Set<number> {
  return ownedProcessTree(entries, rootPid, (parent, child) => child.created >= parent.created);
}

function readWindowsTcpTable(
  getTable: WindowsNativeInspector['tcp']['symbols']['GetExtendedTcpTable'],
  family: typeof AF_INET | typeof AF_INET6,
): WindowsRow[] | undefined {
  const size = Buffer.alloc(4);
  let table = Buffer.alloc(16 * 1024);
  for (let attempt = 0; attempt < 4; attempt++) {
    size.writeUInt32LE(table.length);
    const status = getTable(table, size, 0, family, 5 /* TCP_TABLE_OWNER_PID_ALL */, 0);
    if (!status) return parseWindowsTcpTable(table, family);
    const required = size.readUInt32LE();
    if (status !== 122 /* ERROR_INSUFFICIENT_BUFFER */ || required <= table.length || required > 16 * 1024 * 1024)
      return;
    table = Buffer.alloc(required);
  }
}

function snapshotWindowsProcesses(kernel: WindowsKernel): ProcessEntry[] | undefined {
  const snapshot = kernel.CreateToolhelp32Snapshot(0x2 /* TH32CS_SNAPPROCESS */, 0);
  if (snapshot === 0xffff_ffff_ffff_ffffn) return; // INVALID_HANDLE_VALUE
  try {
    const entries: ProcessEntry[] = [];
    const entry = Buffer.alloc(PROCESS_ENTRY_SIZE);
    entry.writeUInt32LE(PROCESS_ENTRY_SIZE);
    if (!kernel.Process32FirstW(snapshot, entry)) return;
    do {
      const process = parseProcessEntry32W(entry);
      if (process) entries.push(process);
    } while (kernel.Process32NextW(snapshot, entry));
    return entries;
  } finally {
    kernel.CloseHandle(snapshot);
  }
}

function windowsProcessCreation(kernel: WindowsKernel, pid: number): bigint | undefined {
  const handle = kernel.OpenProcess(0x1000 /* PROCESS_QUERY_LIMITED_INFORMATION */, 0, pid);
  if (!handle) return;
  try {
    const times = Buffer.alloc(32);
    const ok = kernel.GetProcessTimes(handle, times, times.subarray(8), times.subarray(16), times.subarray(24));
    if (ok) return times.readBigUInt64LE();
  } finally {
    kernel.CloseHandle(handle);
  }
}

function inspectWindowsNative(
  inspector: WindowsNativeInspector,
  rootPid: number,
  endpoint: Endpoint,
  signal: AbortSignal,
  clientPort?: number,
): number | undefined {
  const kernel = inspector.processes.symbols;
  const rootCreated = windowsProcessCreation(kernel, rootPid);
  if (rootCreated === undefined) return;
  const entries = snapshotWindowsProcesses(kernel);
  if (!entries) return;
  const candidates = ownedProcessTree(entries, rootPid, () => true);
  const processes = new Map<number, WindowsProcess>();
  for (const entry of entries) {
    if (!candidates.has(entry.pid)) continue;
    signal.throwIfAborted();
    const created = entry.pid === rootPid ? rootCreated : windowsProcessCreation(kernel, entry.pid);
    if (created !== undefined) processes.set(entry.pid, {...entry, created});
  }
  const owned = windowsNativeOwnedPids([...processes.values()], rootPid);
  if (!owned.size) return;

  const getTable = inspector.tcp.symbols.GetExtendedTcpTable;
  const ipv4 = endpoint.host === '127.0.0.1' ? readWindowsTcpTable(getTable, AF_INET) : [];
  const ipv6 = readWindowsTcpTable(getTable, AF_INET6);
  if (!ipv4 || !ipv6) return;
  const matching = [...ipv4, ...ipv6].filter(row => owned.has(row.pid) && matchesSocket(row, endpoint, clientPort));
  if (!matching.length) return;

  // Cross-check the snapshot's parent links in case a descendant PID was recycled between
  // the first snapshot and its first creation-time read. Check identities again after the TCP read.
  const current = snapshotWindowsProcesses(kernel);
  if (!current) return;
  const parents = new Map(current.map(({pid, ppid}) => [pid, ppid]));
  const stillOwned = (pid: number) => {
    while (pid !== rootPid) {
      const previous = processes.get(pid);
      if (!previous || parents.get(pid) !== previous.ppid || windowsProcessCreation(kernel, pid) !== previous.created)
        return false;
      pid = previous.ppid;
    }
    return parents.has(rootPid) && windowsProcessCreation(kernel, rootPid) === rootCreated;
  };
  signal.throwIfAborted();
  return matching.find(row => stillOwned(row.pid))?.pid;
}

const WINDOWS_INSPECT_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$env:PSModulePath = Join-Path $PSHOME 'Modules'
$rootPid = [uint32]$env:COSMEW_INSPECT_ROOT_PID
$port = [uint16]$env:COSMEW_INSPECT_PORT
$clientPort = [uint16]$env:COSMEW_INSPECT_CLIENT_PORT
if ($rootPid -eq 0 -or $port -eq 0 -or $env:COSMEW_INSPECT_HOST -notin '127.0.0.1', '::1') { exit 1 }
$state = if ($clientPort -eq 0) { 'Listen' } else { 'Established' }
$result = @{}
try {
  if (Get-Command Get-NetTCPConnection -ErrorAction SilentlyContinue) {
    $result.connections = @(Get-NetTCPConnection -LocalPort $port | Where-Object {
      $_.LocalPort -eq $port -and $_.State -eq $state -and
        ($clientPort -eq 0 -or $_.RemotePort -eq $clientPort)
    } | Select-Object LocalAddress, LocalPort, RemoteAddress, RemotePort, OwningProcess,
      @{Name = 'State'; Expression = { [string]$_.State }})
  }
} catch {
  $result.Remove('connections')
}
if (!$result.connections) {
  $result.Remove('connections')
  $netstat = Join-Path $env:SystemRoot 'System32\netstat.exe'
  $result.netstat = @()
  foreach ($protocol in 'TCP', 'TCPv6') {
    $lines = & $netstat -ano -p $protocol
    if ($LASTEXITCODE -ne 0) { exit 1 }
    $result.netstat += @($lines)
  }
}
$result.processes = @(Get-CimInstance -ClassName Win32_Process -Property ProcessId, ParentProcessId, CreationDate |
  Select-Object ProcessId, ParentProcessId, @{Name = 'Created'; Expression = {
    if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffffffZ', [System.Globalization.CultureInfo]::InvariantCulture) }
  }})
$result | ConvertTo-Json -Depth 4 -Compress
`;

export function windowsInspectorInvocation(
  rootPid: number,
  endpoint: Endpoint,
  clientPort?: number,
  env: NodeJS.ProcessEnv = process.env,
) {
  if (
    !validPid(rootPid) ||
    !validPort(endpoint.port) ||
    (endpoint.host !== '127.0.0.1' && endpoint.host !== '::1') ||
    (clientPort !== undefined && !validPort(clientPort))
  )
    return;
  const system = windowsSystemDirectory(env);
  if (!system) return;
  const systemRoot = win32.dirname(system);
  const temp = windowsLocalPath(env.TEMP ?? env.Temp);
  const tmp = windowsLocalPath(env.TMP ?? env.Tmp);
  return {
    file: win32.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    args: ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_INSPECT_SCRIPT],
    cwd: system,
    env: {
      SystemRoot: systemRoot,
      WINDIR: systemRoot,
      SystemDrive: win32.parse(systemRoot).root.slice(0, 2),
      ComSpec: win32.join(system, 'cmd.exe'),
      PATH: [system, win32.join(system, 'Wbem'), win32.join(system, 'WindowsPowerShell', 'v1.0')].join(';'),
      ...(temp ? {TEMP: temp} : {}),
      ...(tmp ? {TMP: tmp} : {}),
      COSMEW_INSPECT_ROOT_PID: String(rootPid),
      COSMEW_INSPECT_PORT: String(endpoint.port),
      COSMEW_INSPECT_CLIENT_PORT: String(clientPort ?? 0),
      COSMEW_INSPECT_HOST: endpoint.host,
    },
  };
}

function records(value: unknown): Record<string, unknown>[] {
  return (Array.isArray(value) ? value : [value]).filter(
    (entry): entry is Record<string, unknown> => !!entry && typeof entry === 'object' && !Array.isArray(entry),
  );
}

export function windowsOwnedPids(value: unknown, rootPid: number): Set<number> {
  const processes = records(value).flatMap(({ProcessId, ParentProcessId, Created}) =>
    validPid(ProcessId) &&
    (ParentProcessId === 0 || validPid(ParentProcessId)) &&
    typeof Created === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{7}Z$/.test(Created)
      ? [{pid: ProcessId, ppid: ParentProcessId, created: Created}]
      : [],
  );
  // Windows retains the original parent PID even after the parent exits and its PID is recycled.
  return ownedProcessTree(processes, rootPid, (parent, child) => child.created >= parent.created);
}

function windowsAddress(address: unknown, port: unknown): EndpointAddress | undefined {
  if (typeof address !== 'string' || (port !== 0 && !validPort(port))) return;
  const normalized = normalizeAddress(address);
  if (normalized) return {address: normalized, port};
}

function windowsRow(
  local: EndpointAddress | undefined,
  remote: EndpointAddress | undefined,
  state: unknown,
  pid: unknown,
): WindowsRow[] {
  if (local && remote && validPid(pid)) {
    if (typeof state !== 'string') return [];
    const upper = state.toUpperCase();
    if (upper === 'LISTEN' || upper === 'LISTENING' || upper === 'ESTABLISHED')
      return [{local, remote, state: upper === 'LISTENING' ? 'LISTEN' : upper, pid}];
  }
  return [];
}

export function parseNetTCPConnections(value: unknown): WindowsRow[] {
  return records(value).flatMap(row =>
    windowsRow(
      windowsAddress(row.LocalAddress, row.LocalPort),
      windowsAddress(row.RemoteAddress, row.RemotePort),
      row.State,
      row.OwningProcess,
    ),
  );
}

export function parseNetstat(text: string): WindowsRow[] {
  const address = (raw: string) => {
    const match = /^(?:\[([:\da-f.]+)\]|([\d.]+)):(\d+)$/i.exec(raw);
    return match ? windowsAddress(match[1] ?? match[2], Number(match[3])) : undefined;
  };
  return text.split(/\r?\n/).flatMap(line => {
    const match = /^\s*TCP(?:v6)?\s+(\S+)\s+(\S+)\s+(LISTENING|ESTABLISHED)\s+(\d+)\s*$/i.exec(line);
    return match ? windowsRow(address(match[1]!), address(match[2]!), match[3], Number(match[4])) : [];
  });
}

export function windowsSocketOwner(
  value: unknown,
  rootPid: number,
  endpoint: Endpoint,
  clientPort?: number,
): number | undefined {
  const payload = records(value)[0];
  if (!payload) return;
  const owned = windowsOwnedPids(payload.processes, rootPid);
  if (!owned.size) return;
  const rows = Object.hasOwn(payload, 'connections')
    ? parseNetTCPConnections(payload.connections)
    : Array.isArray(payload.netstat) && payload.netstat.every(line => typeof line === 'string')
      ? parseNetstat(payload.netstat.join('\n'))
      : [];
  return rows.find(row => owned.has(row.pid) && matchesSocket(row, endpoint, clientPort))?.pid;
}

const socketName = ({host, port}: Endpoint) => (host === '::1' ? `[::1]:${port}` : `127.0.0.1:${port}`);

async function inspectLsof(rootPid: number, endpoint: Endpoint, signal: AbortSignal, clientPort?: number) {
  const file = LSOF_PATHS.find(existsSync);
  if (!file) return;
  const established = clientPort !== undefined;
  const {stdout} = await exec(
    file,
    [
      '-nP',
      '-a',
      '-g',
      String(rootPid),
      `-iTCP:${endpoint.port}`,
      established ? '-sTCP:ESTABLISHED' : '-sTCP:LISTEN',
      '-Fpgtn',
    ],
    {timeout: 750, signal, maxBuffer: 64 * 1024, env: {LC_ALL: 'C', PATH: '/usr/bin:/bin'}},
  );
  const local = socketName(endpoint);
  let pid = 0;
  let group = 0;
  let family = '';
  for (const line of stdout.split('\n')) {
    const field = line[0];
    const value = line.slice(1);
    if (field === 'p') {
      pid = Number(value);
      group = 0;
    } else if (field === 'g') group = Number(value);
    else if (field === 't') family = value;
    else if (field === 'n' && validPid(pid) && group === rootPid) {
      const ipv4Mapped = value.replace(/\[::ffff:(?:127\.0\.0\.1|7f00:1)\]/gi, '127.0.0.1');
      if (
        established
          ? ipv4Mapped === `${local}->${socketName({...endpoint, port: clientPort})}`
          : value === local ||
            (value === `*:${endpoint.port}` && (endpoint.host === '::1' || family === 'IPv4' || family === 'IPv6'))
      )
        return pid;
    }
  }
}

export async function ownedSocket(
  rootPid: number,
  endpoint: Endpoint,
  signal: AbortSignal,
  clientPort?: number,
): Promise<number | undefined> {
  signal.throwIfAborted();
  if (!validPid(rootPid)) return;
  try {
    if (process.platform === 'win32') {
      if (
        !validPort(endpoint.port) ||
        (endpoint.host !== '127.0.0.1' && endpoint.host !== '::1') ||
        (clientPort !== undefined && !validPort(clientPort))
      )
        return;
      if (windowsNativeInspector === undefined) windowsNativeInspector = loadWindowsNativeInspector();
      if (windowsNativeInspector)
        return inspectWindowsNative(windowsNativeInspector, rootPid, endpoint, signal, clientPort);
      const invocation = windowsInspectorInvocation(rootPid, endpoint, clientPort);
      if (!invocation || !processIsAlive(rootPid)) return;
      const {file, args, cwd, env} = invocation;
      const options = {
        cwd,
        env,
        timeout: 10000,
        signal,
        maxBuffer: MAX_WINDOWS_OUTPUT,
        windowsHide: true,
      };
      if (clientPort === undefined) {
        // Cheap readiness hint only. PowerShell still proves socket and process ownership.
        const ready = await exec(
          win32.join(cwd, 'netstat.exe'),
          ['-ano', '-p', endpoint.host === '::1' ? 'TCPv6' : 'TCP'],
          {
            ...options,
            timeout: 1000,
          },
        ).then(
          ({stdout}) => parseNetstat(stdout).some(row => matchesSocket(row, endpoint)),
          () => undefined,
        );
        if (ready === false && endpoint.host === '127.0.0.1') {
          const dualStack = await exec(win32.join(cwd, 'netstat.exe'), ['-ano', '-p', 'TCPv6'], {
            ...options,
            timeout: 1000,
          }).then(
            ({stdout}) => parseNetstat(stdout).some(row => matchesSocket(row, endpoint)),
            () => undefined,
          );
          if (dualStack === false) return;
        } else if (ready === false) return;
      }
      const {stdout} = await exec(file, args, options);
      if (!processIsAlive(rootPid)) return;
      return windowsSocketOwner(JSON.parse(stdout.replace(/^\uFEFF/, '')), rootPid, endpoint, clientPort);
    }
    if (process.platform === 'linux') {
      const result = await inspectProc(rootPid, endpoint, signal, clientPort);
      if (!result.unavailable || !processIsAlive(rootPid)) return result.pid;
    } else if (process.platform !== 'darwin') return;
    return await inspectLsof(rootPid, endpoint, signal, clientPort);
  } catch {
    signal.throwIfAborted();
    // No result or a failed inspection provides no ownership evidence.
  }
}
