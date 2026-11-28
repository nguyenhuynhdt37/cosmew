import {plugin, type BunPlugin} from 'bun';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';

// The official 0.9.9 plugin transforms every JSX file. During coexistence only
// this directory belongs to Solid; Ink's JSX must keep its React compiler.
export const solidSourceFilter = /[/\\]apps[/\\]tui[/\\]src[/\\]solid[/\\].*\.tsx$/;
const requireSolidDependency = createRequire(import.meta.resolve('@opentui/solid'));

export async function transformSolidJsx(source: string, filename: string): Promise<string> {
  // Use the compiler dependencies pinned by @opentui/solid, without adding a
  // second Babel/preset dependency to Cosmew or reading repository Babel config.
  const {transformAsync} = requireSolidDependency('@babel/core');
  const solid = requireSolidDependency('babel-preset-solid');
  const typescript = requireSolidDependency('@babel/preset-typescript');
  const result = await transformAsync(source, {
    filename,
    configFile: false,
    babelrc: false,
    presets: [[solid, {generate: 'universal', moduleName: '@opentui/solid'}], [typescript]],
  });
  return result?.code ?? source;
}

export const solidPlugin: BunPlugin = {
  name: 'cosmew-scoped-solid',
  setup(build) {
    // Bun resolves Solid's server condition by default. Match the official
    // plugin's client-runtime substitution so signals/effects actually update.
    build.onLoad({filter: /[/\\]solid-js[/\\](?:store[/\\])?dist[/\\]server\.js$/}, async ({path}) => ({
      contents: await readFile(
        path.replace(/server\.js$/, /[/\\]store[/\\]/.test(path) ? 'store.js' : 'solid.js'),
        'utf8',
      ),
      loader: 'js',
    }));
    build.onLoad({filter: solidSourceFilter}, async ({path}) => ({
      contents: await transformSolidJsx(await readFile(path, 'utf8'), path),
      loader: 'js',
    }));
  },
};

const installed = Symbol.for('cosmew.scoped-solid-plugin');
const state = globalThis as typeof globalThis & {[installed]?: boolean};
if (!state[installed]) {
  plugin(solidPlugin);
  state[installed] = true;
}
