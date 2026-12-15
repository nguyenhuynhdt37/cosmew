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
 * The sandbox configuration the tool dispatcher reads for every call (ADR 0061), derived from the
 * merged settings, the session permission mode and the `Read`/`Edit` deny rules (which also fence
 * the commands' own file access). Path canonicalization (`realpathSync`) is memoized per settings
 * snapshot so unchanged settings never re-run filesystem resolution.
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
      // Seatbelt matches real paths: a directory that does not exist (yet) grants nothing.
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
