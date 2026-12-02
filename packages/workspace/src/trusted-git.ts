import {realpathSync, statSync} from 'node:fs';
import {isAbsolute, join, relative} from 'node:path';

export function trustedGitExecutable(root: string): string | undefined {
  if (process.platform !== 'win32') return '/usr/bin/git';
  const workspace = realpathSync.native(root);
  const outside = (path: string) => {
    const delta = relative(workspace, path);
    return isAbsolute(delta) || delta === '..' || delta.startsWith('..\\');
  };
  const installed = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']]
    .filter((path): path is string => !!path)
    .map(path => join(path, 'Git', 'cmd'));
  const search = (process.env.PATH ?? process.env.Path ?? '')
    .split(';')
    .map(path => path.trim().replace(/^"(.*)"$/, '$1'));
  for (const directory of [...installed, ...search]) {
    if (!/^[a-z]:[\\/]/i.test(directory) || !outside(directory)) continue;
    try {
      const physical = realpathSync.native(directory);
      if (!outside(physical)) continue;
      const executable = realpathSync.native(join(physical, 'git.exe'));
      if (outside(executable) && statSync(executable).isFile()) return executable;
    } catch {
      // The next installed location may have Git.
    }
  }
}

export const gitEnvironment = () => ({
  PATH: '/usr/bin:/bin',
  GIT_OPTIONAL_LOCKS: '0',
  GIT_NO_LAZY_FETCH: '1',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
  ...(process.platform === 'win32' ? {SystemRoot: process.env.SystemRoot} : {}),
  GIT_TERMINAL_PROMPT: '0',
  GIT_PAGER: 'cat',
  LC_ALL: 'C',
});
export const gitArgs = (request: {args: string[]; overrides?: string[]}) => [
  '--no-pager',
  '--literal-pathspecs',
  '-c',
  'core.fsmonitor=false',
  '-c',
  `core.hooksPath=${process.platform === 'win32' ? 'NUL' : '/dev/null'}`,
  '-c',
  'safe.bareRepository=explicit',
  '-c',
  'core.quotePath=false',
  '-c',
  'protocol.allow=never',
  ...(request.overrides ?? []),
  ...request.args,
];
