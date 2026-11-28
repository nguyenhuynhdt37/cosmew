import {readFileSync} from 'node:fs';
const p = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as {
  nodes: {id: number; callFrame: {functionName: string; url: string; lineNumber: number}; children?: number[]}[];
  samples: number[];
  timeDeltas: number[];
  startTime: number;
  endTime: number;
};
const byId = new Map(p.nodes.map(n => [n.id, n]));
const parent = new Map<number, number>();
for (const n of p.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
const cat = (url: string, fn: string): string | undefined => {
  if (!url)
    return fn === '(idle)' ? 'idle' : fn === '(garbage collector)' ? 'gc' : fn === '(program)' ? 'program' : undefined;
  if (/react-reconciler|\/react@|scheduler@/.test(url)) return 'React reconcile';
  if (/yoga-layout/.test(url)) return 'Yoga layout';
  if (
    /ansi-tokenize|string-width|widest-line|wrap-ansi|slice-ansi|cli-truncate|ink\/build\/(output|squash-text|sanitize-ansi|ansi-tokenizer|wrap-text|measure-text)/.test(
      url,
    )
  )
    return 'Ink text/output';
  if (/ink\/build\/reconciler/.test(url)) return 'Ink reconciler (findStaticNode etc.)';
  if (/ink\/build\/(log-update|renderer|ink|render-node-to-output|get-max-width|dom)/.test(url))
    return 'Ink render/write';
  if (/node_modules\/.*ink@/.test(url)) return 'Ink other';
  if (/marked|highlight|shiki|lowlight/.test(url)) return 'Markdown/highlight';
  if (/zod|ajv/.test(url)) return 'Schema validation';
  if (/apps\/tui\/src\/ink\/features\/transcript|apps\/tui\/src\/ink\/ui/.test(url)) return 'Cosmew UI: transcript/ui';
  if (/apps\/tui\/src\/ink\/integrated-shell/.test(url)) return 'Cosmew UI: shell';
  if (/apps\/tui\/src\/input/.test(url)) return 'Cosmew input parsing';
  if (/apps\/tui\//.test(url)) return 'Cosmew UI: other';
  if (/packages\/(persistence)/.test(url)) return 'Persistence (SQLite)';
  if (/packages\/(core|models|sdk|security|tools)|apps\/cli|\/ai@|@ai-sdk/.test(url)) return 'Agent/SDK/provider';
  if (/node_modules/.test(url)) return 'other deps';
  return 'other';
};
const counts = new Map<string, number>();
const hot = new Map<string, number>();
const winStart = Number(process.argv[3] ?? 0) * 1e6,
  winEnd = Number(process.argv[4] ?? Infinity) * 1e6;
let t = 0;
p.samples.forEach((id, i) => {
  t += p.timeDeltas[i] ?? 0;
  if (t < winStart || t > winEnd) return;
  let cur: number | undefined = id,
    c: string | undefined,
    leaf = byId.get(id)!;
  while (cur !== undefined) {
    const n = byId.get(cur)!;
    c = cat(n.callFrame.url, n.callFrame.functionName);
    if (c) break;
    cur = parent.get(cur);
  }
  const k = c ?? 'native (root)';
  counts.set(k, (counts.get(k) ?? 0) + 1);
  const f = `${leaf.callFrame.functionName || '(anon)'} ${leaf.callFrame.url.replace(/.*node_modules\/\.bun\//, '').replace(/.*hannes\//, '')}:${leaf.callFrame.lineNumber}`;
  hot.set(f, (hot.get(f) ?? 0) + 1);
});
const busy = [...counts]
  .filter(([k]) => !['idle', 'program', 'native (root)'].includes(k))
  .reduce((s, [, v]) => s + v, 0);
console.log('busy samples', busy, 'of', p.samples.length);
for (const [k, v] of [...counts].sort((a, b) => b[1] - a[1]))
  console.log(`${String(v).padStart(6)}  ${((100 * v) / busy).toFixed(1).padStart(5)}%  ${k}`);
console.log('\nTop leaf functions:');
for (const [k, v] of [...hot].sort((a, b) => b[1] - a[1]).slice(0, 22)) console.log(`${String(v).padStart(6)}  ${k}`);
