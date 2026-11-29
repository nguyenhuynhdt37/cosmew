// Optional Bun test preload. Observe the production Solid runtime without
// adding branches, stack captures, or test counters to the application.
import {plugin} from 'bun';
import {readFileSync} from 'node:fs';

interface Publication {
  kind: string;
  computations: Map<string, number>;
  components: Map<string, number>;
  nested: Publication[];
}
export const publications: Publication[] = [];
export const calls = new Map<string, number>();
let recording = false;
let active: Publication | undefined;
const stack: string[] = [];
const descriptions = new WeakMap<object, {owner: string; site: string}>();
const owners = new WeakMap<object, string>();
export function recordPublications(enabled: boolean) {
  recording = enabled;
}
const increment = (counts: Map<string, number>, key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);
const hooks = {
  publish<T>(kind: string, run: () => T): T {
    if (!recording) return run();
    const previous = active;
    const sample: Publication = {kind, computations: new Map(), components: new Map(), nested: []};
    previous?.nested.push(sample);
    publications.push(sample);
    active = sample;
    try {
      return run();
    } finally {
      active = previous;
    }
  },
  call(name: string) {
    if (recording) increment(calls, name);
  },
  component<T>(name: string, run: () => T): T {
    if (active) increment(active.components, name);
    stack.push(name);
    try {
      return run();
    } finally {
      stack.pop();
    }
  },
  created(node: {owner?: object}, owner: object | undefined) {
    const name = stack.at(-1) ?? (owner && owners.get(owner)) ?? '(root)';
    owners.set(node, name);
    let site = new Error().stack
      ?.split('\n')
      .find(line => line.includes('/apps/tui/') && !line.includes('publish-probe.ts'));
    site = site?.trim().replaceAll(/[^ (]*\/apps\/tui\/src\//g, '');
    descriptions.set(node, {owner: name, site: site ?? '(runtime)'});
  },
  ran(node: {pure?: boolean; user?: boolean}) {
    if (!active) return;
    const found = descriptions.get(node);
    const kind = node.user ? 'effect' : node.pure ? 'memo/computed' : 'render effect';
    increment(active.computations, `${found?.owner ?? '(root)'} | ${kind} | ${found?.site ?? '(runtime)'}`);
  },
};
const key = Symbol.for('cosmew.publish-probe');
export function publishProbeInstalled() {
  return Reflect.has(globalThis, key);
}
function replace(source: string, before: string, after: string) {
  if (!source.includes(before)) throw new Error(`Publish probe could not find ${before}`);
  return source.replace(before, after);
}
if (process.env.COSMEW_TRACE_PUBLISH === '1' && !publishProbeInstalled()) {
  Reflect.set(globalThis, key, hooks);
  const ref = "globalThis[Symbol.for('cosmew.publish-probe')]";
  plugin({
    name: 'cosmew-publish-probe',
    setup(build) {
      build.onLoad({filter: /[/\\]solid-js[/\\]dist[/\\]solid\.js$/}, ({path}) => {
        let source = readFileSync(path, 'utf8');
        source = replace(
          source,
          '    nextValue = node.fn(value);',
          `    ${ref}.ran(node);\n    nextValue = node.fn(value);`,
        );
        source = replace(
          source,
          '  if (ExternalSourceConfig && c.fn) {',
          `  ${ref}.created(c, Owner);\n  if (ExternalSourceConfig && c.fn) {`,
        );
        source = replace(
          source,
          '  return untrack(() => Comp(props || {}));',
          `  return ${ref}.component(Comp.name, () => untrack(() => Comp(props || {})));`,
        );
        source = replace(
          source,
          '  return Owner && Owner.context && (value = Owner.context[context.id]) !== undefined ? value : context.defaultValue;',
          `  const result = Owner && Owner.context && (value = Owner.context[context.id]) !== undefined ? value : context.defaultValue;
  if (result?.constructor?.name === 'KeyRouter') ${ref}.call('context');
  return result;`,
        );
        return {contents: source, loader: 'js'};
      });
      build.onLoad({filter: /[/\\]hooks[/\\]keymap[/\\](?:keymap|router)\.ts$/}, ({path}) => {
        let source = readFileSync(path, 'utf8');
        if (path.endsWith('keymap.ts')) {
          source = replace(
            source,
            'export function keyLabels(keymap: Keymap, context: KeyContext, action: string): string[] {',
            `$&
  ${ref}.call('label');`,
          );
        } else {
          source = replace(
            source,
            'configure(options: Partial<KeyRouterOptions>): void {',
            `$&
    ${ref}.call('configure');`,
          );
          source = replace(
            source,
            "register(init: Omit<Registration, 'order'>): Registration & {dispose(): void} {",
            `$&
    ${ref}.call('register');`,
          );
          source = replace(
            source,
            'dispatch(input: string, key: Key): boolean {',
            `$&
    ${ref}.call('dispatch');`,
          );
        }
        return {contents: source, loader: 'ts'};
      });
      build.onLoad({filter: /[/\\]transcript[/\\]stream-batch\.ts$/}, ({path}) => {
        let source = readFileSync(path, 'utf8');
        source = replace(
          source,
          '  const commitMetadata = () => {',
          `  const commitMetadata = () => ${ref}.publish('metadata', () => {`,
        );
        source = replace(source, '    commit(state);\n  };', '    commit(state);\n  });');
        source = replace(
          source,
          '    if (pending.length) lastDeltaPaintAt = Date.now();',
          `    return ${ref}.publish(action ? 'semantic' : 'delta', () => {\n    if (pending.length) lastDeltaPaintAt = Date.now();`,
        );
        source = replace(source, '    onPublish?.();\n  };', '    onPublish?.();\n    });\n  };');
        return {contents: source, loader: 'ts'};
      });
    },
  });
}
