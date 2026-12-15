export interface ReadPolicyContext {
  /** Absolute path of Cosmew's own state directory (credentials metadata, sessions). */
  stateDirectory?: string;
}

export interface ExecSandbox {
  mode: 'read-only' | 'workspace-write' | 'danger-full-access';
  /** The command runs outside the OS sandbox (sandbox disabled, excluded command or approved escape). */
  unsandboxed?: boolean;
}

export interface ExecPolicyContext extends ReadPolicyContext {
  /** Effective sandbox requested for this command. */
  sandbox?: ExecSandbox;
  /** The model asked for `dangerouslyDisableSandbox` while the sandbox is enabled. */
  escalation?: boolean;
  /** `sandbox.allowUnsandboxedCommands` is not false. */
  unsandboxedAllowed?: boolean;
  /** `sandbox.autoAllowBashIfSandboxed`; default true. */
  autoAllow?: boolean;
  /** The command matched `sandbox.excludedCommands` (it runs outside the sandbox). */
  excluded?: boolean;
  /** Codex-style classification (ADR 0040), used for display and rule segments. */
  classification?: {dangerous: string | null; parserUnavailable?: boolean};
}

export interface WritePolicyContext extends ReadPolicyContext {
  /**
   * The path lies in a writable root (the working directory or `additionalDirectories`). Writes
   * there follow the permission mode; the read-only analysis profile of a subagent has none.
   * Defaults to true.
   */
  writable?: boolean;
}
