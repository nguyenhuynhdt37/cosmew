import {existsSync, lstatSync, readdirSync, realpathSync} from 'node:fs';
import {dirname, join, relative, resolve} from 'node:path';
import {homedir} from 'node:os';
import type {AgentDefinitionDiagnostic, AgentDefinitionsReport, CustomAgentDefinition} from '@cosmew/contracts';
import {WorkspaceRoot} from '../fs/paths';
import {ignoredDirectories} from '../fs/files';
import {SKILL_NAME, scalar} from './parser';

/** File định nghĩa agent tuỳ chỉnh bị giới hạn nhỏ hơn skill: toàn bộ nội dung đi thẳng vào ngữ cảnh của agent con. */
export const AGENT_FILE_BYTES = 32768;
export const AGENT_DESCRIPTION_CHARS = 1024;
const MAX_AGENT_FILES = 256;

const invalid = (): never => {
  throw new Error('INVALID_AGENT_FRONTMATTER');
};

function toolList(raw: string, continuation: string[]): string[] {
  const items: string[] = [];
  const clean = (text: string) => {
    const item = text.trim().replace(/^(['"])(.*)\1$/, '$2');
    if (item) items.push(item);
  };
  const value = raw.trim();
  if (!value) {
    for (const line of continuation) {
      if (!line.trim()) continue;
      const entry = /^\s*-\s+(.+)$/.exec(line);
      if (!entry) return invalid();
      clean(entry[1]!.replace(/\s+#.*$/, ''));
    }
  } else if (value.startsWith('[')) {
    if (!value.endsWith(']') || continuation.some(line => line.trim())) return invalid();
    for (const part of value.slice(1, -1).split(',')) clean(part);
  } else {
    if (continuation.some(line => line.trim())) return invalid();
    for (const part of value.replace(/\s+#.*$/, '').split(/[,\s]+/)) clean(part);
  }
  if (items.length > 64 || items.some(item => !/^[A-Za-z][\w.:-]{0,63}$/.test(item))) return invalid();
  return items;
}

/**
 * File agent tối giản kiểu Claude Code: frontmatter `---` gồm `name`, `description`, `tools` (danh sách dấu phẩy, flow
 * hay block), `model`, `reasoning_effort`; phần thân Markdown là chỉ dẫn cho agent. Mọi khoá khác
 * (`permissionMode`, `hooks`, `disallowedTools`...) không có ngữ nghĩa tại đây và không bao giờ cấp quyền.
 */
export function parseAgentDocument(content: string): Omit<CustomAgentDefinition, 'source' | 'shortPath'> {
  if (Buffer.byteLength(content) > AGENT_FILE_BYTES || content.includes('\0')) return invalid();
  const normalized = content.replace(/^﻿/, '').replaceAll('\r\n', '\n');
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(normalized);
  if (!match) return invalid();
  const lines = match[1]!.split('\n');
  const fields = new Map<string, unknown>();
  const keys = new Set(['name', 'description', 'tools', 'model', 'reasoning_effort', 'reasoning-effort']);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const entry = /^([a-zA-Z][\w-]*):(?:\s+(.*))?$/.exec(line);
    if (!entry) return invalid();
    const key = entry[1]!,
      value = entry[2]?.trim() ?? '';
    const continuation: string[] = [];
    while (i + 1 < lines.length && (/^\s/.test(lines[i + 1]!) || !lines[i + 1]!.trim())) continuation.push(lines[++i]!);
    if (!keys.has(key)) continue;
    const canonical = key === 'reasoning-effort' ? 'reasoning_effort' : key;
    if (fields.has(canonical)) return invalid();
    if (canonical === 'tools') {
      fields.set(canonical, toolList(value, continuation));
    } else if (/^[|>][-+]?$/.test(value)) {
      if (!continuation.length) return invalid();
      const indent = Math.min(...continuation.filter(s => s.trim()).map(s => s.length - s.trimStart().length));
      const text = continuation.map(s => s.slice(indent)).join(value[0] === '>' ? ' ' : '\n');
      fields.set(canonical, text.trim());
    } else {
      if (continuation.some(s => s.trim())) return invalid();
      fields.set(canonical, scalar(value));
    }
  }
  const name = fields.get('name'),
    description = fields.get('description'),
    model = fields.get('model'),
    effort = fields.get('reasoning_effort'),
    tools = fields.get('tools');
  if (
    typeof name !== 'string' ||
    !SKILL_NAME.test(name) ||
    typeof description !== 'string' ||
    !description.trim() ||
    description.length > AGENT_DESCRIPTION_CHARS ||
    (model !== undefined && (typeof model !== 'string' || model.length > 200)) ||
    (effort !== undefined && (typeof effort !== 'string' || effort.length > 40))
  )
    return invalid();
  return {
    name,
    description: description.trim(),
    tools: Array.isArray(tools) ? (tools as string[]) : null,
    ...(typeof model === 'string' && model.trim() ? {model: model.trim()} : {}),
    ...(typeof effort === 'string' && effort.trim() ? {reasoningEffort: effort.trim()} : {}),
    body: normalized.slice(match[0].length).trim(),
  };
}

interface Entry {
  definition: CustomAgentDefinition;
  path: string;
}

/**
 * Phát hiện dạng snapshot cho các agent tuỳ chỉnh (S5b, ADR 0058): từ workspace ngược lên gốc repository, phạm vi gần trước
 * (`.cosmew`, `.claude`, `.agents` ở mỗi cấp), rồi tới các gốc state của người dùng. File phải là
 * file thường, không symlink, UTF-8 có giới hạn `*.md`; định nghĩa đầu tiên của mỗi tên được ưu tiên. Bước phát hiện không quyết định
 * quyền: mọi định nghĩa đều là dữ liệu không tin cậy.
 */
export class AgentDefinitionCatalog {
  private readonly entries = new Map<string, Entry>();
  private readonly errors: AgentDefinitionDiagnostic[] = [];
  private readonly warnings: AgentDefinitionDiagnostic[] = [];
  private readonly options: {
    workspace: WorkspaceRoot;
    home?: string;
    canRead?: (relative: string, absolute: string) => boolean;
    reserved?: (name: string) => boolean;
    /** Các gốc agent bổ sung từ plugin người dùng đang bật (ADR 0125). */
    extraRoots?: () => readonly {path: string; pluginId: string}[];
  };
  constructor(options: {
    workspace: WorkspaceRoot;
    home?: string;
    /** Policy Read của dự án/người dùng: rule deny và ask ẩn định nghĩa đi (cùng cơ chế hook mà skill dùng). */
    canRead?: (relative: string, absolute: string) => boolean;
    /** Các tên dành riêng cho loại built-in; định nghĩa trùng tên sẽ giữ nguyên built-in và phát cảnh báo. */
    reserved?: (name: string) => boolean;
    /** Các gốc agent bổ sung từ plugin người dùng đang bật (ADR 0125). */
    extraRoots?: () => readonly {path: string; pluginId: string}[];
  }) {
    this.options = options;
    this.reload();
  }
  /** Quét lại tại chỗ các gốc agent của dự án, người dùng và plugin đang bật. */
  reload(): void {
    this.entries.clear();
    this.errors.length = 0;
    this.warnings.length = 0;
    const {options} = this;
    const homePath = resolve(options.home ?? (process.env.HOME || homedir()));
    let home = homePath;
    try {
      home = realpathSync(homePath);
    } catch {
      /* Thiếu thư mục gốc người dùng không làm tắt agent của dự án. */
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
    // Chỉ các gốc dự án đang tồn tại mới kiểm tra Git ignore (không chạy tiến trình `git check-ignore` khi không
    // có gốc nào); gốc tạo sau thời điểm này bị bỏ qua cho tới lần nạp lại tiếp theo.
    const checkedProjectRoots = new Set<string>();
    for (const scope of scopes)
      for (const dir of ['.cosmew', '.claude', '.agents'])
        if (existsSync(join(scope, dir, 'agents'))) checkedProjectRoots.add(join(scope, dir, 'agents'));
    const ignoredDirs = checkedProjectRoots.size
      ? ignoredDirectories(repository, [
          ...scopes.map(scope => relative(repo, scope) || '.'),
          ...[...checkedProjectRoots].map(path => relative(repo, path)),
        ])
      : new Set<string>();
    const roots: {path: string; source: 'project' | 'user'; pluginId?: string}[] = [];
    for (const scope of scopes) {
      if (!ignoredDirs.has(relative(repo, scope) || '.'))
        for (const dir of ['.cosmew', '.claude', '.agents'])
          roots.push({path: join(scope, dir, 'agents'), source: 'project'});
    }
    for (const dir of ['.cosmew', '.claude']) roots.push({path: join(home, dir, 'agents'), source: 'user'});
    for (const extra of options.extraRoots?.() ?? []) {
      roots.push({path: extra.path, source: 'user', pluginId: extra.pluginId});
    }
    let files = 0;
    for (const scan of roots) {
      try {
        if (!existsSync(scan.path)) continue;
        if (
          scan.source === 'project' &&
          (!checkedProjectRoots.has(scan.path) || ignoredDirs.has(relative(repo, scan.path)))
        )
          continue;
        if (!lstatSync(scan.path).isDirectory() || realpathSync(scan.path) !== scan.path) {
          this.errors.push({path: this.short(scan, scan.path, repo, home), code: 'UNSAFE_AGENT_PATH'});
          continue;
        }
        for (const item of readdirSync(scan.path, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name))) {
          if (!item.name.toLowerCase().endsWith('.md') || item.name.startsWith('.')) continue;
          const path = join(scan.path, item.name);
          const shortPath = this.short(scan, path, repo, home);
          if (++files > MAX_AGENT_FILES) {
            this.warnings.push({path: shortPath, code: 'DISCOVERY_LIMIT'});
            break;
          }
          try {
            if (!lstatSync(path).isFile() || realpathSync(path) !== path) {
              this.errors.push({path: shortPath, code: 'UNSAFE_AGENT_PATH'});
              continue;
            }
            const rel = scan.source === 'project' ? relative(options.workspace.root, path) : shortPath;
            if (options.canRead && !options.canRead(rel, path)) {
              this.errors.push({path: shortPath, code: 'DENIED'});
              continue;
            }
            const parsed = this.readDefinition(path);
            const definition: CustomAgentDefinition = {
              ...parsed,
              source: scan.source,
              shortPath,
              ...(scan.pluginId ? {pluginId: scan.pluginId} : {}),
            };
            if (options.reserved?.(parsed.name)) {
              this.warnings.push({path: shortPath, code: 'BUILTIN_NAME_CLASH'});
              continue;
            }
            const key = parsed.name.toLowerCase();
            if (this.entries.has(key)) this.warnings.push({path: shortPath, code: 'DUPLICATE_NAME'});
            else this.entries.set(key, {definition, path});
          } catch {
            this.errors.push({path: shortPath, code: 'INVALID_OR_UNREADABLE_AGENT'});
          }
        }
      } catch {
        this.errors.push({path: this.short(scan, scan.path, repo, home), code: 'INVALID_OR_UNREADABLE_AGENT'});
      }
    }
  }
  private short(
    scan: {source: 'project' | 'user'; path: string; pluginId?: string},
    path: string,
    repo: string,
    home: string,
  ): string {
    if (scan.pluginId) return `plugin:${scan.pluginId}/agents/${relative(scan.path, path) || '.'}`;
    return scan.source === 'project' ? relative(repo, path) : `~/${relative(home, path)}`;
  }
  private readDefinition(path: string): Omit<CustomAgentDefinition, 'source' | 'shortPath'> {
    const root = new WorkspaceRoot(dirname(path));
    const file = root.resolve(path.slice(dirname(path).length + 1));
    const {bytes, size} = root.readBytes(file, AGENT_FILE_BYTES + 1);
    if (size > AGENT_FILE_BYTES) throw new Error('AGENT_TOO_LARGE');
    return parseAgentDocument(new TextDecoder('utf-8', {fatal: true}).decode(bytes));
  }
  /** Các định nghĩa không kèm phần thân, xếp theo thứ tự ưu tiên. */
  report(): AgentDefinitionsReport {
    return structuredClone({
      definitions: [...this.entries.values()].map(({definition: {body: _body, ...rest}}) => rest),
      errors: this.errors,
      warnings: this.warnings,
    });
  }
  /** Đọc và xác thực lại một định nghĩa tại thời điểm spawn (phát hiện mọi thay thế/chỉnh sửa sau khi khám phá). */
  load(name: string): CustomAgentDefinition | undefined {
    const entry = this.entries.get(name.trim().toLowerCase());
    if (!entry) return undefined;
    if (realpathSync(entry.path) !== entry.path || !lstatSync(entry.path).isFile()) return undefined;
    const parsed = this.readDefinition(entry.path);
    if (parsed.name.toLowerCase() !== name.trim().toLowerCase()) return undefined;
    return {...parsed, source: entry.definition.source, shortPath: entry.definition.shortPath};
  }
}
