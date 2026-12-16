import {realpathSync} from 'node:fs';
import {basename, dirname, join, posix} from 'node:path';
import {SANDBOX_MODE_RANK, type PermissionDecision} from '@cosmew/contracts';
import {PROTECTED_STATE_READ_REASON, isSecretFile} from './secret-files';
import type {ExecPolicyContext, ExecSandbox, ReadPolicyContext, WritePolicyContext} from './types';

/** Độ dài tối đa của lệnh shell, thấp hơn giới hạn 64 KiB của bộ phân tích shell. */
export const MAX_COMMAND_CHARS = 32 * 1024;

function normalizePolicyPath(raw: string): string {
  const normalized = posix.normalize(raw.replace(/\\/g, '/'));
  return normalized.length > 1 ? normalized.replace(/\/+$/, '') : normalized;
}

function resolveNearestRealpath(raw: string): string | null {
  try {
    return realpathSync.native(raw);
  } catch {
    /* đường dẫn có thể chưa tồn tại trên đĩa; fallback về thư mục cha gần nhất đã tồn tại */
  }
  const tail: string[] = [];
  let current = raw;
  while (true) {
    const parent = dirname(current);
    if (parent === current) return null;
    tail.unshift(basename(current));
    current = parent;
    try {
      return join(realpathSync.native(current), ...tail);
    } catch {
      /* tiếp tục duyệt ngược lên cha */
    }
  }
}

function canonicalPolicyPaths(raw: string): string[] {
  const logical = normalizePolicyPath(raw).toLowerCase();
  const variants = [logical];
  const real = resolveNearestRealpath(raw);
  if (real) {
    const normalizedReal = normalizePolicyPath(real).toLowerCase();
    if (!variants.includes(normalizedReal)) variants.push(normalizedReal);
  }
  return variants;
}

function isWithinPolicyDirectory(target: string, directory: string): boolean {
  if (directory === '/') return target.startsWith('/');
  return target === directory || target.startsWith(directory + '/');
}

/** Quyết định quyền cho một đường dẫn tương đối workspace (dấu ngăn `/`) đã biết đường dẫn chuẩn tuyệt đối. */
export function evaluateRead(
  relativePath: string,
  absolutePath: string,
  context: ReadPolicyContext = {},
): PermissionDecision {
  // Hệ tệp không phân biệt hoa/thường (mặc định macOS/Windows) mở `.ENV` hay `.Git/config` như tệp
  // thật, nên mọi so sánh bỏ qua hoa/thường; caller cũng truyền chữ hoa/thường trên đĩa qua realpath.native.
  const segments = relativePath.toLowerCase().split('/');
  const absolute = normalizePolicyPath(absolutePath).toLowerCase();
  // từ chối (deny)
  if (context.stateDirectory) {
    const statePaths = canonicalPolicyPaths(context.stateDirectory);
    const absolutePaths = canonicalPolicyPaths(absolutePath);
    if (statePaths.some(state => absolutePaths.some(candidate => isWithinPolicyDirectory(candidate, state)))) {
      return {effect: 'deny', reason: PROTECTED_STATE_READ_REASON};
    }
  }
  if (segments.includes('.git') || absolute.split('/').includes('.git'))
    return {effect: 'deny', reason: 'git-internals'};
  // hỏi duyệt (ask)
  if (isSecretFile(relativePath)) {
    return {effect: 'ask', reason: 'secret-file'};
  }
  // cho phép (allow)
  return {effect: 'allow', reason: 'default-allow'};
}

/**
 * Policy nền cho một lệnh (ADR 0022, 0061, 0162). Dispatcher lệnh áp dụng quyền known-safe và
 * approval adapter áp dụng các rule cùng chế độ cho yêu cầu vẫn cần hỏi.
 * Lý do sẽ chọn loại quyền thông qua `APPROVAL_KIND_FOR_REASON`.
 * - `sandboxed-command`: chạy trong OS sandbox và auto-allow đang bật;
 * - `process-execute`: chạy trong sandbox nhưng auto-allow đang tắt;
 * - `unsandboxed-session`: sandbox bị tắt trong cấu hình;
 * - `excluded-command`: khớp `sandbox.excludedCommands`, chạy ngoài sandbox;
 * - `unsandboxed-escalation`: `dangerouslyDisableSandbox`, chạy một lệnh ngoài sandbox;
 * - `unsandboxed-forbidden` (từ chối): yêu cầu tương tự khi `allowUnsandboxedCommands` là false.
 */
export function evaluateExec(
  command: string,
  workdirRelative: string,
  workdirAbsolute: string,
  context: ExecPolicyContext = {},
): PermissionDecision {
  if (!command.trim() || command.length > MAX_COMMAND_CHARS || /[\u0000]/.test(command))
    return {effect: 'deny', reason: 'invalid-command'};
  const location = evaluateRead(workdirRelative === '.' ? '.' : workdirRelative + '/', workdirAbsolute, context);
  if (location.effect === 'deny') return location;
  if (context.escalation) {
    if (context.unsandboxedAllowed === false) return {effect: 'deny', reason: 'unsandboxed-forbidden'};
    return {effect: 'ask', reason: 'unsandboxed-escalation'};
  }
  if (context.sandbox?.unsandboxed)
    return {effect: 'ask', reason: context.excluded ? 'excluded-command' : 'unsandboxed-session'};
  return {effect: 'ask', reason: context.autoAllow === false ? 'process-execute' : 'sandboxed-command'};
}

/**
 * Kiểm duyệt dữ liệu nhập terminal (ADR 0034, 0061). Dữ liệu nhập không bao giờ mở rộng quyền của
 * phiên: tiến trình giữ nguyên sandbox lúc khởi chạy. Thăm dò và ngắt là tầng truyền tải, không phải
 * lệnh mới. Dữ liệu khác rỗng tạo yêu cầu `stdin-sandboxed` khi terminal chạy trong OS sandbox (như
 * lệnh trong sandbox) và `stdin-unsandboxed` nếu ngược lại. Dispatcher kiểm tra quyền khởi chạy cho
 * chương trình ngoài sandbox. Phiên không còn thoả policy chặt hơn hiện tại sẽ bị từ chối
 * ("khởi động terminal mới"), vì việc duyệt không thể áp ngược giới hạn lên tiến trình đang chạy.
 */
export function evaluateStdin(input: {
  chars: string;
  interrupt: boolean;
  tty: boolean;
  launch: ExecSandbox;
  current: ExecSandbox;
  /** `sandbox.autoAllowBashIfSandboxed`; khi tắt, nhập vào terminal trong sandbox phải hỏi như lệnh thường. */
  autoAllow?: boolean;
}): PermissionDecision {
  if (input.chars.includes('\u0000')) return {effect: 'deny', reason: 'invalid-input'};
  if (!input.chars && !input.interrupt) return {effect: 'allow', reason: 'stdin-poll'};
  if (input.interrupt || input.chars === '\u0003') return {effect: 'allow', reason: 'stdin-interrupt'};
  if (SANDBOX_MODE_RANK[input.launch.mode] > SANDBOX_MODE_RANK[input.current.mode])
    return {effect: 'deny', reason: 'stdin-policy-tightened'};
  if (input.launch.unsandboxed) return {effect: 'ask', reason: 'stdin-unsandboxed'};
  return {effect: 'ask', reason: input.autoAllow === false ? 'stdin-process' : 'stdin-sandboxed'};
}

/**
 * Ghi patch không được sửa nội bộ Git hay trạng thái bền vững của Cosmew (từ chối cứng). Tệp tên bí mật
 * (`SECRET_FILE_RULES`) trong thư mục được ghi trả `ask` với lý do `secret-file-write` (ADR 0191);
 * ngoài các thư mục được ghi vẫn bị từ chối.
 */
export function evaluateWrite(
  relativePath: string,
  absolutePath: string,
  context: WritePolicyContext = {},
): PermissionDecision {
  const read = evaluateRead(relativePath, absolutePath, context);
  const secretFile = read.effect === 'ask' && read.reason === 'secret-file';
  if (read.effect !== 'allow' && !secretFile) return {effect: 'deny', reason: read.reason};
  if (
    (relativePath + '/' + absolutePath.replace(/\\/g, '/'))
      .toLowerCase()
      .split('/')
      .some(
        p =>
          p === '.hannes' ||
          p === '.futryn' ||
          p === '.cosmew' ||
          p.startsWith('.hannes-patch-') ||
          p.startsWith('.futryn-patch-') ||
          p.startsWith('.cosmew-patch-') ||
          p.startsWith('.cosmew-img-'),
      )
  )
    return {effect: 'deny', reason: 'protected-path'};
  if (secretFile)
    return context.writable === false
      ? {effect: 'deny', reason: read.reason}
      : {effect: 'ask', reason: 'secret-file-write'};
  if (context.writable === false) return {effect: 'ask', reason: 'outside-writable-roots'};
  return {effect: 'ask', reason: 'workspace-patch'};
}
