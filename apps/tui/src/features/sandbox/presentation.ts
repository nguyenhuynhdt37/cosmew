import type {SandboxDependenciesReport} from '@cosmew/contracts';
import type {StudioMetaRow} from '../../ui/layout/studio-chrome';
import type {SandboxConfigRow, SandboxDepStatus, SandboxProblem, SandboxSnapshot} from './types';

export function buildConfigRows(current: SandboxSnapshot): SandboxConfigRow[] {
  return [
    {text: 'Excluded commands', heading: true},
    ...(current.excludedCommands.length
      ? current.excludedCommands.map(value => ({text: `  • ${value}`}))
      : [{text: '  (none configured)', muted: true}]),
    {text: 'Allowed network domains', heading: true},
    ...(current.allowedDomains.length
      ? current.allowedDomains.map(value => ({text: `  • ${value}`}))
      : [{text: '  (none configured)', muted: true}]),
  ];
}

export function buildDependencyProblem(
  depStatus: SandboxDepStatus,
  depReport: SandboxDependenciesReport | null,
  hasMissingDep: boolean,
  sandboxEnabled: boolean,
): SandboxProblem | undefined {
  if (depStatus === 'error') {
    return {
      title: 'Sandbox dependency check failed',
      explanation: 'Could not inspect host sandbox binaries. Open the Mode tab to adjust sandbox enforcement.',
      tone: 'error',
    };
  }
  if (hasMissingDep && depReport) {
    const missing = depReport.items
      .filter(item => !item.ok)
      .map(item => item.name)
      .join(', ');
    return {
      title: `Missing sandbox dependencies: ${missing}`,
      explanation:
        'Install the missing host tools listed above before enforcing strict sandboxing, or switch modes in the Mode tab.',
      tone: 'warning',
    };
  }
  if (!sandboxEnabled) {
    return {
      title: 'Sandbox is disabled',
      explanation: 'Host dependencies are checked, but OS sandboxing is currently off. Open the Mode tab to enable it.',
      tone: 'warning',
    };
  }
  return undefined;
}

export function buildSandboxSummaryRows(current: SandboxSnapshot): StudioMetaRow[] {
  return [
    {
      label: 'Sandbox',
      value: current.enabled ? 'Enabled' : 'Disabled',
      tone: current.enabled ? 'success' : 'warning',
    },
    {
      label: 'Auto-allow',
      value: current.autoAllowBashIfSandboxed ? 'Enabled' : 'Disabled',
      tone: current.autoAllowBashIfSandboxed ? 'success' : 'foregroundMuted',
    },
    {
      label: 'Fallback',
      value: current.allowUnsandboxedCommands ? 'Allowed' : 'Strict',
      tone: current.allowUnsandboxedCommands ? 'warning' : 'success',
    },
    {label: 'Excluded', value: String(current.excludedCommands.length), tone: 'info'},
    {label: 'Allowed domains', value: String(current.allowedDomains.length), tone: 'info'},
  ];
}

export function buildProtectionMatrixRows(activeTab: number, activeCursor: number): StudioMetaRow[] {
  if (activeTab === 0) {
    if (activeCursor === 0) {
      return [
        {label: 'Filesystem write', value: 'Workspace + additional dirs only', tone: 'success'},
        {label: 'Protected paths', value: '.git, .cosmew, ~/.ssh, ~/.aws, keychain', tone: 'info'},
        {label: 'Network access', value: 'Loopback proxy (allowedDomains only)', tone: 'success'},
        {label: 'Prompt behavior', value: 'Auto-allow sandboxed Bash (deny/ask apply)', tone: 'success'},
      ];
    }
    if (activeCursor === 1) {
      return [
        {label: 'Filesystem write', value: 'Workspace + additional dirs only', tone: 'success'},
        {label: 'Protected paths', value: '.git, .cosmew, ~/.ssh, ~/.aws, keychain', tone: 'info'},
        {label: 'Network access', value: 'Loopback proxy (allowedDomains only)', tone: 'success'},
        {label: 'Prompt behavior', value: 'Ask before every shell command', tone: 'info'},
      ];
    }
    return [
      {label: 'Filesystem write', value: 'Unrestricted (standard OS permissions)', tone: 'warning'},
      {label: 'Protected paths', value: '.git, .cosmew, secrets (tool guards only)', tone: 'warning'},
      {label: 'Network access', value: 'Direct host network access', tone: 'warning'},
      {label: 'Prompt behavior', value: 'Ask before every shell command', tone: 'foregroundMuted'},
    ];
  }
  if (activeCursor === 0) {
    return [
      {label: 'Filesystem write', value: 'Host permissions if user approves escape', tone: 'warning'},
      {label: 'Protected paths', value: '.git, .cosmew, ~/.ssh, ~/.aws, keychain', tone: 'info'},
      {label: 'Network access', value: 'Direct host network on approved escape', tone: 'warning'},
      {label: 'Prompt behavior', value: 'Always prompt NO SANDBOX (no Always)', tone: 'warning'},
    ];
  }
  return [
    {label: 'Filesystem write', value: 'Workspace + additional dirs only', tone: 'success'},
    {label: 'Protected paths', value: '.git, .cosmew, ~/.ssh, ~/.aws, keychain', tone: 'info'},
    {label: 'Network access', value: 'Loopback proxy only (no escape)', tone: 'success'},
    {label: 'Prompt behavior', value: 'Reject dangerouslyDisableSandbox requests', tone: 'success'},
  ];
}

export function sandboxOptionSummary(tab: number, cursor: number): string {
  if (tab === 0) {
    if (cursor === 0) {
      return 'Runs Bash inside OS sandbox and automatically allows sandboxed commands without prompting (explicit deny/ask rules still apply).';
    }
    if (cursor === 1) {
      return 'Runs Bash inside OS sandbox for filesystem & network isolation while keeping regular confirmation prompts.';
    }
    return 'Disables OS sandboxing; every shell command falls back to standard permission prompts.';
  }
  return cursor === 0
    ? 'Permits commands explicitly marked as dangerouslyDisableSandbox after user approval.'
    : 'Blocks any command attempting to bypass the sandbox.';
}
