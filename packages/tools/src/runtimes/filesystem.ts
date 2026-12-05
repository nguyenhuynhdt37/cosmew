import {fstatSync, readSync} from 'node:fs';
import {FutrynError, readOptimizationFlags, type Message, type readVisibilityFor} from '@cosmew/contracts';
import {contentHash, looksBinary, MAX_PATCH_FILE_BYTES, type ResolvedPath} from '@cosmew/workspace';
import type {z} from 'zod';
import {runRead, type ReadOutcome} from '../builtin/read';
import {candidateFiles, compilePattern, formatGrep, grepQuery, runGlob, globInput, grepInput} from '../builtin/search';
import {locateRipgrep, ripgrepSearch, visibleHits, type FileHits} from '../builtin/ripgrep';
import type {GrepWorkerRequest} from '../builtin/grep-worker';
import {LIMITS} from '../limits';
import {readDecision, type ToolDispatcherOptions, type ToolOutput} from '../context';
import {readTargetDecision, resolveWorkspacePath} from '../working-roots';
import {ReadLedger, type HydratedWorkspaceFile} from './read-ledger';
import {readTextPage, type TextReadInput} from '../read-text-page';
import {ReadCursor, readCursorUnavailable} from '../read-cursor';

/** Filesystem operations on workspace-checked targets; invoked after orchestration. */
export class FileSystemRuntime {
  /** File versions the model has seen; edit/write require it (ADR 0038). */
  readonly readElision = readOptimizationFlags().readElision;
  readonly ledger = new ReadLedger(this.readElision);
  private readonly cursor: ReadCursor;
  constructor(private readonly options: ToolDispatcherOptions) {
    this.cursor = new ReadCursor(options);
  }

  hydrateSessionMessages(messages: readonly Message[], options?: {clear?: boolean}): void {
    if (options?.clear) this.ledger.clear();
    if (!messages.length) return;
    const byRawPath = new Map<string, HydratedWorkspaceFile | null>();
    // Cache disk reads and hashes per canonical ledger key so repeated reads in long histories hash once.
    const byKey = new Map<string, HydratedWorkspaceFile>();
    const resolveWorkspaceFile = (rawPath: string): HydratedWorkspaceFile | undefined => {
      if (byRawPath.has(rawPath)) return byRawPath.get(rawPath) ?? undefined;
      const resolved = this.resolveHydratedFile(rawPath, byKey);
      byRawPath.set(rawPath, resolved ?? null);
      return resolved;
    };
    this.ledger.hydrateFromMessages(messages, resolveWorkspaceFile);
  }

  private resolveHydratedFile(
    rawPath: string,
    byKey: Map<string, HydratedWorkspaceFile>,
  ): HydratedWorkspaceFile | undefined {
    if (!rawPath || rawPath.length > 1024 || rawPath.includes('\0')) return undefined;
    let file: ResolvedPath;
    try {
      file = resolveWorkspacePath(this.options, rawPath);
    } catch {
      return undefined;
    }
    if (file.kind !== 'file') return undefined;
    // Never bypass readPolicy, secret-file protections, or working-directory boundaries during hydration.
    if (readTargetDecision(this.options, file).effect !== 'allow') return undefined;
    const cached = byKey.get(file.relative);
    if (cached) return cached;
    const inspected = this.inspectHydratedFile(file);
    byKey.set(file.relative, inspected);
    return inspected;
  }

  private inspectHydratedFile(file: ResolvedPath): HydratedWorkspaceFile {
    try {
      return this.options.workspace.openReadVerified(file, (fd, stat) => {
        if (stat.size > MAX_PATCH_FILE_BYTES) return {key: file.relative, currentHash: null};
        const length = stat.size;
        const buffer = Buffer.allocUnsafe(length);
        let filled = 0;
        while (filled < length) {
          const count = readSync(fd, buffer, filled, length - filled, filled);
          if (count === 0) break;
          filled += count;
        }
        const after = fstatSync(fd);
        if (filled !== length || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) {
          return {key: file.relative, currentHash: null};
        }
        const bytes = buffer.subarray(0, filled);
        if (looksBinary(bytes) || bytes.includes(0)) return {key: file.relative, currentHash: null};
        let text: string;
        try {
          text = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes);
        } catch {
          return {key: file.relative, currentHash: null};
        }
        const currentLines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
        if (currentLines.at(-1) === '') currentLines.pop();
        return {key: file.relative, currentHash: contentHash(text), currentLines};
      });
    } catch {
      return {key: file.relative, currentHash: null};
    }
  }
  read(
    file: ResolvedPath,
    input: TextReadInput,
    callId?: string,
    signal?: AbortSignal,
    qaReadPaths?: true,
    binding?: ReturnType<typeof readVisibilityFor>,
  ): ReadOutcome & {archiveReadProjection?: true} {
    signal?.throwIfAborted();
    const redact = (text: string) => this.options.redact(text);
    if (input.cursor)
      return qaReadPaths ? readCursorUnavailable() : this.cursor.resume(file, input.path, input.cursor, signal);
    const offset = input.offset ?? 1;
    if (!qaReadPaths && offset > 0) {
      const selection = input.column === undefined ? {limit: input.limit ?? LIMITS.readLines} : {column: input.column};
      const continued = this.cursor.start(file, input.path, offset, selection, signal);
      if (continued) return continued;
    }
    if (input.column !== undefined) {
      const page = readTextPage(this.options.workspace, file, input, redact, signal);
      return page && !('outcome' in page)
        ? page
        : {ok: false, code: 'INVALID_INPUT', message: 'Column reads require a plain-text file.'};
    }
    if (this.readElision && !qaReadPaths) {
      this.ledger.countRead();
      const page = readTextPage(this.options.workspace, file, input, redact, signal);
      if (page && !('outcome' in page)) return page;
      if (page) {
        const sessionId = this.options.sessionId?.();
        const snapshot =
          callId && sessionId
            ? binding
              ? binding.sessionId === sessionId
                ? binding.snapshot
                : undefined
              : this.visibleReadContext(callId, sessionId)
            : undefined;
        signal?.throwIfAborted();
        const result = this.ledger.renderRead(
          page,
          file,
          redact,
          snapshot && callId && sessionId ? {snapshot, sessionId, callId, force: input.force} : undefined,
        );
        if (result.bytes && page.fileHash) this.ledger.recordHash(file.relative, page.fileHash);
        return result;
      }
    }
    const outcome = runRead(
      this.options.workspace,
      file,
      input,
      this.options.stateDirectory,
      redact,
      this.options.readPolicy,
    );
    signal?.throwIfAborted();
    if (outcome.ok && outcome.bytes) this.ledger.recordBytes(file.relative, outcome.bytes);
    return outcome;
  }
  private visibleReadContext(callId: string, sessionId: string) {
    try {
      return this.options.readVisibility?.(callId, sessionId);
    } catch {
      // A missing or unavailable context attestation means the model needs the page.
      return undefined;
    }
  }
  glob(file: ResolvedPath, input: z.infer<typeof globInput>) {
    return runGlob(this.options.workspace, file, input, this.options.stateDirectory, this.options.readPolicy);
  }
  instruction(file: ResolvedPath, maxBytes: number) {
    return this.options.workspace.readBytes(file, maxBytes);
  }
  grep(
    base: ResolvedPath,
    input: z.infer<typeof grepInput>,
    signal?: AbortSignal,
    qaReadPaths?: true,
  ): Promise<ToolOutput> {
    const deadline = Date.now() + (this.options.searchDeadlineMs ?? LIMITS.deadlineMs);
    return this.ripgrep
      ? this.grepWithRipgrep(this.ripgrep, base, input, deadline, signal, qaReadPaths)
      : this.grepBuiltIn(base, input, deadline, signal, qaReadPaths);
  }

  /** Trusted ripgrep, resolved once; null selects the built-in search. */
  get ripgrep(): string | null {
    if (this.ripgrepPath === undefined)
      this.ripgrepPath =
        this.options.ripgrep === null
          ? null
          : locateRipgrep(this.options.workspace.root, this.options.ripgrep ?? Bun.which('rg'));
    return this.ripgrepPath;
  }
  private ripgrepPath: string | null | undefined;

  private async grepWithRipgrep(
    rg: string,
    base: ResolvedPath,
    input: z.infer<typeof grepInput>,
    deadline: number,
    signal?: AbortSignal,
    qaReadPaths?: true,
  ): Promise<ToolOutput> {
    const outcome = await ripgrepSearch({
      rg,
      workspace: this.options.workspace,
      base,
      query: grepQuery(input),
      stateDirectory: this.options.stateDirectory,
      readPolicy: this.options.readPolicy,
      deadline,
      signal,
    });
    if ('error' in outcome)
      return {
        status: 'error',
        code: 'INVALID_PATTERN',
        target: base.relative,
        content: `ripgrep rejected the search:\n${outcome.error}`,
      };
    return formatGrep(
      outcome.files,
      input,
      base.relative,
      [
        ...(outcome.cut ? ['search output was cut short; narrow the pattern, path or glob'] : []),
        ...skippedNote(outcome.skippedSecret),
      ],
      qaReadPaths,
    );
  }

  private grepBuiltIn(
    base: ResolvedPath,
    input: z.infer<typeof grepInput>,
    deadline: number,
    signal?: AbortSignal,
    qaReadPaths?: true,
  ): Promise<ToolOutput> {
    const query = grepQuery(input);
    if (!compilePattern(input.pattern, input.ignoreCase))
      return Promise.resolve({
        status: 'error',
        code: 'INVALID_PATTERN',
        content: 'The pattern is not a valid regular expression.',
      });
    const {files, incomplete} = candidateFiles(this.options.workspace, base, input.glob, deadline);
    let skippedSecret = 0;
    return new Promise((resolve, reject) => {
      const worker = new Worker(new URL('../builtin/grep-worker.ts', import.meta.url).href);
      const stop = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        worker.terminate();
      };
      const onAbort = () => {
        stop();
        reject(new FutrynError('CANCELLED'));
      };
      const timer = setTimeout(
        () => {
          stop();
          reject(new FutrynError('TIMEOUT'));
        },
        Math.max(1, deadline - Date.now()),
      );
      signal?.addEventListener('abort', onAbort, {once: true});
      worker.onmessage = (event: MessageEvent<{hits: FileHits[]; skippedSecret: number}>) => {
        stop();
        resolve(
          formatGrep(
            visibleHits(
              this.options.workspace,
              event.data.hits,
              this.options.stateDirectory,
              undefined,
              this.options.readPolicy,
              base.root === this.options.workspace.root ? [] : [base.root],
            ).files,
            input,
            base.relative,
            [
              ...(incomplete ? ['file list was cut short'] : []),
              ...(input.type ? ['type filter needs ripgrep and was ignored; use glob'] : []),
              ...(query.before || query.after ? ['context lines need ripgrep and were not included'] : []),
              ...skippedNote(event.data.skippedSecret + skippedSecret),
            ],
            qaReadPaths,
          ),
        );
      };
      worker.onerror = () => {
        stop();
        reject(new FutrynError('PROTOCOL'));
      };
      if (signal?.aborted) {
        onAbort();
        return;
      }
      try {
        const request: GrepWorkerRequest = {
          root: this.options.workspace.root,
          roots: base.root === this.options.workspace.root ? [] : [base.root],
          files: files.filter(path => {
            try {
              const file = this.options.workspace.resolve(
                path,
                base.root === this.options.workspace.root ? [] : [base.root],
              );
              const decision = readDecision(this.options, file.relative, file.absolute);
              if (decision.effect === 'ask' && decision.reason === 'secret-file') skippedSecret++;
              return decision.effect === 'allow';
            } catch {
              return false;
            }
          }),
          pattern: input.pattern,
          ignoreCase: input.ignoreCase,
          multiline: input.multiline,
          mode: query.mode,
          stateDirectory: this.options.stateDirectory,
          maxLines: (input.offset ?? 0) + (input.head_limit ?? LIMITS.results) + 1,
        };
        worker.postMessage(request);
      } catch (error) {
        stop();
        reject(error);
      }
    });
  }
}

function skippedNote(count: number): string[] {
  return count ? [`${count} secret-looking file(s) skipped; use read to open one with permission`] : [];
}
