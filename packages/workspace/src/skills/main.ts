import {join} from 'node:path';
import type {SkillDiagnostic, SkillMetadata, SkillsReport, SkillVisibility} from '@cosmew/contracts';
import {WorkspaceDenied, type ResolvedPath} from '../fs/paths';
import {
  canonicalRegularEntry,
  discoverSkillsAndCommands,
  readSkillFile,
  type SkillCatalogOptions,
  type SkillEntry,
} from './discovery';
import {renderSkillCatalog} from './invocations';
import {SKILL_NAME, parseCommandDocument, parseSkillDocument} from './parser';

/** Phát hiện dạng snapshot. Chỉ đúng các file SKILL.md đã phát hiện mới được phân giải/đọc về sau. */
export class SkillCatalog {
  private readonly entries = new Map<string, SkillEntry>();
  private readonly errors: SkillDiagnostic[] = [];
  private readonly warnings: SkillDiagnostic[] = [];
  private readonly overrides?: () => Readonly<Record<string, SkillVisibility>>;
  private readonly options: SkillCatalogOptions;

  constructor(options: SkillCatalogOptions) {
    this.options = options;
    this.overrides = options.overrides;
    this.reload();
  }

  /** Quét lại tại chỗ gốc skill của dự án, người dùng và hệ thống để session đang chạy nhận thay đổi. */
  reload(): void {
    this.entries.clear();
    this.errors.length = 0;
    this.warnings.length = 0;
    discoverSkillsAndCommands(this.options, this.entries, this.errors, this.warnings);
  }

  report(): SkillsReport {
    const overrides = this.overrides?.() ?? {};
    const skills = [...this.entries.values()].map(({metadata}) => ({
      ...metadata,
      visibility: this.visibility(metadata, overrides),
    }));
    return structuredClone({
      skills,
      errors: this.errors,
      warnings: [...this.warnings, ...renderSkillCatalog(skills).warnings],
    });
  }

  allowsInvocation(name: string, user: boolean): boolean {
    const entry = this.entries.get(name);
    if (!entry) return true; // Bước phân giải báo tên không xác định qua luồng thường.
    const visibility = this.visibility(entry.metadata, this.overrides?.() ?? {});
    return visibility !== 'off' && (visibility !== 'user-invocable-only' || user);
  }

  private visibility(metadata: SkillMetadata, overrides: Readonly<Record<string, SkillVisibility>>): SkillVisibility {
    if (metadata.disableModelInvocation) return 'user-invocable-only';
    return Object.hasOwn(overrides, metadata.name) ? overrides[metadata.name]! : 'on';
  }

  resolve(name: string): ResolvedPath {
    if (name.length > 64 || !SKILL_NAME.test(name)) throw new WorkspaceDenied('invalid-path');
    const entry = this.entries.get(name);
    if (!entry) throw new WorkspaceDenied('not-found');
    if (
      canonicalRegularEntry(entry.logical, 'file') !== entry.file.absolute ||
      canonicalRegularEntry(entry.metadata.directory, 'directory') !== entry.root.root
    )
      throw new WorkspaceDenied('outside-workspace');
    const file = entry.root.resolve(entry.fileName);
    if (file.absolute !== entry.file.absolute) throw new WorkspaceDenied('outside-workspace');
    return {...file, relative: entry.metadata.shortPath};
  }

  isStateSkillFile(absolute: string, state?: string): boolean {
    return (
      !!state &&
      (absolute.startsWith(join(state, 'skills') + '/') ||
        absolute.startsWith(join(state, 'commands') + '/') ||
        absolute.startsWith(join(state, 'plugins') + '/')) &&
      [...this.entries.values()].some(
        e =>
          e.file.absolute === absolute &&
          e.metadata.source === 'user' &&
          (e.metadata.shortPath.startsWith('~/.cosmew/skills/') ||
            e.metadata.shortPath.startsWith('~/.cosmew/commands/') ||
            Boolean(e.metadata.pluginId)),
      )
    );
  }

  read(name: string): {content: string; directory: string} {
    const file = this.resolve(name),
      entry = this.entries.get(name)!;
    const content = readSkillFile(entry.root, file);
    const parsed =
      entry.metadata.kind === 'command'
        ? parseCommandDocument(content, entry.fallbackName ?? name)
        : parseSkillDocument(content);
    if (parsed.name !== name) throw new WorkspaceDenied('invalid-path');
    return {content, directory: entry.root.root};
  }

  /** Chỉ gồm thư mục của các skill người dùng đã phát hiện, không bao giờ là toàn bộ gốc skill trong home. */
  userDirectories(): string[] {
    return [...this.entries.values()].filter(e => e.metadata.source === 'user').map(e => e.root.root);
  }

  scriptDirectories(): string[] {
    return [...this.entries.values()].map(e => e.root.root);
  }

  instructions(): string {
    return renderSkillCatalog(this.report().skills).instructions;
  }
}
