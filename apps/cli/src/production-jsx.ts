import {plugin} from 'bun';
import {fileURLToPath} from 'node:url';

// Bun 1.4.4 chooses jsxDEV from its startup environment/cwd tsconfig, before index.ts
// sets NODE_ENV. Source CLI runs from any workspace must emit production-compatible JSX.
// Compiled binaries already contain JS and do not invoke this source loader.
const tuiSource = fileURLToPath(new URL('../../tui/src/', import.meta.url));
const transpiler = new Bun.Transpiler({
  loader: 'tsx',
  autoImportJSX: true,
  tsconfig: {compilerOptions: {jsx: 'react-jsx'}},
});
plugin({
  name: 'cosmew-production-jsx',
  setup(build) {
    build.onLoad({filter: /\.tsx$/}, async ({path}) => {
      if (!path.startsWith(tuiSource) || path.startsWith(`${tuiSource}solid/`)) return;
      return {contents: transpiler.transformSync(await Bun.file(path).text()), loader: 'js'};
    });
  },
});
