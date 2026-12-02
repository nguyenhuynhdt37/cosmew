import {lstat, opendir, realpath} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import type {ProductSurfaceKind, ProductSurfaceProfile} from '@cosmew/contracts';
import {WorkspaceRoot} from './paths';
import {SecureFiles} from './secure-files';

const MAX_BYTES = 64 * 1024;
const MAX_MANIFESTS = 16;
const DEADLINE_MS = 100;
const IGNORED_TOP_LEVEL = new Set([
  'apps',
  'packages',
  'node_modules',
  'dist',
  'build',
  'out',
  'coverage',
  'target',
  'vendor',
  '__pycache__',
  'tmp',
  'temp',
  'logs',
]);
const RUNTIME_FILES = [
  'server.ts',
  'server.js',
  'server.mjs',
  'app.ts',
  'app.js',
  'src/server.ts',
  'src/server.js',
  'src/server.mjs',
  'src/index.ts',
  'src/index.js',
  'src/main.ts',
  'src/main.js',
  'index.ts',
  'index.js',
];
const SOLID_WEB_SCRIPT =
  /(?:^|[\s/])(?:vite|vinxi|solid-start|parcel|webpack-dev-server|webpack\s+serve)(?=\s|$)|\.html\b/i;
const LAUNCH_SCRIPTS = ['dev', 'start', 'serve', 'preview'];
const MARKERS = {
  web: ['index.html', 'public/index.html'],
  desktop: ['tauri.conf.json', 'src-tauri/tauri.conf.json'],
  mobile: ['android/AndroidManifest.xml', 'ios/Podfile'],
} as const;

const JS_DEPENDENCIES: Record<ProductSurfaceKind, readonly string[]> = {
  web: ['react', 'react-dom', 'next', 'vite', 'vue', 'nuxt', 'svelte', '@sveltejs/kit', 'astro', '@angular/core'],
  api: ['express', 'fastify', 'hono', 'koa', '@nestjs/core', 'elysia', '@trpc/server'],
  tui: ['@opentui/core', '@opentui/solid', 'ink', 'blessed', 'neo-blessed', 'terminal-kit'],
  cli: ['commander', 'yargs', 'cac', 'citty', 'clipanion', 'oclif', '@oclif/core'],
  desktop: ['electron', '@tauri-apps/api', '@tauri-apps/cli', 'nw', 'wails'],
  mobile: ['react-native', 'expo', '@capacitor/core', '@ionic/react'],
};

const MANIFEST_DEPENDENCIES = {
  api: /(?:^|[\s"'/(])(?:fastapi|flask|django|starlette|axum|actix-web|rocket|gin-gonic\/gin|labstack\/echo|gofiber\/fiber)(?=$|[\s"'=<>~!;\[.,/])/gi,
  tui: /(?:^|[\s"'/(])(?:textual|ratatui|crossterm|bubbletea)(?=$|[\s"'=<>~!;\[.,/])/gi,
  cli: /(?:^|[\s"'/(])(?:typer|click|clap|cobra|urfave\/cli)(?=$|[\s"'=<>~!;\[.,/])/gi,
  desktop: /(?:^|[\s"'/(])(?:wails|pyqt[56]?|pyside[26]?|egui|iced)(?=$|[\s"'=<>~!;\[.,/])/gi,
} as const;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function clean(value: string, max: number): string {
  return value
    .replace(/[\p{C}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

/** Read bounded metadata from the project only. Launch hints are untrusted display text. */
export async function detectProductSurface(
  root: string,
  signal?: AbortSignal,
  canRead?: (relative: string, absolute: string) => boolean,
  redact = (text: string) => text,
): Promise<ProductSurfaceProfile> {
  const deadline = performance.now() + DEADLINE_MS;
  const surfaces = new Set<ProductSurfaceKind>();
  const signals = new Set<string>();
  const launchHints = new Set<string>();
  let inspected = 0;
  let timedOut = false;
  const stopped = () => timedOut || signal?.aborted || performance.now() >= deadline;
  const add = (kind: ProductSurfaceKind, evidence: string) => {
    if (stopped()) return;
    surfaces.add(kind);
    if (signals.size < 12) signals.add(clean(redact(evidence), 120));
  };

  async function scan() {
    if (stopped()) return;
    const canonicalRoot = await realpath(resolve(root));
    if (stopped()) return;
    const workspace = new WorkspaceRoot(canonicalRoot);
    if (workspace.root !== canonicalRoot) return;
    const files = SecureFiles.available() ? new SecureFiles(workspace) : undefined;

    // Only canonical paths inside the root are opened. This also skips in-tree symlink aliases.
    const canonical = async (path: string) => !stopped() && (await realpath(path).catch(() => undefined)) === path;
    const authorized = (path: string) => canRead?.(workspace.relativeOf(path), path) !== false;
    const regular = async (path: string) => {
      if (stopped() || !authorized(path)) return;
      const stat = await lstat(path).catch(() => undefined);
      if (stat?.isFile() && stat.size <= MAX_BYTES && (await canonical(path))) return stat;
    };
    const read = async (path: string) => {
      if (!files || inspected >= MAX_MANIFESTS || !(await regular(path)) || stopped() || !authorized(path)) return;
      inspected++;
      try {
        // The native read opens every component relative to its parent and rejects links.
        const {bytes} = files.executionBytes(workspace.relativeOf(path), MAX_BYTES);
        if (!stopped()) return bytes.toString('utf8');
      } catch {
        // A removed or replaced manifest contributes no evidence.
      }
    };

    const scanScope = async (scope: string) => {
      if (stopped() || inspected >= MAX_MANIFESTS) return;
      const at = (file: string) => join(canonicalRoot, scope, file);
      const label = (file: string) => (scope ? scope + '/' + file : file);
      const markerResults = await Promise.all(
        Object.entries(MARKERS).map(
          async ([kind, paths]) =>
            [
              kind as keyof typeof MARKERS,
              await Promise.all(paths.map(async path => (await regular(at(path))) && path)),
            ] as const,
        ),
      );
      const webMarker = markerResults.find(([kind]) => kind === 'web')?.[1].some(Boolean);
      for (const [kind, paths] of markerResults) for (const path of paths) if (path) add(kind, label(path));

      const pkgText = await read(at('package.json'));
      if (pkgText) {
        try {
          const pkg = record(JSON.parse(pkgText));
          const deps = {...record(pkg.dependencies), ...record(pkg.devDependencies)};
          const scripts = record(pkg.scripts);
          const source = scope || 'package.json';
          for (const [kind, names] of Object.entries(JS_DEPENDENCIES))
            for (const name of names)
              if (Object.hasOwn(deps, name)) add(kind as ProductSurfaceKind, source + ':' + name);
          if (
            Object.hasOwn(deps, 'solid-js') &&
            (webMarker ||
              LAUNCH_SCRIPTS.some(name => typeof scripts[name] === 'string' && SOLID_WEB_SCRIPT.test(scripts[name])))
          )
            add('web', source + ':solid-js');
          if (typeof pkg.bin === 'string' ? !!pkg.bin : Object.keys(record(pkg.bin)).length)
            add('cli', label('package.json') + ':bin');
          for (const name of LAUNCH_SCRIPTS) {
            const script = scripts[name];
            if (typeof script === 'string' && script.trim() && launchHints.size < 6 && !stopped())
              launchHints.add(clean(redact(label('package.json') + ' scripts.' + name + ': ' + script), 160));
          }
        } catch {
          // Malformed manifests contribute no dependency evidence.
        }
      }
      for (const manifest of ['requirements.txt', 'pyproject.toml', 'Cargo.toml', 'go.mod', 'pubspec.yaml']) {
        const body = await read(at(manifest));
        if (!body) continue;
        if (manifest === 'pubspec.yaml') {
          if (/^\s+flutter\s*:|^\s+sdk\s*:\s*flutter\b/m.test(body)) add('mobile', label(manifest) + ':flutter');
          continue;
        }
        const declarations = body.replace(/^\s*#.*$/gm, '');
        for (const [kind, pattern] of Object.entries(MANIFEST_DEPENDENCIES)) {
          for (const match of declarations.matchAll(pattern))
            add(kind as ProductSurfaceKind, label(manifest) + ':' + match[0].trim().replace(/^["'/(]/, ''));
        }
      }
      if (!surfaces.has('api')) {
        for (const entry of RUNTIME_FILES) {
          if (stopped() || inspected >= MAX_MANIFESTS) break;
          const contents = await read(at(entry));
          const call = contents && /\b(?:Bun\.serve|createServer)\s*\(/.exec(contents);
          if (call) {
            add('api', label(entry) + ':' + call[0].replace(/\s*\($/, ''));
            break;
          }
        }
      }
    };

    const scanChildren = async (parent: string) => {
      if (stopped() || inspected >= MAX_MANIFESTS) return;
      const directory = join(canonicalRoot, parent);
      const stat = await lstat(directory).catch(() => undefined);
      if (!stat?.isDirectory() || !(await canonical(directory)) || stopped()) return;
      const entries = await opendir(directory).catch(() => undefined);
      if (!entries) return;
      const children: string[] = [];
      for await (const entry of entries) {
        if (stopped()) return;
        if (entry.isDirectory() && !entry.name.startsWith('.') && (parent || !IGNORED_TOP_LEVEL.has(entry.name)))
          children.push(entry.name);
      }
      for (const name of children.sort()) {
        if (stopped() || inspected >= MAX_MANIFESTS) break;
        const child = join(directory, name);
        const stat = await lstat(child).catch(() => undefined);
        if (stat?.isDirectory() && (await canonical(child))) await scanScope(parent ? parent + '/' + name : name);
      }
    };

    await scanScope('');
    for (const parent of ['apps', 'packages', '']) await scanChildren(parent);
  }

  let finish!: () => void;
  const limit = new Promise<void>(done => {
    finish = () => {
      timedOut = true;
      done();
    };
  });
  const timer = setTimeout(finish, DEADLINE_MS);
  signal?.addEventListener('abort', finish, {once: true});
  try {
    await Promise.race([scan().catch(() => undefined), limit]);
    return {
      surfaces: [...surfaces],
      multiSurface: surfaces.size > 1,
      signals: [...signals],
      launchHints: [...launchHints],
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', finish);
  }
}
