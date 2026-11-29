import {expect, test} from 'bun:test';
import {mkdir, mkdtemp, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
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

test('compiler cache follows the state override without interfering with legacy state adoption', async () => {
  const home = await mkdtemp(join(tmpdir(), 'cosmew-solid-home-'));
  try {
    await mkdir(join(home, '.hannes'));
    expect(solidCacheDirectory({}, home)).toBeUndefined();
    expect(await readdir(home)).toEqual(['.hannes']);
    const state = join(home, 'explicit-state');
    expect(solidCacheDirectory({COSMEW_HOME: state}, home)).toBe(join(state, 'cache', 'solid'));
    await mkdir(join(home, '.cosmew'));
    expect(solidCacheDirectory({}, home)).toBe(join(home, '.cosmew', 'cache', 'solid'));
  } finally {
    await rm(home, {recursive: true, force: true});
  }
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

test('startup warms lazy TUI modules and a second process does not load Babel', async () => {
  const state = await mkdtemp(join(tmpdir(), 'cosmew-solid-startup-'));
  const plugin = import.meta.resolve('./plugin');
  const app = import.meta.resolve('./app');
  const compiler = import.meta.resolve('./compiler');
  const script = `
    const {prepareSolidRuntime, solidCompilerStats} = await import(${JSON.stringify(plugin)});
    const {requireSolidDependency} = await import(${JSON.stringify(compiler)});
    await prepareSolidRuntime();
    const startup = solidCompilerStats();
    await import(${JSON.stringify(app)});
    const runtime = solidCompilerStats();
    const babelLoaded = Boolean(requireSolidDependency.cache[requireSolidDependency.resolve('@babel/core')]);
    console.log(JSON.stringify({startup, runtime, babelLoaded}));
  `;
  const launch = async () => {
    const child = Bun.spawn([process.execPath, '--config=/dev/null', '--no-env-file', '-e', script], {
      cwd: tmpdir(),
      env: {...process.env, COSMEW_HOME: state, NODE_ENV: 'production'},
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect({code, stderr}).toEqual({code: 0, stderr: ''});
    return JSON.parse(stdout);
  };
  try {
    const cold = await launch();
    expect(cold.startup.transforms).toBeGreaterThan(50);
    expect(cold.runtime.transforms).toBe(cold.startup.transforms);
    expect(cold.babelLoaded).toBe(true);
    const warm = await launch();
    expect(warm.startup.transforms).toBe(0);
    expect(warm.startup.diskHits).toBe(cold.startup.transforms);
    expect(warm.runtime.transforms).toBe(0);
    expect(warm.babelLoaded).toBe(false);
  } finally {
    await rm(state, {recursive: true, force: true});
  }
}, 20_000);
