import {readFileSync} from 'node:fs';
const p = JSON.parse(readFileSync(process.argv[2]!, 'utf8'));
const target = process.argv[3]!;
const byId = new Map<number, any>(p.nodes.map((n: any) => [n.id, n]));
const parent = new Map<number, number>();
for (const n of p.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
const hits = new Map<number, number>();
for (const id of p.samples) hits.set(id, (hits.get(id) ?? 0) + 1);
const agg = new Map<string, number>();
for (const n of p.nodes) {
  if (n.callFrame.functionName !== target) continue;
  const chain: string[] = [];
  let c = parent.get(n.id);
  while (c !== undefined && chain.length < 4) {
    const f = byId.get(c).callFrame;
    if (f.url)
      chain.push(
        `${f.functionName || '(anon)'} ${f.url.replace(/.*hannes\//, '').replace(/.*node_modules\/\.bun\//, '')}:${f.lineNumber}`,
      );
    c = parent.get(c);
  }
  const k = chain.join(' <- ');
  agg.set(k, (agg.get(k) ?? 0) + (hits.get(n.id) ?? 0));
}
for (const [k, v] of [...agg].sort((a, b) => b[1] - a[1]).slice(0, 5)) console.log(v, k);
