import {expect, test} from 'bun:test';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';

const root = fileURLToPath(new URL('../../../../../', import.meta.url));
test('CLI compiler bootstrap coexists with React and works outside the repository cwd', async () => {
  const source = `
    process.env.NODE_ENV = 'production';
    await import(${JSON.stringify(root + 'apps/tui/src/solid/plugin.ts')});
    await import(${JSON.stringify(root + 'apps/cli/src/production-jsx.ts')});
    const {testRender} = await import(${JSON.stringify(import.meta.resolve('@opentui/solid'))});
    const {CompilerFixture} = await import(${JSON.stringify(root + 'apps/tui/src/solid/testing/compiler-fixture.tsx')});
    const view = await testRender(CompilerFixture, {width:40,height:4,consoleMode:'disabled'});
    await view.flush();
    if (!view.captureCharFrame().includes('Solid')) throw new Error('Solid initial frame');
    await view.mockInput.pressKeys(['x']); await view.flush();
    if (!view.captureCharFrame().includes('reactive')) throw new Error('Solid signals');
    await view.dispose();
    const {dialogFixture} = await import(${JSON.stringify(root + 'apps/tui/src/ink/features/picker/test-fixture.ts')});
    const {runInkTui} = await import(${JSON.stringify(root + 'apps/tui/src/ink/runtime.tsx')});
    const {client} = dialogFixture();
    const {Writable, Readable} = await import('node:stream');
    let frame = '';
    await runInkTui({client, stdin:new Readable({read(){}}), stdout:new Writable({write(chunk,_encoding,done){frame+=chunk;done();}})});
    if (!frame.includes('Cosmew')) throw new Error('React production frame');
    console.log('Solid reactive + React production');
  `;
  const child = Bun.spawn([process.execPath, '--config=/dev/null', '--no-env-file', '-e', source], {
    cwd: tmpdir(),
    env: {...process.env, NODE_ENV: 'production'},
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  expect(stderr).not.toContain('jsxDEV');
  expect({code, stderr}).toEqual({code: 0, stderr: ''});
  expect(stdout).toContain('Solid reactive + React production');
});
