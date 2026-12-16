import {
  FutrynError,
  type ProjectContextOptions,
  type ProjectContextSnapshot,
  type ProjectInstructionReader,
} from '@cosmew/contracts';
import {ignoredDirectory} from '../fs/files';
import {WorkspaceDenied, type WorkspaceRoot} from '../fs/paths';
import {
  byteLength,
  bytePrefix,
  findMatchingRules,
  hashContent,
  loadRuleSources,
  renderInstructions,
  type LoadedSource,
  type LoadState,
} from './rule-discovery';
import {
  MAX_IMPORT_DEPTH,
  MAX_NESTED_INSTRUCTION_DIRECTORIES,
  extractAtImports,
  nestedLabel,
  resolveImportRelative,
  scopesOf,
} from './rules-parser';

export class ProjectContextLoader {
  private readonly budget: number;
  private readonly fileBudget: number;
  constructor(
    private readonly workspace: WorkspaceRoot,
    private readonly reader: ProjectInstructionReader,
    private readonly options: ProjectContextOptions = {},
  ) {
    this.budget = options.maxBytes ?? 32768;
    this.fileBudget = options.maxFileBytes ?? 16384;
    if (![this.budget, this.fileBudget].every(n => Number.isSafeInteger(n) && n >= 0 && n <= 65536))
      throw new FutrynError('INVALID_INPUT');
  }

  /** Các phạm vi đã thuộc chuỗi thư mục làm việc; quá trình tìm kiếm lồng nhau không lặp lại chúng. */
  baseScopes(): Set<string> {
    try {
      const directory = this.workspace.resolve(this.options.workingDirectory ?? '.');
      return new Set(directory.kind === 'directory' ? scopesOf(directory.relative) : ['.']);
    } catch {
      return new Set(['.']);
    }
  }

  /**
   * AGENTS.md lồng nhau (ADR 0041, theo `read` của OpenCode): các thư mục nằm giữa `directory` và
   * chuỗi thư mục làm việc có chứa chỉ dẫn. Chỉ trả về các thư mục chưa có trong `known`.
   */
  async nestedScopes(directory: string, known: ReadonlySet<string>, signal?: AbortSignal): Promise<string[]> {
    const base = this.baseScopes();
    const found: string[] = [];
    for (const scope of scopesOf(directory)) {
      if (base.has(scope)) continue;
      // Thư viện phụ thuộc, sản phẩm build và file bị ignore là văn bản bên thứ ba, không bao giờ là chỉ dẫn.
      if (ignoredDirectory(this.workspace, scope)) break;
      if (known.has(scope)) continue;
      for (const name of ['CLAUDE.md', 'AGENTS.override.md', 'AGENTS.md']) {
        signal?.throwIfAborted();
        const result = await this.reader.read(`${scope}/${name}`, 1, signal).catch(() => null);
        if (result && result.status === 'ok') {
          found.push(scope);
          break;
        }
      }
    }
    return found;
  }

  /**
   * Các rule phạm vi đường dẫn dưới `.cosmew/rules` / `.claude/rules` có glob frontmatter `paths:` khớp
   * `fileRelative` và chưa xuất hiện trong `knownRulePaths` (ADR 0124).
   */
  async matchingRules(
    fileRelative: string,
    knownRulePaths: ReadonlySet<string>,
    signal?: AbortSignal,
  ): Promise<{path: string; paths: string[]; content: string; truncated: boolean}[]> {
    return findMatchingRules(
      this.workspace,
      this.reader,
      Math.min(this.fileBudget, this.budget),
      fileRelative,
      knownRulePaths,
      signal,
    );
  }

  /** Chuỗi thư mục làm việc, tiếp theo là phạm vi `nested`, rồi các file `.cosmew/.claude/rules` khớp. */
  async load(
    signal?: AbortSignal,
    nested: readonly string[] = [],
    activeFiles: readonly string[] = [],
  ): Promise<ProjectContextSnapshot> {
    const root = this.workspace.root;
    const state: LoadState = {root, cwd: '', sources: [], diagnostics: [], seen: new Set()};
    let cwd: string | null = null;
    const finish = (): ProjectContextSnapshot => {
      const content = cwd ? renderInstructions(root, cwd, state.sources) : '';
      const metadata = state.sources.map(({content: _content, ...source}) => source);
      return {
        root,
        workingDirectory: cwd,
        sources: metadata,
        diagnostics: state.diagnostics,
        budgetBytes: this.budget,
        usedBytes: byteLength(content),
        fingerprint: hashContent(
          JSON.stringify({root, cwd, content, diagnostics: state.diagnostics, budget: this.budget}),
        ),
        loadedAt: new Date().toISOString(),
        content,
      };
    };
    signal?.throwIfAborted();
    if (!this.budget || !this.fileBudget) {
      state.diagnostics.push({code: 'DISABLED_BY_BUDGET'});
      return finish();
    }
    let directory;
    try {
      directory = this.workspace.resolve(this.options.workingDirectory ?? '.');
    } catch (error) {
      state.diagnostics.push({
        code:
          error instanceof WorkspaceDenied && error.reason === 'outside-workspace'
            ? 'WORKING_DIRECTORY_DENIED'
            : 'WORKING_DIRECTORY_UNAVAILABLE',
      });
      return finish();
    }
    if (directory.kind !== 'directory') {
      state.diagnostics.push({code: 'WORKING_DIRECTORY_NOT_DIRECTORY'});
      return finish();
    }
    cwd = directory.absolute;
    state.cwd = cwd;
    const parts = directory.relative === '.' ? [] : directory.relative.split('/');
    if (parts.length >= 32) {
      state.diagnostics.push({code: 'DEPTH_LIMIT'});
      return finish();
    }
    const done = new Set<string>();
    for (const scope of scopesOf(directory.relative)) {
      done.add(scope);
      await this.loadScope(scope, state, signal);
    }
    // Phạm vi lồng nhau: thứ tự tất định, mỗi thư mục cha một lần, giới hạn tương tự chuỗi chính.
    const extra = [...new Set(nested)]
      .filter(scope => scope && scope !== '.' && !scope.startsWith('/') && !scope.split('/').includes('..'))
      .sort()
      .slice(0, MAX_NESTED_INSTRUCTION_DIRECTORIES);
    for (const directoryScope of extra) {
      if (directoryScope.split('/').length >= 32) continue;
      for (const scope of scopesOf(directoryScope)) {
        if (done.has(scope)) continue;
        done.add(scope);
        if (ignoredDirectory(this.workspace, scope)) break;
        await this.loadScope(scope, state, signal, true);
      }
    }
    await loadRuleSources(
      this.workspace,
      this.reader,
      Math.min(this.fileBudget, this.budget),
      state,
      activeFiles,
      (source, loadState) => this.appendSource(source, loadState),
      signal,
    );
    return finish();
  }

  private appendSource(source: LoadedSource, state: LoadState): boolean {
    const {root, cwd, sources, diagnostics} = state;
    if (byteLength(renderInstructions(root, cwd, [...sources, source])) > this.budget) {
      let low = 0,
        high = byteLength(source.content);
      const original = source.content;
      while (low < high) {
        const mid = Math.ceil((low + high) / 2),
          content = bytePrefix(original, mid);
        const candidate = {
          ...source,
          content,
          bytes: byteLength(content),
          hash: hashContent(content),
          truncated: true,
        };
        if (byteLength(renderInstructions(root, cwd, [...sources, candidate])) <= this.budget) low = mid;
        else high = mid - 1;
      }
      source.content = bytePrefix(original, low);
      source.bytes = byteLength(source.content);
      source.hash = hashContent(source.content);
      source.truncated = true;
    }
    if (!source.content.trim() || byteLength(renderInstructions(root, cwd, [...sources, source])) > this.budget) {
      diagnostics.push({path: source.path, code: 'BUDGET_EXHAUSTED'});
      return false;
    }
    sources.push(source);
    if (source.truncated) diagnostics.push({path: source.path, code: 'TRUNCATED'});
    return true;
  }

  private async loadImports(
    parentPath: string,
    parentRawContent: string,
    scope: string,
    state: LoadState,
    signal: AbortSignal | undefined,
    depth: number,
  ): Promise<void> {
    const imports = extractAtImports(parentRawContent);
    if (!imports.length) return;
    if (depth >= MAX_IMPORT_DEPTH) {
      state.diagnostics.push({path: parentPath, code: 'IMPORT_DEPTH_LIMIT'});
      return;
    }
    for (const target of imports) {
      signal?.throwIfAborted();
      const resolvedPath = resolveImportRelative(parentPath, target);
      if (!resolvedPath) {
        state.diagnostics.push({path: target, code: 'INVALID_IMPORT_PATH'});
        continue;
      }
      let result;
      try {
        result = await this.reader.read(resolvedPath, Math.min(this.fileBudget, this.budget), signal, 'import');
      } catch (error) {
        if (signal?.aborted || (error instanceof FutrynError && error.code === 'CANCELLED'))
          throw new FutrynError('CANCELLED');
        state.diagnostics.push({path: resolvedPath, code: 'READ_FAILED'});
        continue;
      }
      signal?.throwIfAborted();
      if (result.status === 'missing') continue;
      if (result.status !== 'ok') {
        state.diagnostics.push({path: resolvedPath, code: result.code});
        continue;
      }
      if (state.seen.has(result.canonicalPath)) continue;
      state.seen.add(result.canonicalPath);
      if (!result.content.trim()) continue;
      const source: LoadedSource = {
        path: resolvedPath,
        canonicalPath: result.canonicalPath,
        scope,
        kind: 'import',
        hash: hashContent(result.content),
        bytes: byteLength(result.content),
        fileBytes: result.fileBytes,
        truncated: result.truncated,
        content: result.content,
      };
      const added = this.appendSource(source, state);
      if (added) await this.loadImports(resolvedPath, result.content, scope, state, signal, depth + 1);
    }
  }

  private async loadScope(scope: string, state: LoadState, signal?: AbortSignal, nested = false): Promise<void> {
    const {diagnostics, seen} = state;
    signal?.throwIfAborted();
    for (const name of ['CLAUDE.md', 'AGENTS.override.md', 'AGENTS.md']) {
      const path = scope === '.' ? name : `${scope}/${name}`;
      let result;
      try {
        result = await this.reader.read(path, Math.min(this.fileBudget, this.budget), signal);
      } catch (error) {
        if (signal?.aborted || (error instanceof FutrynError && error.code === 'CANCELLED'))
          throw new FutrynError('CANCELLED');
        diagnostics.push({path, code: 'READ_FAILED'});
        if (name === 'CLAUDE.md') continue;
        return;
      }
      signal?.throwIfAborted();
      if (result.status === 'missing') continue;
      if (result.status !== 'ok') {
        diagnostics.push({path, code: result.code});
        if (name === 'CLAUDE.md') continue;
        return;
      }
      if (seen.has(result.canonicalPath)) {
        diagnostics.push({path, code: 'DUPLICATE_SOURCE'});
        if (name === 'CLAUDE.md') continue;
        return;
      }
      seen.add(result.canonicalPath);
      if (!result.content.trim()) {
        diagnostics.push({path, code: 'EMPTY_FILE'});
        if (name === 'CLAUDE.md') continue;
        return;
      }
      // Nguồn lồng nhau nêu rõ bản chất: nội dung repository đứng dưới rule người dùng và host.
      const content = nested ? `${nestedLabel(path)}\n${result.content}` : result.content;
      const resolvedScope = nested ? `${scope} (nested)` : scope;
      const source: LoadedSource = {
        path,
        canonicalPath: result.canonicalPath,
        scope: resolvedScope,
        kind: 'instruction',
        hash: hashContent(content),
        bytes: byteLength(content),
        fileBytes: result.fileBytes,
        truncated: result.truncated,
        content,
      };
      const added = this.appendSource(source, state);
      if (added) await this.loadImports(path, result.content, resolvedScope, state, signal, 0);
      if (name !== 'CLAUDE.md') return;
    }
  }
}
