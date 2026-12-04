import {describe, expect, spyOn, test} from 'bun:test';
import {mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AgentDefinitionCatalog, ignoredDirectories, SkillCatalog, WorkspaceRoot} from '@cosmew/workspace';

describe('ignoredDirectories', () => {
  test('a non-repository needs only one Git check and still excludes vendored directories', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'cosmew-ignored-')));
    const spawn = spyOn(Bun, 'spawnSync');
    try {
      expect(ignoredDirectories(new WorkspaceRoot(root), ['a', 'b', 'nested/node_modules'])).toEqual(
        new Set(['nested/node_modules']),
      );
      expect(spawn).toHaveBeenCalledTimes(1);
    } finally {
      spawn.mockRestore();
      rmSync(root, {recursive: true, force: true});
    }
  });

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

describe('catalog ignore checks', () => {
  const checkIgnoreCalls = (spawn: {mock: {calls: unknown[][]}}) =>
    spawn.mock.calls.filter(call => Array.isArray(call[0]) && call[0].includes('check-ignore')).length;

  test('skills and agents spawn no Git ignore check without project roots, and still check existing ones', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'cosmew-catalog-ignore-')));
    const project = join(root, 'project'),
      home = join(root, 'home');
    mkdirSync(join(home, '.cosmew', 'skills', 'mine'), {recursive: true});
    writeFileSync(join(home, '.cosmew', 'skills', 'mine', 'SKILL.md'), '---\nname: mine\ndescription: d\n---\nbody');
    mkdirSync(join(home, '.cosmew', 'agents'), {recursive: true});
    writeFileSync(join(home, '.cosmew', 'agents', 'helper.md'), '---\nname: helper\ndescription: d\n---\nbody');
    mkdirSync(project);
    expect(Bun.spawnSync(['git', 'init', '-q', project]).exitCode).toBe(0);
    const spawn = spyOn(Bun, 'spawnSync');
    try {
      const workspace = new WorkspaceRoot(project);
      const skills = new SkillCatalog({workspace, home});
      const agents = new AgentDefinitionCatalog({workspace, home});
      expect(skills.report().skills.map(skill => skill.name)).toContain('mine');
      expect(agents.report().definitions.map(agent => agent.name)).toContain('helper');
      expect(checkIgnoreCalls(spawn)).toBe(0);

      writeFileSync(join(project, '.gitignore'), '.claude/\n');
      mkdirSync(join(project, '.claude', 'skills', 'hidden'), {recursive: true});
      writeFileSync(
        join(project, '.claude', 'skills', 'hidden', 'SKILL.md'),
        '---\nname: hidden\ndescription: d\n---\nx',
      );
      mkdirSync(join(project, '.claude', 'agents'), {recursive: true});
      writeFileSync(join(project, '.claude', 'agents', 'secret.md'), '---\nname: secret\ndescription: d\n---\nx');
      mkdirSync(join(project, '.cosmew', 'skills', 'shown'), {recursive: true});
      writeFileSync(
        join(project, '.cosmew', 'skills', 'shown', 'SKILL.md'),
        '---\nname: shown\ndescription: d\n---\nx',
      );
      skills.reload();
      agents.reload();
      const names = skills.report().skills.map(skill => skill.name);
      expect(names).toContain('shown');
      expect(names).not.toContain('hidden');
      expect(agents.report().definitions.map(agent => agent.name)).not.toContain('secret');
      expect(checkIgnoreCalls(spawn)).toBeGreaterThanOrEqual(2);
    } finally {
      spawn.mockRestore();
      rmSync(root, {recursive: true, force: true});
    }
  });
});
