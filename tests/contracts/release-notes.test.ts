import {describe, expect, test} from 'bun:test';
import {join} from 'node:path';

import {extractReleaseNotes} from '../../scripts/release-notes';

const root = join(import.meta.dir, '..', '..');

describe('release notes from CHANGELOG.md', () => {
  const sample = [
    '# Changelog',
    '',
    '## [Unreleased]',
    '',
    '- pending change',
    '',
    '## [1.2.0] - 2026-01-02',
    '',
    '### Sửa lỗi',
    '',
    '- fixed a thing',
    '',
    '## [1.1.0] - 2026-01-01',
    '',
    '### Sửa lỗi',
    '',
    '## [1.0.0]',
    '- first',
  ].join('\n');

  test('returns only the requested section, up to the next version heading', () => {
    expect(extractReleaseNotes(sample, '1.2.0')).toBe('### Sửa lỗi\n\n- fixed a thing');
    expect(extractReleaseNotes(sample, '1.0.0')).toBe('- first');
  });

  test('refuses a missing version, a prefix match, and a section with only headings', () => {
    expect(extractReleaseNotes(sample, '9.9.9')).toBeUndefined();
    expect(extractReleaseNotes(sample, '1.2')).toBeUndefined();
    expect(extractReleaseNotes(sample, '1.1.0')).toBeUndefined();
  });

  test('the version in apps/cli/package.json has a non-empty changelog entry', async () => {
    const {version} = (await Bun.file(join(root, 'apps/cli/package.json')).json()) as {version: string};
    const changelog = await Bun.file(join(root, 'CHANGELOG.md')).text();
    expect(extractReleaseNotes(changelog, version)).toBeDefined();
  });
});
