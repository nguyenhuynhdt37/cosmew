import {accessSync, constants, realpathSync, statSync} from 'node:fs';
import {dirname, extname, isAbsolute, join} from 'node:path';
import {SecureFiles} from '@cosmew/workspace';
import type {ToolDispatcherOptions} from '../context';
import {readDecision} from '../context';
import {findExecutable, trustedFormatterPath} from '../exec/native';

export interface FormatterOverride {
  id: string;
  extensions?: string[];
  command?: string[];
  disabled?: boolean;
}

export interface FormatterConfig {
  enabled: boolean;
  autoFormat(): boolean;
  overrides: readonly FormatterOverride[];
  commandPolicy?(command: string, segments: string[]): 'allow' | 'ask' | 'deny' | undefined;
}

interface FormatterSpec {
  id: string;
  program: string;
  local?: boolean;
  extensions: readonly string[];
  args(path: string): string[];
}

export interface DetectedFormatter extends FormatterSpec {
  executable?: string;
  identity?: string;
}

export function formatterExecutableIdentity(path: string): string | undefined {
  try {
    if (process.platform === 'win32' && !/\.exe$/i.test(path)) return undefined;
    accessSync(path, constants.X_OK);
    const real = realpathSync.native(path);
    const stat = statSync(real);
    if (stat.isFile()) return JSON.stringify([real, stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs]);
  } catch {
    // Optional formatter is absent or inaccessible.
  }
}

const PRETTIER_CONFIGS = [
  '.prettierrc',
  '.prettierrc.json',
  '.prettierrc.yaml',
  '.prettierrc.yml',
  '.prettierrc.json5',
  '.prettierrc.toml',
  ...['.prettierrc', 'prettier.config'].flatMap(name =>
    ['js', 'mjs', 'cjs', 'ts', 'mts', 'cts'].map(ext => name + '.' + ext),
  ),
];
const JS = ['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs'];
const PYTHON = ['.py', '.pyi'];
const MAX_MARKER_BYTES = 256 * 1024;

export function detectFormatters(options: ToolDispatcherOptions, path = process.env.PATH ?? ''): DetectedFormatter[] {
  const {workspace} = options;
  const marker = (name: string) => {
    try {
      const file = workspace.resolve(name);
      if (
        file.kind === 'file' &&
        readDecision(options, file.relative, file.absolute).effect === 'allow' &&
        readDecision(options, name, join(workspace.root, name)).effect === 'allow'
      )
        return file;
    } catch {
      // Missing marker.
    }
  };
  const files = new SecureFiles(workspace);
  const config = (name: string, parse: (text: string) => unknown): Record<string, unknown> | undefined => {
    const file = marker(name);
    if (!file) return;
    try {
      const {bytes} = files.executionBytes(file.relative, MAX_MARKER_BYTES);
      const data = parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes));
      if (data && typeof data === 'object' && !Array.isArray(data)) return data as Record<string, unknown>;
    } catch {
      // Malformed or concurrently changed marker.
    }
  };
  const pkg = config('package.json', JSON.parse);
  const pyproject = config('pyproject.toml', Bun.TOML.parse) as {tool?: object} | undefined;
  const cargo = config('Cargo.toml', Bun.TOML.parse) as
    | {
        package?: {edition?: unknown};
        workspace?: {package?: {edition?: unknown}};
      }
    | undefined;
  const edition =
    typeof cargo?.package?.edition === 'string' ? cargo.package.edition : cargo?.workspace?.package?.edition;
  const ruff = Boolean(
    (pyproject?.tool && Object.hasOwn(pyproject.tool, 'ruff')) || marker('ruff.toml') || marker('.ruff.toml'),
  );
  const specs: FormatterSpec[] = [];
  const add = (program: string, extensions: readonly string[], args: FormatterSpec['args'], local = false) =>
    specs.push({id: program, program, extensions, args, local});
  if (
    (pkg &&
      [pkg.dependencies, pkg.devDependencies].some(
        deps => deps && typeof deps === 'object' && Object.hasOwn(deps, 'prettier'),
      )) ||
    PRETTIER_CONFIGS.some(marker)
  )
    add(
      'prettier',
      [...JS, '.json', '.css', '.scss', '.md', '.yaml', '.yml', '.html', '.vue', '.svelte'],
      name => ['--stdin-filepath', name],
      true,
    );
  if (marker('biome.json') || marker('biome.jsonc'))
    add(
      'biome',
      [...JS, '.json', '.jsonc', '.css', '.graphql', '.html'],
      name => ['format', '--stdin-file-path=' + name],
      true,
    );
  add('gofmt', ['.go'], () => []);
  if (cargo || marker('Cargo.toml'))
    add('rustfmt', ['.rs'], () => [
      '--emit',
      'stdout',
      '--edition',
      typeof edition === 'string' && /^(2015|2018|2021|2024)$/.test(edition) ? edition : '2021',
    ]);
  if (ruff) add('ruff', PYTHON, name => ['format', '--stdin-filename', name, '-']);
  else if (pyproject?.tool && Object.hasOwn(pyproject.tool, 'black'))
    add('black', PYTHON, name => ['-q', '--stdin-filename', name, '-']);
  if (marker('.clang-format'))
    add('clang-format', ['.c', '.cc', '.cpp', '.h', '.hpp'], name => ['--assume-filename=' + name]);
  if (marker('.editorconfig') || marker('.shfmt.conf')) add('shfmt', ['.sh'], name => ['-filename', name]);

  const overrides = options.formatter?.overrides ?? [];
  const trustedPath = trustedFormatterPath(workspace.root, path);
  const resolveProgram = (spec: FormatterSpec) => {
    if (spec.local) {
      const local = join(workspace.root, 'node_modules', '.bin', spec.program);
      return formatterExecutableIdentity(local) ? local : undefined;
    }
    if (isAbsolute(spec.program)) return formatterExecutableIdentity(spec.program) ? spec.program : undefined;
    return findExecutable(spec.program, trustedPath, process.platform, candidate => {
      if (!formatterExecutableIdentity(candidate)) return false;
      try {
        return Boolean(trustedFormatterPath(workspace.root, dirname(realpathSync.native(candidate))));
      } catch {
        return false;
      }
    });
  };
  return [
    ...overrides.flatMap(override => {
      if (override.disabled || !override.command?.length || !override.extensions?.length) return [];
      const [program, ...args] = override.command;
      return [
        {
          id: override.id,
          program: program!,
          extensions: override.extensions,
          args: (name: string) => args.map(arg => arg.replaceAll('{path}', () => name)),
        },
      ];
    }),
    ...specs.filter(spec => !overrides.some(override => override.id === spec.id)),
  ].map(spec => {
    const executable = resolveProgram(spec);
    return {...spec, executable, identity: executable && formatterExecutableIdentity(executable)};
  });
}

export function formatterFor(formatters: readonly DetectedFormatter[], path: string): DetectedFormatter | undefined {
  const extension = extname(path).toLowerCase();
  const matches = formatters.filter(spec => spec.extensions.includes(extension));
  return matches.find(spec => spec.executable) ?? matches[0];
}
