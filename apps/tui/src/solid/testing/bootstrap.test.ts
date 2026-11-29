import {expect, test} from 'bun:test';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';

const root = fileURLToPath(new URL('../../../../../', import.meta.url));
test('CLI compiler bootstrap uses Solid and works outside the repository cwd', async () => {
  const source = `
    process.env.NODE_ENV = 'production';
    await import(${JSON.stringify(root + 'apps/tui/src/solid/plugin.ts')});
    const solid = await import(${JSON.stringify(import.meta.resolve('solid-js'))});
    const browser = await import(${JSON.stringify(import.meta.resolve('solid-js/dist/solid.js'))});
    if (solid.createSignal !== browser.createSignal)
      throw new Error('CLI loaded the Solid server runtime');
    const {testRender} = await import(${JSON.stringify(import.meta.resolve('@opentui/solid'))});
    const {CompilerFixture} = await import(${JSON.stringify(root + 'apps/tui/src/solid/testing/compiler-fixture.tsx')});
    const view = await testRender(CompilerFixture, {width:40,height:4,consoleMode:'disabled'});
    await view.flush();
    if (!view.captureCharFrame().includes('Solid')) throw new Error('Solid initial frame');
    await view.mockInput.pressKeys(['x']); await view.flush();
    if (!view.captureCharFrame().includes('reactive')) throw new Error('Solid signals');
    await view.dispose();
    const {dialogFixture} = await import(${JSON.stringify(root + 'apps/tui/src/core/features/picker/test-fixture.ts')});
    const {runInteractiveTui} = await import(${JSON.stringify(root + 'apps/tui/src/runtime.tsx')});
    const {client} = dialogFixture();
    const {Writable, Readable} = await import('node:stream');
    let frame = '';
    await runInteractiveTui({client, stdin:new Readable({read(){}}), stdout:new Writable({write(chunk,_encoding,done){frame+=chunk;done();}})});
    if (!frame.includes('Cosmew')) throw new Error('Solid preview frame');
    console.log('Solid reactive + deterministic preview');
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
  expect(stdout).toContain('Solid reactive + deterministic preview');
});
