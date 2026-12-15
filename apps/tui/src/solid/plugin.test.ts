import {expect, test} from 'bun:test';
import {chmod, mkdtemp, readdir, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {transformSolidJsx, solidSourceFilter} from './plugin';
import {SolidCompiler, solidCacheDirectory} from './compiler';

test('Solid compiler covers all TUI TSX and excludes other apps', async () => {
  expect(solidSourceFilter.test('/repo/apps/tui/src/solid/ui/text.tsx')).toBe(true);
  expect(solidSourceFilter.test('/repo/apps/tui/src/view.tsx')).toBe(true);
  expect(solidSourceFilter.test('/repo/apps/tui/src/solid/plugin.ts')).toBe(false);
  expect(solidSourceFilter.test('/repo/apps/cli/src/view.tsx')).toBe(false);
  const output = await transformSolidJsx('const View = () => <text>Hello</text>', '/repo/apps/tui/src/solid/view.tsx');
  expect(output).toContain('@opentui/solid');
  expect(output).toContain('createElement');
  expect(output).not.toContain('jsxDEV');
});

test('Solid imports resolve to the client module, with shared reactive identity', async () => {
  const solid = await import('solid-js');
  const browser = (await import('solid-js/dist/' + 'solid.js')) as typeof solid;
  expect(solid.createSignal).toBe(browser.createSignal);
  const seen: number[] = [];
  solid.createRoot(dispose => {
    const [value, setValue] = solid.createSignal(0);
    solid.createComputed(() => seen.push(value()));
    setValue(1);
    dispose();
  });
  expect(seen).toEqual([0, 1]);
  const store = await import('solid-js/store');
  const browserStore = (await import('solid-js/store/dist/' + 'store.js')) as typeof store;
  expect(store.createStore).toBe(browserStore.createStore);
});

const filename = '/fixture/apps/tui/src/view.tsx';
const source = 'export const View = () => <text>Hello</text>';

test('compiler cache follows XDG and ignores Cosmew state directories', () => {
  const home = '/fixture/home';
  const fallback = join(home, '.cache', 'cosmew', 'solid', '.cosmew');
  expect(solidCacheDirectory({}, home)).toBe(fallback);
  expect(solidCacheDirectory({COSMEW_HOME: '/fixture/state'}, home)).toBe(fallback);
  expect(solidCacheDirectory({XDG_CACHE_HOME: 'relative'}, home)).toBe(fallback);
  expect(solidCacheDirectory({XDG_CACHE_HOME: '/fixture/cache', COSMEW_HOME: '/fixture/state'}, home)).toBe(
    '/fixture/cache/cosmew/solid/.cosmew',
  );
});

test('Solid transforms once per module and persists source, filename and compiler revision keys', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'cosmew-solid-cache-'));
  try {
    const cold = new SolidCompiler(() => directory);
    const [first, concurrent] = await Promise.all([cold.transform(source, filename), cold.transform(source, filename)]);
    expect(concurrent).toBe(first);
    expect(cold.stats()).toMatchObject({transforms: 1, memoryHits: 1, diskHits: 0});
    const warm = new SolidCompiler(() => directory);
    expect(await warm.transform(source, filename)).toBe(first);
    expect(warm.stats()).toMatchObject({transforms: 0, diskHits: 1});
    expect(await warm.transform(source.replace('Hello', 'Changed'), filename)).toContain('Changed');
    await warm.transform(source, filename.replace('view', 'other'));
    expect(warm.stats().transforms).toBe(2);
    const updated = new SolidCompiler(() => directory, 'next-compiler-options');
    await updated.transform(source, filename);
    expect(updated.stats()).toMatchObject({transforms: 1, diskHits: 0});
    expect((await readdir(directory)).filter(file => file.endsWith('.tmp'))).toEqual([]);
  } finally {
    await rm(directory, {recursive: true, force: true});
  }
});

test('Solid rejects corrupt cache entries and retains compiled JS when the cache is unwritable', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'cosmew-solid-corrupt-'));
  try {
    const cold = new SolidCompiler(() => directory);
    const compiled = await cold.transform(source, filename);
    const [entry] = await readdir(directory);
    await writeFile(
      join(directory, entry!),
      JSON.stringify({key: entry!.slice(0, -5), code: 'corrupt', hash: 'invalid'}),
    );
    const repaired = new SolidCompiler(() => directory);
    expect(await repaired.transform(source, filename)).toBe(compiled);
    expect(repaired.stats()).toMatchObject({transforms: 1, diskHits: 0, readFailures: 1});
    const blocked = join(directory, 'file');
    await writeFile(blocked, 'not a directory');
    const memory = new SolidCompiler(() => blocked);
    expect(await memory.transform(source, filename)).toBe(compiled);
    expect(await memory.transform(source, filename)).toBe(compiled);
    expect(memory.stats()).toMatchObject({transforms: 1, memoryHits: 1, writeFailures: 1});
  } finally {
    await rm(directory, {recursive: true, force: true});
  }
});

test.skipIf(process.platform === 'win32')('Solid falls back on a shared or symlinked executable cache', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'cosmew-solid-owner-'));
  try {
    const compiler = new SolidCompiler(() => directory);
    const compiled = await compiler.transform(source, filename);
    const [entry] = await readdir(directory);
    await chmod(join(directory, entry!), 0o644);
    const shared = new SolidCompiler(() => directory);
    expect(await shared.transform(source, filename)).toBe(compiled);
    expect(shared.stats()).toMatchObject({transforms: 1, diskHits: 0});
    const link = join(directory, 'link');
    await symlink(directory, link, 'dir');
    const linked = new SolidCompiler(() => link);
    expect(await linked.transform(source, filename)).toBe(compiled);
    expect(linked.stats()).toMatchObject({transforms: 1, diskHits: 0, writeFailures: 1});
  } finally {
    await rm(directory, {recursive: true, force: true});
  }
});

test('Solid compiler failures are never cached as executable source and repository Babel config never runs', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'cosmew-solid-config-'));
  try {
    await writeFile(join(directory, 'babel.config.cjs'), 'throw new Error("Untrusted Babel configuration ran")');
    const compiler = new SolidCompiler(() => join(directory, 'cache'));
    expect(await compiler.transform(source, join(directory, 'view.tsx'))).toContain('createElement');
    const invalid = 'export const Broken = () => <text>';
    await expect(compiler.transform(invalid, filename)).rejects.toThrow();
    await expect(compiler.transform(invalid, filename)).rejects.toThrow();
    expect(compiler.stats().transforms).toBe(3);
    expect(await readdir(join(directory, 'cache'))).toHaveLength(1);
  } finally {
    await rm(directory, {recursive: true, force: true});
  }
});

test('prebuilt views launch from a new COSMEW_HOME without Babel or the eager code highlighter', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'cosmew-solid-startup-'));
  const plugin = import.meta.resolve('./plugin');
  const app = import.meta.resolve('../shell/app');
  const compiler = import.meta.resolve('./compiler');
  const build = fileURLToPath(new URL('./build-tui.ts', import.meta.url));
  const script = `
    const {solidCompilerStats} = await import(${JSON.stringify(plugin)});
    const {requireSolidDependency} = await import(${JSON.stringify(compiler)});
    const before = process.cpuUsage();
    const start = performance.now();
    await import(${JSON.stringify(app)});
    const startup = solidCompilerStats();
    const babelLoaded = Boolean(requireSolidDependency.cache[requireSolidDependency.resolve('@babel/core')]);
    const eagerHighlight = Object.keys(requireSolidDependency.cache).some(path => /(?:cli-highlight|parse5|highlight\\.js)/.test(path));
    console.log(JSON.stringify({startup, babelLoaded, eagerHighlight, timing: {
      cpuMs: (process.cpuUsage(before).user + process.cpuUsage(before).system) / 1000,
      wallMs: performance.now() - start,
      rssMiB: process.memoryUsage.rss() / (1024 * 1024),
    }}));
  `;
  const launch = async (args: string[], state: string) => {
    const child = Bun.spawn([process.execPath, '--config=/dev/null', '--no-env-file', ...args], {
      cwd: tmpdir(),
      env: {...process.env, XDG_CACHE_HOME: join(directory, 'cache'), COSMEW_HOME: join(directory, state)},
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect({code, stderr}).toEqual({code: 0, stderr: ''});
    return stdout;
  };
  try {
    expect(await launch([build], 'build-state')).toMatch(/Solid TUI: [1-9]\d+ compiled, 0 cached/);
    for (const state of ['one', 'two']) {
      const result = JSON.parse(await launch(['-e', script], state));
      expect(result.startup.diskHits).toBeGreaterThan(50);
      expect(result.startup.transforms).toBe(0);
      expect(result.babelLoaded).toBe(false);
      expect(result.eagerHighlight).toBe(false);
      console.info('Prebuilt UI module import (no terminal/backend)', result.timing);
    }
  } finally {
    await rm(directory, {recursive: true, force: true});
  }
}, 20_000);
