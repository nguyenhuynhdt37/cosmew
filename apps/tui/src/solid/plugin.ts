import {plugin, type BunPlugin} from 'bun';
import {readFile, readdir} from 'node:fs/promises';
import {join, relative} from 'node:path';
import {SolidCompiler, requireSolidDependency} from './compiler';

// Every TUI view now uses Solid; other applications retain their own JSX compiler.
export const solidSourceFilter = /[/\\]apps[/\\]tui[/\\].*\.tsx$/;
const compiler = new SolidCompiler();
const prepared = new Map<string, string>();
const sourceRoot = join(import.meta.dir, '..');
let preparing: Promise<void> | undefined;
let sealed = false;

export async function transformSolidJsx(source: string, filename: string): Promise<string> {
  return compiler.transform(source, filename);
}

export const solidCompilerStats = () => compiler.stats();

/** Finish every production TSX transform before a renderer starts handling input. */
export function prepareSolidRuntime(): Promise<void> {
  return (preparing ??= (async () => {
    const visit = async (directory: string): Promise<void> => {
      for (const entry of await readdir(directory, {withFileTypes: true})) {
        const path = join(directory, entry.name);
        if (entry.isDirectory() && entry.name !== 'testing') await visit(path);
        else if (entry.isFile() && entry.name.endsWith('.tsx') && !entry.name.endsWith('.test.tsx'))
          prepared.set(path, await transformSolidJsx(await readFile(path, 'utf8'), path));
      }
    };
    await visit(sourceRoot);
    sealed = true;
  })());
}

async function loadSolidModule(path: string): Promise<string> {
  const compiled = prepared.get(path);
  if (compiled !== undefined) return compiled;
  const local = relative(sourceRoot, path);
  if (sealed && !local.startsWith('..') && !local.split(/[/\\]/).includes('testing') && !path.endsWith('.test.tsx'))
    throw new Error('TUI module was not compiled before interactive startup');
  return transformSolidJsx(await readFile(path, 'utf8'), path);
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
      contents: await loadSolidModule(path),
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
