import {solidCacheDirectory} from './compiler';
import {precompileSolidSources, solidCompilerStats} from './plugin';

await precompileSolidSources();
const {transforms, diskHits, writeFailures} = solidCompilerStats();
if (writeFailures)
  throw new Error(`Could not write ${writeFailures} compiled Solid modules to ${solidCacheDirectory()}`);
console.log(`Solid TUI: ${transforms} compiled, ${diskHits} cached in ${solidCacheDirectory()}`);
