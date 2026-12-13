import {execFileSync} from 'node:child_process';
import {appendFileSync, readFileSync, writeFileSync} from 'node:fs';
import {extractReleaseNotes} from './release-notes.ts';

const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const manifests = ['apps/cli/package.json', 'apps/tui/package.json'];
const git = (...args: string[]) => execFileSync('git', args, {encoding: 'utf8'}).trim();

export function mainVersion(base: string, latest?: string, current?: string): string {
  // A retry must finish the existing release, even if only some binaries reached npm.
  if (current) return current;
  if (!latest || !stable.test(base) || Bun.semver.order(base, latest) > 0) return base;
  const [major, minor, patch] = latest.split('.');
  return `${major}.${minor}.${Number(patch) + 1}`;
}

export function releaseChangelog(source: string, previous: string, version: string, date: string, commits: string) {
  if (extractReleaseNotes(source, version)) return source;
  const pending = extractReleaseNotes(source, 'Unreleased');
  const old = extractReleaseNotes(previous, 'Unreleased');
  // The previous CI run never committed its generated notes back to main.
  const priorLines = new Set(old?.split('\n'));
  const additions = pending?.split('\n').filter(line => line.startsWith('- ') && !priorLines.has(line));
  const notes = old ? additions?.join('\n') : pending;
  const body = notes || commits.trim();
  if (!body) throw new Error('No changes to describe for the automatic release.');
  const heading = '## [Unreleased]';
  const lines = source.split(/\r?\n/);
  const start = lines.indexOf(heading);
  if (start < 0) throw new Error('Missing ## [Unreleased] in CHANGELOG.md');
  const end = lines.findIndex((line, i) => i > start && line.startsWith('## '));
  lines.splice(start + 1, (end === -1 ? lines.length : end) - start - 1, '', `## [${version}] - ${date}`, '', body, '');
  return lines.join('\n');
}

function applyVersion(version: string, previousTag?: string) {
  if (!stable.test(version)) throw new Error('Automatic releases require a stable version.');
  for (const path of manifests) {
    const pkg = JSON.parse(readFileSync(path, 'utf8'));
    writeFileSync(path, JSON.stringify({...pkg, version}, null, 2) + '\n');
  }
  if (!previousTag) return; // Binary builds only need the manifests.
  const previous = git('ls-tree', '--name-only', previousTag, '--', 'CHANGELOG.md')
    ? git('show', previousTag + ':CHANGELOG.md')
    : '';
  const commits = git('log', '--first-parent', '--format=- %s (%h)', previousTag + '..HEAD');
  const date = git('show', '-s', '--format=%cs', 'HEAD');
  const notes = releaseChangelog(readFileSync('CHANGELOG.md', 'utf8'), previous, version, date, commits);
  writeFileSync('CHANGELOG.md', notes);
}

async function published(version: string) {
  const response = await fetch(`https://registry.npmjs.org/cosmew/${version}?t=${Date.now()}`, {
    headers: {'cache-control': 'no-cache'},
    signal: AbortSignal.timeout(20000),
  });
  if (response.status === 404) return false;
  if (response.status !== 200) throw new Error(`npm registry returned HTTP ${response.status}`);
  return true;
}

export async function plan(isPublished = published) {
  const env = process.env;
  const [cli, tui] = manifests.map(path => JSON.parse(readFileSync(path, 'utf8')).version);
  if (typeof cli !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(cli) || cli !== tui) {
    throw new Error('CLI and TUI must have matching SemVer versions.');
  }
  const push = env.GITHUB_EVENT_NAME === 'push';
  const main = push && env.GITHUB_REF === 'refs/heads/main';
  const tag = push && env.GITHUB_REF_TYPE === 'tag';
  let version = cli;
  let previousTag = '';
  let tagged = false;
  if (main && stable.test(cli)) {
    const tags = git('tag', '--sort=-version:refname', '--list', 'v*')
      .split('\n')
      .filter(t => stable.test(t.slice(1)));
    const sameCommit = new Set(git('tag', '--points-at', 'HEAD').split('\n'));
    const current = tags.find(t => sameCommit.has(t));
    tagged = Boolean(current);
    const previous = tags.find(
      t => !sameCommit.has(t) && (!current || Bun.semver.order(t.slice(1), current.slice(1)) < 0),
    );
    version = mainVersion(cli, previous?.slice(1), current?.slice(1));
    if (version !== cli) previousTag = previous ?? '';
    if (!current && git('rev-parse', 'origin/main') !== git('rev-parse', 'HEAD')) {
      throw new Error('A later main commit is available. Run Release on the latest main commit.');
    }
  } else if (tag ? env.GITHUB_REF_NAME !== 'v' + cli : env.INPUT_VERSION && env.INPUT_VERSION !== cli) {
    throw new Error('The requested version must match the CLI and TUI manifests.');
  }
  const skip = push && (await isPublished(version));
  if (skip && main && stable.test(cli) && !tagged) {
    throw new Error(`cosmew@${version} already exists on npm but its tag is missing. Check GitHub tags.`);
  }
  if (!skip && previousTag) applyVersion(version, previousTag);
  const message = skip ? `cosmew@${version} already published, skipping` : `Preparing cosmew@${version}`;
  console.log(message);
  appendFileSync(env.GITHUB_STEP_SUMMARY!, message + '\n');
  appendFileSync(env.GITHUB_OUTPUT!, `version=${version}\ntag=v${version}\nskip=${skip}\nprevious=${previousTag}\n`);
}

if (import.meta.main) {
  if (process.argv[2] === 'plan') await plan();
  else if (process.argv[2] === 'apply') applyVersion(process.env.VERSION!, process.env.PREVIOUS_TAG);
  else throw new Error('Expected plan or apply');
}
