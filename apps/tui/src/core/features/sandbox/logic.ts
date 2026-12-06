import type {PermissionSettingsSnapshot, SandboxDependenciesReport, SandboxSettingsPatch} from '@cosmew/contracts';
export const SANDBOX_TABS = ['Mode', 'Dependencies', 'Overrides', 'Config'] as const;
export const SANDBOX_MODES: readonly {label: string; patch: SandboxSettingsPatch}[] = [
  {label: 'Sandbox commands, with auto-allow', patch: {enabled: true, autoAllowBashIfSandboxed: true}},
  {label: 'Sandbox commands, with regular permissions', patch: {enabled: true, autoAllowBashIfSandboxed: false}},
  {label: 'No sandbox', patch: {enabled: false, autoAllowBashIfSandboxed: false}},
];
export function activeSandboxMode(sandbox: PermissionSettingsSnapshot['sandbox']): number {
  return !sandbox.enabled ? 2 : sandbox.autoAllowBashIfSandboxed ? 0 : 1;
}

export type SandboxDepName = SandboxDependenciesReport['items'][number]['name'];

export function dependencyBinaryName(name: SandboxDepName): string {
  switch (name) {
    case 'seatbelt':
      return 'sandbox-exec';
    case 'ripgrep':
      return 'rg';
    case 'bwrap':
      return 'bwrap';
    case 'socat':
      return 'socat';
  }
}

export function dependencyInstallHints(report: SandboxDependenciesReport): string[] {
  const missing = report.items.filter(item => !item.ok).map(item => item.name);
  if (!missing.length) return [];
  if (report.platform === 'darwin') {
    const hints: string[] = [];
    if (missing.includes('ripgrep')) hints.push('Install missing tools: brew install ripgrep');
    if (missing.includes('seatbelt'))
      hints.push('sandbox-exec (/usr/bin/sandbox-exec) is part of the macOS base system.');
    return hints;
  }
  if (report.platform === 'linux') {
    const packages = missing.map(name => (name === 'bwrap' ? 'bubblewrap' : name));
    return [`Install missing tools: sudo apt install ${packages.join(' ')}`];
  }
  if (report.platform === 'win32') {
    if (missing.includes('ripgrep')) return ['Install missing tools: winget install BurntSushi.ripgrep.MSVC'];
    return [];
  }
  return [`Install missing tools: ${missing.join(', ')}`];
}

export interface DependencyDisplayEntry {
  glyph?: '✔' | '✘' | '⚠';
  text: string;
  tone: 'success' | 'error' | 'warning' | 'info' | 'foregroundMuted';
}

export function dependencyEntries(report: SandboxDependenciesReport): DependencyDisplayEntry[] {
  const missing = report.items.filter(item => !item.ok).map(item => item.name);
  const items: DependencyDisplayEntry[] = report.items.map(item => ({
    glyph: item.ok ? '✔' : '✘',
    text: `${item.name}: ${item.ok ? 'ok' : 'missing'} (${dependencyBinaryName(item.name)})${item.detail ? ` · ${item.detail}` : ''}`,
    tone: item.ok ? 'success' : 'error',
  }));
  const summary: DependencyDisplayEntry = missing.length
    ? {text: `Sandbox dependencies not available: ${missing.join(', ')}`, tone: 'warning'}
    : report.items.length
      ? {text: 'All sandbox dependencies available.', tone: 'success'}
      : {text: `Sandbox dependencies unavailable on ${report.platform}.`, tone: 'warning'};
  const hints: DependencyDisplayEntry[] = dependencyInstallHints(report).map(hint => ({
    text: hint,
    tone: 'info',
  }));
  return [...items, summary, ...hints];
}

export function dependencyRows(report: SandboxDependenciesReport): string[] {
  const missing = report.items.filter(item => !item.ok).map(item => item.name);
  return [
    ...report.items.map(item => `${item.name}: ${item.ok ? 'ok' : 'missing'}${item.detail ? ` · ${item.detail}` : ''}`),
    ...(missing.length
      ? [`Sandbox dependencies not available: ${missing.join(', ')}`]
      : report.items.length
        ? ['All sandbox dependencies available.']
        : [`Sandbox dependencies unavailable on ${report.platform}.`]),
  ];
}
