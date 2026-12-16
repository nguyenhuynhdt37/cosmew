import {plugin, type BunPlugin} from 'bun';
import {readFile, readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {SolidCompiler, requireSolidDependency} from './compiler';

// Mọi view TUI hiện dùng Solid; các ứng dụng khác giữ trình biên dịch JSX riêng.
export const solidSourceFilter = /[/\\]apps[/\\]tui[/\\].*\.tsx$/;
const compiler = new SolidCompiler(undefined, '', false);
const sourceRoot = join(import.meta.dir, '..');

export function transformSolidJsx(source: string, filename: string): Promise<string> {
  return compiler.transform(source, filename);
}

export const solidCompilerStats = () => compiler.stats();

/** Bước build cho cả view production tải sớm lẫn tải lười. */
export async function precompileSolidSources(): Promise<void> {
  const visit = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, {withFileTypes: true})) {
      const path = join(directory, entry.name);
      if (entry.isDirectory() && entry.name !== 'testing') await visit(path);
      else if (entry.isFile() && entry.name.endsWith('.tsx') && !entry.name.endsWith('.test.tsx'))
        await loadSolidModule(path);
    }
  };
  await visit(sourceRoot);
}

async function loadSolidModule(path: string): Promise<string> {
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
    // Phân giải chính module đó thay vì nạp mã client dưới tên file SSR.
    // Mọi bên tiêu thụ (gồm OpenTUI và store) dùng chung một thực thể.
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
    // Bun có thể phân giải import gói tĩnh trước hook onResolve ở runtime.
    // Chuyển tiếp điểm vào đó tới cùng module client; không bao giờ chạy mã SSR hay
    // đánh giá bản sao thứ hai của triển khai client dưới server.js.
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
