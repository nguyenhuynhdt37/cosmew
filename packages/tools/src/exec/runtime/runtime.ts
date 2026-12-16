import {createHash} from 'node:crypto';
import {existsSync, realpathSync, statSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {homedir} from 'node:os';
import {delimiter, dirname, join} from 'node:path';
import {
  readOptimizationFlags,
  type CommandOutcome,
  type CommandRequest,
  type CommandRuntime,
  type RuntimeAvailability,
} from '@cosmew/contracts';
import {SECRET_FILE_EXCEPTIONS, SECRET_FILE_RULES} from '@cosmew/security';
import {CommandOutputCapture} from '../output';
import {SYSTEM_EXEC_MAPS, collectExtraDylibs} from './mach-o-dylibs';
import {NativeCommandRuntime, type NativeRuntimeOptions} from './native';
import {ProcessSupervisor} from './process';

/** Dùng trên nền tảng chưa có sandbox được kiểm chứng: tool không bao giờ được cung cấp và không gì chạy. */
export class UnsupportedRuntime implements CommandRuntime {
  readonly id = 'unsupported';
  readonly label = 'no sandbox available';
  constructor(private readonly reason: string) {}
  availability(): RuntimeAvailability {
    return {ok: false, reason: this.reason};
  }
  async run(): Promise<CommandOutcome> {
    throw new Error('UnsupportedRuntime.run must not be called');
  }
}

/** Đoạn regex SBPL không phân biệt hoa/thường cho một phần tên tệp nguyên văn. */
const ci = (text: string) =>
  [...text]
    .map(ch =>
      /[a-z]/i.test(ch) ? `[${ch.toLowerCase()}${ch.toUpperCase()}]` : /[.*+?^${}()|[\]\\]/.test(ch) ? `\\${ch}` : ch,
    )
    .join('');

/** Các regex SBPL trên đường dẫn tuyệt đối cho mọi tên tệp nghi chứa bí mật của policy đọc. */
export function secretPathRegexes(): {deny: string[]; except: string[]} {
  const deny = SECRET_FILE_RULES.map(rule =>
    rule.match === 'exact'
      ? `/${ci(rule.value)}$`
      : rule.match === 'prefix'
        ? `/${ci(rule.value)}[^/]${rule.value.endsWith('.') ? '+' : '*'}$`
        : `${ci(rule.value)}$`,
  );
  return {deny, except: SECRET_FILE_EXCEPTIONS.map(name => `/${ci(name)}$`)};
}

const SYSTEM_READ = ['/usr', '/bin', '/sbin', '/System', '/Library/Apple', '/private/etc', '/private/var/db/timezone'];

export interface SeatbeltOptions {
  skillDirectories?: readonly string[];
  /** Tài nguyên skill của người dùng luôn chỉ đọc ngay cả khi home là workspace. */
  readOnlySkillDirectories?: readonly string[];
  /** Thư mục gốc workspace chuẩn hóa; cây thư mục người dùng duy nhất lệnh được phép đọc. */
  workspaceRoot: string;
  /** Thư mục state của Cosmew; luôn bị từ chối ngay cả khi nằm trong workspace. */
  stateDirectory?: string;
  /** Các chương trình bổ sung (theo tên, tra trên PATH của host) mà sandbox được chạy, vd: `rg`. */
  extraExecutables?: string[];
  /** Ghi đè cho kiểm thử; bản chạy thật luôn dùng binary hệ thống, không bao giờ tìm theo PATH. */
  sandboxExec?: string;
  platform?: NodeJS.Platform;
  hostPath?: string;
}

/**
 * Runtime macOS Seatbelt (ADR 0022), mô phỏng trình khởi chạy `sandbox-exec` của Codex: mặc định từ chối,
 * chỉ đọc, không mạng, chỉ cho đọc vùng hệ thống, workspace và các file thực thi được nêu tên;
 * state Cosmew, nội bộ `.git` và tệp nghi chứa bí mật bị chặn. Shell là `bash --noprofile --norc`
 * với môi trường cố định để tệp dự án không thể chèn mã khởi động.
 */
export class SeatbeltRuntime implements CommandRuntime {
  private readonly supervisor = new ProcessSupervisor();
  readonly id: string;
  readonly label = 'macOS Seatbelt · read-only · no network';
  private readonly profile: string;
  private readonly params: string[];
  private readonly path: string;
  private readonly sandboxExec: string;
  private probed: RuntimeAvailability | undefined;

  constructor(private readonly options: SeatbeltOptions) {
    this.sandboxExec = options.sandboxExec ?? '/usr/bin/sandbox-exec';
    const executables = (options.extraExecutables ?? []).flatMap(name => {
      for (const dir of (options.hostPath ?? process.env.PATH ?? '').split(delimiter)) {
        const candidate = join(dir, name);
        try {
          if (dir && statSync(candidate).isFile()) return [{link: candidate, real: realpathSync.native(candidate)}];
        } catch {
          /* tiếp theo */
        }
      }
      return [];
    });
    const sharedLibraries = collectExtraDylibs(executables, options.platform ?? process.platform);
    const {deny, except} = secretPathRegexes();
    const lines = [
      '(version 1)',
      '(deny default)',
      '(allow process-exec process-fork)',
      '(allow signal (target same-sandbox))',
      '(allow process-info* (target same-sandbox))',
      '(allow sysctl-read)',
      `(allow file-read* file-test-existence (literal "/") ${SYSTEM_READ.map(p => `(subpath "${p}")`).join(' ')})`,
      `(allow file-map-executable ${SYSTEM_EXEC_MAPS.map(p => `(subpath "${p}")`).join(' ')})`,
      '(allow file-read-metadata file-test-existence (literal "/etc") (literal "/var") (literal "/tmp") (literal "/private") (literal "/private/var") (literal "/dev"))',
      '(allow file-read* file-test-existence (literal "/dev/null") (literal "/dev/zero") (literal "/dev/random") (literal "/dev/urandom") (subpath "/dev/fd"))',
      '(allow file-write-data (require-all (path "/dev/null") (vnode-type CHARACTER-DEVICE)))',
      '(allow file-read* file-test-existence (subpath (param "WORKSPACE")))',
      '(allow file-read-metadata file-test-existence (path-ancestors (param "WORKSPACE")))',
      ...executables.flatMap((_exe, i) => [
        `(allow file-read-metadata file-test-existence (path-ancestors (param "EXE${i}")) (path-ancestors (param "EXELINK${i}")))`,
        `(allow file-read* file-test-existence file-map-executable (literal (param "EXE${i}")) (literal (param "EXELINK${i}")))`,
      ]),
      ...sharedLibraries.flatMap((_lib, i) => [
        `(allow file-read-metadata file-test-existence (path-ancestors (param "LIB${i}")) (path-ancestors (param "LIBLINK${i}")))`,
        `(allow file-read* file-test-existence file-map-executable (literal (param "LIB${i}")) (literal (param "LIBLINK${i}")))`,
      ]),
      // Quy tắc từ chối đặt sau cùng để ưu tiên hơn các quy tắc cho phép phía trên.
      ...(options.stateDirectory
        ? ['(deny file-read* file-write* file-test-existence (subpath (param "STATE")))']
        : []),
      '(deny file-read* (regex #"/\\.[gG][iI][tT](/|$)"))',
      `(deny file-read* (require-all (require-any ${deny.map(r => `(regex #"${r}")`).join(' ')}) ${except.map(r => `(require-not (regex #"${r}"))`).join(' ')}))`,
    ];
    this.profile = lines.join('\n');
    this.params = [
      `-DWORKSPACE=${options.workspaceRoot}`,
      ...(options.stateDirectory ? [`-DSTATE=${options.stateDirectory}`] : []),
      ...executables.flatMap((exe, i) => [`-DEXE${i}=${exe.real}`, `-DEXELINK${i}=${exe.link}`]),
      ...sharedLibraries.flatMap((lib, i) => [`-DLIB${i}=${lib.real}`, `-DLIBLINK${i}=${lib.link}`]),
    ];
    this.path = ['/usr/bin', '/bin', '/usr/sbin', '/sbin', ...new Set(executables.map(exe => dirname(exe.link)))].join(
      ':',
    );
    this.id =
      'macos-seatbelt-readonly-v1:' +
      createHash('sha256')
        .update(JSON.stringify([this.profile, this.params, this.path]))
        .digest('hex')
        .slice(0, 16);
  }

  /** Nội dung profile nguyên bản, phục vụ audit và kiểm thử. */
  policyText(): string {
    return this.profile;
  }

  private env(): Record<string, string> {
    return {
      PATH: this.path,
      HOME: '/var/empty',
      LANG: 'en_US.UTF-8',
      TERM: 'dumb',
      NO_COLOR: '1',
      PAGER: 'cat',
      GIT_PAGER: 'cat',
    };
  }

  private argv(command: string): [string, ...string[]] {
    return [this.sandboxExec, '-p', this.profile, ...this.params, '/bin/bash', '--noprofile', '--norc', '-c', command];
  }

  /**
   * Bản production vẫn đóng ngay cả khi phép dò cô lập đạt: dọn dẹp theo nhóm tiến trình
   * không thể chặn tiến trình con tách rời/đổi cha. ADR 0022 ghi nhận tái hiện thực tế trên OS.
   */
  availability(): RuntimeAvailability {
    return {
      ok: false,
      reason:
        'Task 03B security gate closed: no enforceable descendant lifetime boundary has been verified. No production commands are enabled.',
    };
  }

  /** Chỉ phục vụ nghiên cứu cô lập. Phép dò này không chứng nhận dọn tiến trình con hay bật tool. */
  probeIsolation(): RuntimeAvailability {
    if (this.probed) return this.probed;
    if ((this.options.platform ?? process.platform) !== 'darwin')
      return (this.probed = {ok: false, reason: 'Seatbelt is only available on macOS.'});
    if (!existsSync(this.sandboxExec)) return (this.probed = {ok: false, reason: `${this.sandboxExec} is missing.`});
    const [file, ...args] = this.argv('/bin/test -r /bin/ls && ! /bin/ls "$0" >/dev/null 2>&1');
    const probe = spawnSync(file, [...args, homedir()], {
      cwd: this.options.workspaceRoot,
      env: this.env(),
      timeout: 5000,
      encoding: 'utf8',
    });
    if (probe.status !== 0)
      return (this.probed = {
        ok: false,
        reason: probe.stderr?.startsWith('sandbox-exec:')
          ? 'The sandbox profile was rejected.'
          : 'The sandbox self-test failed.',
      });
    return (this.probed = {ok: true});
  }

  async run(request: CommandRequest, signal?: AbortSignal): Promise<CommandOutcome> {
    const capture = request.captureOutput ? new CommandOutputCapture() : undefined;
    const outcome = await this.supervisor.run(
      {
        argv: this.argv(request.command),
        cwd: request.cwd,
        env: this.env(),
        timeoutMs: request.timeoutMs,
        maxOutputBytes: request.maxOutputBytes,
        capture,
      },
      signal,
    );
    const {stdout: _filterOutput, ...commandOutcome} = outcome;
    const omittedBytes = outcome.output.omittedBytes;
    const result = {
      ...commandOutcome,
      kind: outcome.kind === 'oversized' ? ('spawn-failed' as const) : outcome.kind,
      output: outcome.output.text(),
      omittedBytes,
      ...(capture &&
      (omittedBytes ||
        ((outcome.kind === 'timeout' || outcome.kind === 'cancelled') && readOptimizationFlags().outputFolding))
        ? {capturedOutput: capture.result()}
        : {}),
    };
    // sandbox-exec báo lỗi nội bộ của nó (vd: profile bị từ chối) qua stderr với mã thoát 65.
    if (outcome.kind === 'exited' && outcome.exitCode === 65 && outcome.output.text().startsWith('sandbox-exec:'))
      return {...result, sandboxFailed: true};
    if (outcome.kind === 'spawn-failed') return {...result, sandboxFailed: true};
    return result;
  }

  async shutdown(): Promise<void> {
    await this.supervisor.shutdown();
  }
}

/**
 * Runtime cho host này (ADR 0035, 0062): OS sandbox (macOS Seatbelt, Linux bubblewrap).
 * Windows chưa được triển khai. `backend: 'none'` sẽ tắt thực thi lệnh.
 */
export function platformCommandRuntime(
  options: SeatbeltOptions &
    Pick<NativeRuntimeOptions, 'hideSecrets' | 'loadSkillDirectories'> & {backend?: 'native' | 'none'},
): CommandRuntime {
  if (options.backend === 'none') return new UnsupportedRuntime('Commands are disabled (COSMEW_COMMAND_BACKEND).');
  return new NativeCommandRuntime({
    workspaceRoot: options.workspaceRoot,
    stateDirectory: options.stateDirectory,
    platform: options.platform ?? process.platform,
    hostPath: options.hostPath,
    hideSecrets: options.hideSecrets,
    skillDirectories: options.skillDirectories,
    readOnlySkillDirectories: options.readOnlySkillDirectories,
    loadSkillDirectories: options.loadSkillDirectories,
  });
}

/** `COSMEW_COMMAND_BACKEND`: `native` (mặc định, cả `auto`) hoặc `none`. Mọi giá trị khác, kể cả `docker` đã bỏ, đều tắt lệnh. */
export function commandBackendFromEnv(value: string | undefined): 'native' | 'none' {
  if (value === undefined || value === '' || value === 'auto' || value === 'native') return 'native';
  return 'none';
}
