import {describe, expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ignoredDirectories, WorkspaceRoot} from '@cosmew/workspace';

describe('ignoredDirectories', () => {
  test('one path beyond a symlink does not un-ignore the rest of the batch', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'cosmew-ignored-')));
    try {
      Bun.spawnSync(['git', 'init', '-q'], {cwd: root});
      writeFileSync(join(root, '.gitignore'), 'hidden/\n');
      mkdirSync(join(root, 'hidden', 'skills'), {recursive: true});
      mkdirSync(join(root, 'visible'));
      mkdirSync(join(root, 'target', 'inner'), {recursive: true});
      symlinkSync(join(root, 'target'), join(root, 'link'));
      const result = ignoredDirectories(new WorkspaceRoot(root), ['link/inner', 'hidden', 'visible']);
      expect(result.has('hidden')).toBe(true);
      expect(result.has('visible')).toBe(false);
    } finally {
      rmSync(root, {recursive: true, force: true});
    }
  });
});
