import {expect, test} from 'bun:test';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

for (const nodeEnv of [undefined, 'production', 'test']) {
  test(`CLI loads the expected React and reconciler builds with NODE_ENV=${nodeEnv ?? 'unset'}`, async () => {
    const env = {...process.env};
    if (nodeEnv === undefined) delete env.NODE_ENV;
    else env.NODE_ENV = nodeEnv;
    const root = new URL('../../../', import.meta.url);
    const script = `
      process.argv = [process.execPath, 'apps/cli/src/index.ts', '--version'];
      await import(${JSON.stringify(new URL('apps/cli/src/index.ts', root).href)});
      const {dialogFixture} = await import(${JSON.stringify(new URL('apps/tui/src/ink/features/picker/test-fixture.ts', root).href)});
      const {runInkTui} = await import(${JSON.stringify(new URL('apps/tui/src/ink/runtime.tsx', root).href)});
      await runInkTui({client: dialogFixture().client});
      console.log(JSON.stringify({env: process.env.NODE_ENV, modules: Object.keys(require.cache).filter(path => /(?:react|react-reconciler)\\/cjs\\//.test(path))}));
    `;
    const workspace = mkdtempSync(join(tmpdir(), 'cosmew-production-react-'));
    try {
      for (const cwd of [fileURLToPath(root), workspace]) {
        const child = Bun.spawn([process.execPath, '--config=/dev/null', '--no-env-file', '--eval', script], {
          cwd,
          env,
          stdout: 'pipe',
          stderr: 'pipe',
        });
        const [stdout, stderr, exit] = await Promise.all([
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
          child.exited,
        ]);
        expect(stderr).toBe('');
        expect(exit).toBe(0);
        expect(stdout).toContain('Non-TTY preview');
        const loaded = JSON.parse(stdout.trim().split('\n').at(-1)!);
        const build = nodeEnv === 'test' ? 'development' : 'production';
        expect(loaded.env).toBe(nodeEnv ?? 'production');
        expect(loaded.modules.some((path: string) => path.endsWith(`/react.${build}.js`))).toBe(true);
        expect(loaded.modules.some((path: string) => path.endsWith(`/react-reconciler.${build}.js`))).toBe(true);
        expect(
          loaded.modules.some((path: string) =>
            path.includes(build === 'production' ? '.development.' : '.production.'),
          ),
        ).toBe(false);
      }
    } finally {
      rmSync(workspace, {recursive: true, force: true});
    }
  });
}
