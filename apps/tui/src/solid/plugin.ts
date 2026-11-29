import {plugin, type BunPlugin} from 'bun';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';

// Every TUI view now uses Solid; other applications retain their own JSX compiler.
export const solidSourceFilter = /[/\\]apps[/\\]tui[/\\].*\.tsx$/;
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

const clientModules = {
  'solid-js': requireSolidDependency.resolve('solid-js/dist/solid.js'),
  'solid-js/store': requireSolidDependency.resolve('solid-js/store/dist/store.js'),
  'solid-js/web': requireSolidDependency.resolve('solid-js/web/dist/web.js'),
};

export const solidPlugin: BunPlugin = {
  name: 'cosmew-solid',
  setup(build) {
    // Resolve the module itself, rather than loading client code under the SSR
    // filename. All consumers (including OpenTUI and store) share one identity.
    const serverModule = /[/\\]solid-js[/\\](?:(?:store|web)[/\\])?dist[/\\]server\.js$/;
    const clientPath = (path: string) =>
      clientModules[path as keyof typeof clientModules] ??
      clientModules[
        /[/\\]store[/\\]/.test(path) ? 'solid-js/store' : /[/\\]web[/\\]/.test(path) ? 'solid-js/web' : 'solid-js'
      ];
    build.onResolve(
      {filter: /^(?:solid-js(?:\/(?:store|web))?|.*[/\\]solid-js[/\\](?:(?:store|web)[/\\])?dist[/\\]server\.js)$/},
      ({path}) => ({path: clientPath(path)}),
    );
    // Bun can resolve static package imports before runtime onResolve hooks.
    // Forward that entry to the same client module; never execute SSR code or
    // evaluate a second copy of the client implementation under server.js.
    build.onLoad({filter: serverModule}, ({path}) => ({
      contents: `export * from ${JSON.stringify(clientPath(path))};`,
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
