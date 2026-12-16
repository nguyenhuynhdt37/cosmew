import {
  FutrynError,
  type BackgroundTask,
  type BackgroundTaskEvent,
  type CommandRequest,
  type CommandSandbox,
} from '@cosmew/contracts';
import {WorkspaceRoot} from '@cosmew/workspace';
import {locateRipgrep} from '../../builtin/ripgrep';
import {workspaceRetargeted, type NativeSandboxEnvironment} from '../sandbox/env-init';
import {findExecutable, shellArgvForPlatform, trustedFormatterPath} from '../sandbox/env-paths';
import {guardedShellScript, isGuardedRequest} from '../shell/known-safe';
import type {NativeSession} from './native-session';

export function resolveCommandLaunch(
  sandboxEnv: NativeSandboxEnvironment,
  request: CommandRequest,
  sandbox: CommandSandbox,
): {argv: string[]; cwdAbsolute: string; guarded: boolean} {
  const workspace = new WorkspaceRoot(sandboxEnv.canonicalWorkspaceRoot);
  // writableRoots là danh sách ghi của seatbelt và bị bỏ qua khi lệnh chạy ngoài sandbox,
  // chỉ đọc hoặc bị loại trừ. cwdRoots giữ các thư mục bổ sung đã tin cậy cho cwd.
  const cwd = workspace.resolve(request.cwd, request.cwdRoots ?? request.sandbox?.writableRoots ?? []);
  if (cwd.kind !== 'directory' || workspaceRetargeted(sandboxEnv)) throw new FutrynError('POLICY');
  // Chỉ nâng quyền tường minh do người dùng duyệt (ADR 0053) mới bỏ qua sandbox, và chỉ cho lệnh
  // này. Shell khởi chạy khớp OS thật của host ngay cả khi options.platform ghi đè lựa chọn sandbox.
  const execOs = process.platform;
  const execPath = execOs === sandboxEnv.os ? sandboxEnv.path : (process.env.PATH ?? '');
  const guarded = isGuardedRequest(request);
  const workingRoots = [sandboxEnv.canonicalWorkspaceRoot, cwd.root, ...(request.cwdRoots ?? [])];
  const guardedRg = guarded
    ? locateRipgrep(
        sandboxEnv.canonicalWorkspaceRoot,
        findExecutable('rg', trustedFormatterPath(sandboxEnv.canonicalWorkspaceRoot, sandboxEnv.path)),
      )
    : null;
  const baseArgv = shellArgvForPlatform(
    guarded
      ? {...request, command: guardedShellScript(request.command, workingRoots, guardedRg), login: false}
      : request,
    execOs,
    execPath,
  );
  const argv = sandbox.unsandboxed === true ? baseArgv : sandboxEnv.sandbox!.wrap(baseArgv, sandbox, cwd.absolute);
  return {argv, cwdAbsolute: cwd.absolute, guarded};
}

/** Theo dõi snapshot tác vụ shell nền và thông báo cho observer mà không ảnh hưởng thực thi. */
export class NativeTaskTracker {
  private readonly snapshots = new Map<string, BackgroundTask>();
  private readonly listeners = new Set<(event: BackgroundTaskEvent) => void>();

  list(): BackgroundTask[] {
    return [...this.snapshots.values()].map(task => ({...task}));
  }

  observe(listener: (event: BackgroundTaskEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  publish(session: NativeSession): void {
    if (!session.background) return;
    const previous = this.snapshots.get(session.id);
    const task: BackgroundTask = {
      id: session.id,
      kind: 'shell',
      description: session.request.command,
      status: !session.ended
        ? 'running'
        : session.stop === 'cancelled' || session.stop === 'signalled'
          ? 'stopped'
          : session.exitCode === 0 && !session.stop && !session.spawnFailed
            ? 'done'
            : 'failed',
      startedAt: new Date(session.start).toISOString(),
      ...(session.tty ? {tty: true} : {}),
      ...(session.ended && session.exitCode !== null ? {exitCode: session.exitCode} : {}),
      outputTail: session.taskTail,
    };
    this.snapshots.set(task.id, task);
    // Giữ các tác vụ đang chạy và lịch sử hoàn tất gần đây có giới hạn.
    for (const [id, value] of this.snapshots) {
      if (this.snapshots.size <= 200) break;
      if (value.status !== 'running') this.snapshots.delete(id);
    }
    const type = !previous ? 'task.started' : task.status !== 'running' ? 'task.finished' : 'task.updated';
    if (previous && previous.status !== 'running') return;
    for (const listener of [...this.listeners]) {
      try {
        listener({
          type,
          task: {...task},
          parentSessionId: session.request.taskSessionId,
          ...(type === 'task.finished' && session.consumingForeground ? {foregroundConsumed: true as const} : {}),
        });
      } catch {
        /* observer không bao giờ ảnh hưởng thực thi */
      }
    }
  }

  moveToBackground(session: NativeSession): void {
    if (session.background || session.ended) return;
    session.background = true;
    session.releaseAbort?.();
    session.yieldForeground?.();
    this.publish(session);
  }

  backgroundCurrent(sessions: Iterable<NativeSession>, sessionId?: string): BackgroundTask | undefined {
    let found: NativeSession | undefined;
    for (const value of sessions) {
      if (
        value.busy &&
        !value.ended &&
        !value.background &&
        (!sessionId || value.request.taskSessionId === sessionId)
      ) {
        found = value;
        break;
      }
    }
    if (!found) return undefined;
    this.moveToBackground(found);
    return {...this.snapshots.get(found.id)!};
  }
}
