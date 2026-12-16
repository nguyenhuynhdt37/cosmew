import {realpathSync} from 'node:fs';
import type {PermissionMode, PermissionSettingsSnapshot} from '@cosmew/contracts';
import {sandboxPathGlobs} from '@cosmew/security';
import type {SandboxConfig} from '@cosmew/tools';

interface MemoizedSandboxPaths {
  additionalDirectories: string[];
  denyRead: string[];
  denyWrite: string[];
  hasReadRestrictions: boolean;
}

const SANDBOX_PATHS_CACHE = new WeakMap<PermissionSettingsSnapshot, Map<string, MemoizedSandboxPaths>>();

/**
 * Cấu hình sandbox mà tool dispatcher đọc ở mỗi lần gọi (ADR 0061), tổng hợp từ
 * settings đã trộn, chế độ quyền phiên và các rule deny `Read`/`Edit` (cũng rào luôn
 * quyền truy cập tệp của lệnh). Chuẩn hóa đường dẫn (`realpathSync`) được memoize theo
 * snapshot settings để settings không đổi sẽ không chạy lại phân giải hệ thống tệp.
 */
export function sandboxConfigFromSettings(
  snapshot: PermissionSettingsSnapshot,
  mode: PermissionMode,
  workspace: string,
  home: string,
): SandboxConfig {
  let byRoots = SANDBOX_PATHS_CACHE.get(snapshot);
  if (!byRoots) {
    byRoots = new Map();
    SANDBOX_PATHS_CACHE.set(snapshot, byRoots);
  }
  const rootKey = `${workspace}\0${home}`;
  let paths = byRoots.get(rootKey);
  if (!paths) {
    paths = {
      // Seatbelt so khớp trên đường dẫn thực: thư mục chưa tồn tại sẽ không cấp quyền gì.
      additionalDirectories: snapshot.additionalDirectories.flatMap(directory => {
        try {
          return [realpathSync.native(directory)];
        } catch {
          return [];
        }
      }),
      denyRead: sandboxPathGlobs(snapshot.rules.deny, 'Read', workspace, home),
      denyWrite: sandboxPathGlobs(snapshot.rules.deny, 'Edit', workspace, home),
      hasReadRestrictions: [...snapshot.rules.deny, ...snapshot.rules.ask].some(rule => /^Read(?:\(|$)/.test(rule)),
    };
    byRoots.set(rootKey, paths);
  }
  return {
    enabled: snapshot.sandbox.enabled,
    autoAllowBash: snapshot.sandbox.autoAllowBashIfSandboxed,
    excludedCommands: snapshot.sandbox.excludedCommands,
    allowUnsandboxed: snapshot.sandbox.allowUnsandboxedCommands,
    additionalDirectories: paths.additionalDirectories,
    network: true,
    permissionMode: mode,
    denyRead: paths.denyRead,
    denyWrite: paths.denyWrite,
    hasReadRestrictions: paths.hasReadRestrictions,
  };
}
