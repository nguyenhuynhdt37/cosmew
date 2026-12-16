import {existsSync, lstatSync, readdirSync, realpathSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, join, relative, resolve} from 'node:path';
import type {SkillDiagnostic, SkillMetadata, SkillVisibility} from '@cosmew/contracts';
import {VENDORED_DIRECTORIES, ignoredDirectories} from '../fs/files';
import {WorkspaceRoot, type ResolvedPath} from '../fs/paths';
import {SKILL_FILE_BYTES, SKILL_NAME, parseCommandDocument, parseSkillDocument} from './parser';

function isCompiledBunfsPath(path: string): boolean {
  return (
    path.startsWith('/$bunfs/') ||
    path.includes('/$bunfs/') ||
    /^[A-Za-z]:[\\/]~BUN(?:[\\/]|$)/i.test(path) ||
    path.includes('\\~BUN\\') ||
    path.includes('/~BUN/')
  );
}

function resolveSystemRoot(): string {
  const localRoot = resolve(import.meta.dir, '../../skills');
  if (existsSync(localRoot)) return localRoot;
  if (isCompiledBunfsPath(import.meta.path)) {
    try {
      const execDir = dirname(realpathSync.native(process.execPath));
      for (const candidate of [resolve(execDir, 'skills'), resolve(execDir, '../skills')]) {
        if (existsSync(candidate)) return candidate;
      }
    } catch {
      /* Thiếu thư mục skill đóng gói sẵn không chặn khởi động. */
    }
  }
  return localRoot;
}

const systemRoot = resolveSystemRoot();

export function canonicalRegularEntry(target: string, kind: 'file' | 'directory'): string | null {
  try {
    const stat = lstatSync(target);
    if (stat.isSymbolicLink() || (kind === 'directory' ? !stat.isDirectory() : !stat.isFile())) return null;
    const real = realpathSync.native(target);
    if (real !== target && real.normalize('NFC') !== target.normalize('NFC')) return null;
    return real;
  } catch {
    return null;
  }
}

export interface SkillEntry {
  metadata: SkillMetadata;
  file: ResolvedPath;
  root: WorkspaceRoot;
  logical: string;
  fileName: string;
  fallbackName?: string;
}

export interface SkillCatalogOptions {
  workspace: WorkspaceRoot;
  home?: string;
  overrides?: () => Readonly<Record<string, SkillVisibility>>;
  canRead?: (relative: string, absolute: string) => boolean;
  /** Các gốc skill bổ sung từ plugin người dùng đang bật (ADR 0125). */
  extraSkillRoots?: () => readonly {path: string; pluginId: string}[];
  /** Các gốc lệnh prompt bổ sung từ plugin người dùng đang bật (ADR 0125). */
  extraCommandRoots?: () => readonly {path: string; pluginId: string}[];
}

export function readSkillFile(root: WorkspaceRoot, file: ResolvedPath): string {
  const {bytes, size} = root.readBytes(file, SKILL_FILE_BYTES + 1);
  if (size > SKILL_FILE_BYTES) throw new Error('SKILL_TOO_LARGE');
  return new TextDecoder('utf-8', {fatal: true}).decode(bytes);
}

export function discoverSkillsAndCommands(
  options: SkillCatalogOptions,
  entries: Map<string, SkillEntry>,
  errors: SkillDiagnostic[],
  warnings: SkillDiagnostic[],
): void {
  const homePath = resolve(options.home ?? (process.env.HOME || homedir()));
  let home = homePath;
  try {
    home = realpathSync.native(homePath);
  } catch {
    /* Thiếu thư mục gốc người dùng không làm tắt skill của dự án. */
  }
  let repo = options.workspace.root;
  for (let cursor = repo; ; cursor = dirname(cursor)) {
    if (existsSync(join(cursor, '.git'))) {
      repo = cursor;
      break;
    }
    if (dirname(cursor) === cursor) break;
  }
  const repository = new WorkspaceRoot(repo);
  const scopes: string[] = [];
  for (let scope = options.workspace.root; ; scope = dirname(scope)) {
    scopes.push(scope);
    if (scope === repo) break;
  }
  // Chỉ quét các gốc dự án đang tồn tại lúc này, nên chỉ chúng (và các phạm vi của chúng) chạy kiểm tra Git
  // ignore. Đa số workspace không có gốc nào, giúp tiết kiệm một tiến trình `git check-ignore` mỗi lần nạp.
  // Gốc tạo sau thời điểm này bị bỏ qua tới lần nạp lại sau, không bao giờ duyệt khi chưa kiểm tra.
  const checkedProjectRoots = new Set<string>();
  for (const scope of scopes)
    for (const dir of ['.cosmew', '.agents', '.claude'])
      for (const kind of ['skills', 'commands'])
        if (existsSync(join(scope, dir, kind))) checkedProjectRoots.add(join(scope, dir, kind));
  const ignoredRoots = checkedProjectRoots.size
    ? ignoredDirectories(repository, [
        ...scopes.map(scope => relative(repo, scope) || '.'),
        ...[...checkedProjectRoots].map(path => relative(repo, path)),
      ])
    : new Set<string>();
  const projectRootAllowed = (path: string) => checkedProjectRoots.has(path) && !ignoredRoots.has(relative(repo, path));
  const roots: {path: string; source: SkillMetadata['source']; pluginId?: string}[] = [];
  for (const scope of scopes) {
    if (!ignoredRoots.has(relative(repo, scope) || '.'))
      for (const dir of ['.cosmew', '.agents', '.claude'])
        roots.push({path: join(scope, dir, 'skills'), source: 'project'});
  }
  for (const dir of ['.cosmew', '.agents', '.claude']) roots.push({path: join(home, dir, 'skills'), source: 'user'});
  for (const extra of options.extraSkillRoots?.() ?? []) {
    roots.push({path: extra.path, source: 'user', pluginId: extra.pluginId});
  }
  roots.push({path: systemRoot, source: 'system'});
  let visited = 0;
  for (const scan of roots) {
    const walk = (directory: string, depth: number) => {
      if (++visited > 10000 || depth > 6) {
        warnings.push({path: directory, code: 'DISCOVERY_LIMIT'});
        return;
      }
      try {
        const canonicalDir = canonicalRegularEntry(directory, 'directory');
        if (!canonicalDir) return;
        const path = join(canonicalDir, 'SKILL.md');
        if (existsSync(path)) {
          const canonicalFile = canonicalRegularEntry(path, 'file');
          if (!canonicalFile) {
            errors.push({path, code: 'UNSAFE_SKILL_PATH'});
            return;
          }
          const shortPath = scan.pluginId
            ? `plugin:${scan.pluginId}/${relative(scan.path, path) || 'SKILL.md'}`
            : scan.source === 'project'
              ? relative(repo, path)
              : scan.source === 'user'
                ? `~/${relative(home, path)}`
                : `system/skills/${relative(systemRoot, path)}`;
          if (
            options.canRead &&
            !options.canRead(scan.source === 'project' ? relative(options.workspace.root, path) : shortPath, path)
          ) {
            errors.push({path: shortPath, code: 'DENIED'});
            return;
          }
          const root = new WorkspaceRoot(directory),
            file = root.resolve('SKILL.md');
          const text = readSkillFile(root, file);
          const {body: _body, ...parsed} = parseSkillDocument(text);
          const metadata: SkillMetadata = {
            ...parsed,
            path,
            directory,
            shortPath,
            source: scan.source,
            kind: 'skill',
            ...(scan.pluginId ? {pluginId: scan.pluginId} : {}),
          };
          if (entries.has(parsed.name)) warnings.push({path: shortPath, code: 'DUPLICATE_NAME'});
          else
            entries.set(parsed.name, {
              metadata,
              file: {...file, relative: shortPath},
              root,
              logical: path,
              fileName: 'SKILL.md',
            });
          return;
        }
        const children = readdirSync(directory, {withFileTypes: true})
          .sort((a, b) => a.name.localeCompare(b.name))
          .filter(
            item =>
              item.isDirectory() &&
              !item.name.startsWith('.') &&
              !VENDORED_DIRECTORIES.includes(item.name.toLowerCase()),
          )
          .map(item => {
            const child = join(directory, item.name);
            return {child, rel: relative(repo, child)};
          });
        const ignoredChildren =
          scan.source === 'project' && children.length
            ? ignoredDirectories(
                repository,
                children.map(entry => entry.rel),
              )
            : undefined;
        for (const entry of children) {
          if (ignoredChildren?.has(entry.rel)) continue;
          walk(entry.child, depth + 1);
        }
      } catch {
        errors.push({path: directory, code: 'INVALID_OR_UNREADABLE_SKILL'});
      }
    };
    // Thiếu thư mục gốc là bình thường, lỗi phân quyền được ghi nhận làm chẩn đoán.
    if (existsSync(scan.path) && (scan.source !== 'project' || projectRootAllowed(scan.path))) walk(scan.path, 0);
  }

  // Lệnh prompt tuỳ chỉnh: `.cosmew/commands/**/*.md`, `.agents/commands/**/*.md`, `.claude/commands/**/*.md` (ADR 0124).
  const commandRoots: {path: string; source: 'project' | 'user'; pluginId?: string}[] = [];
  for (const scope of scopes) {
    if (!ignoredRoots.has(relative(repo, scope) || '.'))
      for (const dir of ['.cosmew', '.agents', '.claude'])
        commandRoots.push({path: join(scope, dir, 'commands'), source: 'project'});
  }
  for (const dir of ['.cosmew', '.agents', '.claude'])
    commandRoots.push({path: join(home, dir, 'commands'), source: 'user'});
  for (const extra of options.extraCommandRoots?.() ?? []) {
    commandRoots.push({path: extra.path, source: 'user', pluginId: extra.pluginId});
  }

  for (const scan of commandRoots) {
    const walkCommands = (directory: string, depth: number, prefixParts: string[]) => {
      if (++visited > 10000 || depth > 4) {
        warnings.push({path: directory, code: 'DISCOVERY_LIMIT'});
        return;
      }
      try {
        const canonicalDir = canonicalRegularEntry(directory, 'directory');
        if (!canonicalDir) return;
        const dirEntries = readdirSync(canonicalDir, {withFileTypes: true})
          .sort((a, b) => a.name.localeCompare(b.name))
          .filter(item => !item.name.startsWith('.') && !VENDORED_DIRECTORIES.includes(item.name.toLowerCase()));
        const ignoredChildren =
          scan.source === 'project' && dirEntries.length
            ? ignoredDirectories(
                repository,
                dirEntries.map(item => relative(repo, join(canonicalDir, item.name))),
              )
            : undefined;
        for (const item of dirEntries) {
          const child = join(canonicalDir, item.name);
          if (ignoredChildren?.has(relative(repo, child))) continue;
          if (item.isDirectory()) {
            walkCommands(child, depth + 1, [...prefixParts, item.name]);
            continue;
          }
          if (!item.isFile() || !item.name.toLowerCase().endsWith('.md')) continue;
          if (!canonicalRegularEntry(child, 'file')) {
            errors.push({path: child, code: 'UNSAFE_SKILL_PATH'});
            continue;
          }
          const shortPath = scan.pluginId
            ? `plugin:${scan.pluginId}/commands/${relative(scan.path, child)}`
            : scan.source === 'project'
              ? relative(repo, child)
              : `~/${relative(home, child)}`;
          if (
            options.canRead &&
            !options.canRead(scan.source === 'project' ? relative(options.workspace.root, child) : shortPath, child)
          ) {
            errors.push({path: shortPath, code: 'DENIED'});
            continue;
          }
          const baseStem = item.name.slice(0, -3);
          const fallbackName = [...prefixParts, baseStem].join(':');
          if (fallbackName.length > 64 || !SKILL_NAME.test(fallbackName)) {
            errors.push({path: shortPath, code: 'INVALID_OR_UNREADABLE_SKILL'});
            continue;
          }
          const root = new WorkspaceRoot(directory);
          const file = root.resolve(item.name);
          const text = readSkillFile(root, file);
          const {body: _body, ...parsed} = parseCommandDocument(text, fallbackName);
          const metadata: SkillMetadata = {
            ...parsed,
            path: child,
            directory,
            shortPath,
            source: scan.source,
            kind: 'command',
            ...(scan.pluginId ? {pluginId: scan.pluginId} : {}),
          };
          if (entries.has(parsed.name)) warnings.push({path: shortPath, code: 'DUPLICATE_NAME'});
          else
            entries.set(parsed.name, {
              metadata,
              file: {...file, relative: shortPath},
              root,
              logical: child,
              fileName: item.name,
              fallbackName,
            });
        }
      } catch {
        errors.push({path: directory, code: 'INVALID_OR_UNREADABLE_SKILL'});
      }
    };
    if (existsSync(scan.path) && (scan.source !== 'project' || projectRootAllowed(scan.path)))
      walkCommands(scan.path, 0, []);
  }
}
