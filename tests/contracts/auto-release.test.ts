import {expect, test} from 'bun:test';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {mainVersion, releaseChangelog} from '../../scripts/auto-release';
import {extractReleaseNotes} from '../../scripts/release-notes';

test('stable releases increment the highest patch and retries reuse the same tag', () => {
  expect(mainVersion('0.5.1', '0.5.1')).toBe('0.5.2');
  expect(mainVersion('0.5.1', '0.5.9')).toBe('0.5.10');
  expect(mainVersion('0.6.0', '0.5.9')).toBe('0.6.0');
  expect(mainVersion('0.6.0-beta.1', '0.5.9')).toBe('0.6.0-beta.1');
  expect(mainVersion('0.5.1', '0.5.9', '0.5.10')).toBe('0.5.10');
});

test('release notes retain history and do not repeat pending items from the last tag', () => {
  const prior = '## [Unreleased]\n- old\n## [0.5.1]\n- first\n';
  const current = prior.replace('- old', '- new\n- old');
  const generate = (source: string) => releaseChangelog(source, prior, '0.5.2', '2026-12-13', '- commit');
  expect(extractReleaseNotes(generate(current), '0.5.2')).toBe('- new');
  expect(extractReleaseNotes(generate(prior), '0.5.2')).toBe('- commit');
  expect(extractReleaseNotes(generate(current), '0.5.1')).toBe('- first');
  expect(generate(generate(current))).toBe(generate(current));
  expect(() => releaseChangelog(prior, prior, '0.5.2', '2026-12-13', '')).toThrow();
});

test('a main push prepares both binaries, retries a partial publish and skips a completed one', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'cosmew-release-'));
  const git = (...args: string[]) => execFileSync('git', args, {cwd});
  const write = (path: string, contents: string) => writeFileSync(join(cwd, path), contents);
  const read = (path: string) => readFileSync(join(cwd, path), 'utf8');
  const script = new URL('../../scripts/auto-release.ts', import.meta.url).href;
  const run = (exists: boolean, env: Record<string, string> = {}) => {
    write('output', '');
    const result = Bun.spawnSync(
      [process.execPath, '--eval', `import {plan} from ${JSON.stringify(script)}; await plan(async () => ${exists});`],
      {
        cwd,
        env: {
          ...process.env,
          GITHUB_EVENT_NAME: 'push',
          GITHUB_REF: 'refs/heads/main',
          GITHUB_REF_TYPE: 'branch',
          GITHUB_OUTPUT: 'output',
          GITHUB_STEP_SUMMARY: 'summary',
          ...env,
        },
      },
    );
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    return read('output');
  };
  try {
    git('init', '-q');
    for (const app of ['cli', 'tui']) {
      mkdirSync(join(cwd, 'apps', app), {recursive: true});
      write('apps/' + app + '/package.json', '{"version":"0.5.1"}\n');
    }
    git('add', 'apps');
    const commit = (msg: string) =>
      git(
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.org',
        '-c',
        'commit.gpgsign=false',
        'commit',
        '-qm',
        msg,
      );
    commit('base');
    git('tag', 'v0.5.1');
    write('CHANGELOG.md', '## [Unreleased]\n- new\n');
    git('add', 'CHANGELOG.md');
    commit('new');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    expect(run(false)).toContain('version=0.5.2\ntag=v0.5.2\nskip=false\nprevious=v0.5.1');
    for (const app of ['cli', 'tui']) expect(JSON.parse(read('apps/' + app + '/package.json')).version).toBe('0.5.2');
    expect(extractReleaseNotes(read('CHANGELOG.md'), '0.5.2')).toBe('- new');
    git('restore', 'apps', 'CHANGELOG.md');
    expect(() => run(true)).toThrow('tag is missing');
    git('tag', 'v0.5.2');
    expect(run(true)).toContain('skip=true');
    expect(run(false)).toContain('version=0.5.2\ntag=v0.5.2\nskip=false');
    git('restore', 'apps', 'CHANGELOG.md');
    expect(run(true, {GITHUB_EVENT_NAME: 'workflow_dispatch'})).toContain('version=0.5.1\ntag=v0.5.1\nskip=false');
    expect(() =>
      run(false, {GITHUB_REF_TYPE: 'tag', GITHUB_REF: 'refs/tags/v0.6.0', GITHUB_REF_NAME: 'v0.6.0'}),
    ).toThrow('must match');
    write('apps/tui/package.json', '{"version":"0.4.0"}');
    expect(() => run(false)).toThrow('matching SemVer');
  } finally {
    rmSync(cwd, {recursive: true, force: true});
  }
}, 30000);
