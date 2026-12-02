import {createHash} from 'node:crypto';
import {homedir} from 'node:os';
import {join, posix, win32} from 'node:path';
import {
  FutrynError,
  verificationOraclePathSchema,
  type VerificationOracle,
  type ProjectInstructionKind,
  type ProjectInstructionReadResult,
} from '@cosmew/contracts';
import {SENSITIVE_HOME_PATHS} from '@cosmew/security';
import {MAX_PATCH_FILE_BYTES, MAX_PROJECT_RULE_DEPTH, WorkspaceDenied} from '@cosmew/workspace';
import {readDecision, type ToolAuditRecord, type ToolDispatcherOptions} from '../context';
import {ToolOrchestrator} from '../orchestrator';
import {FileSystemRuntime} from '../runtimes/filesystem';

const INSTRUCTION_PATH = /(^|\/)(?:AGENTS(?:\.override)?|CLAUDE)\.md$/;
const RULE_PATH = new RegExp(`(^|/)\\.(?:cosmew|claude)/rules/(?:[^/]+/){0,${MAX_PROJECT_RULE_DEPTH}}[^/]+\\.md$`, 'i');
const SENSITIVE_PROJECT_PATHS = SENSITIVE_HOME_PATHS.filter(path => path !== '.cosmew' && path !== '.claude').map(
  path => `/${path.toLowerCase()}/`,
);
const AGENT_STATE_ENTRY =
  /^(?:settings.*\.json|(?:accounts|auth|config|history|mcp|sessions?|state|trust)(?:[._-].*)?|.+\.sqlite(?:-(?:shm|wal))?)$/;
const AGENT_STATE_DIRECTORIES = new Set([
  'browser-profiles',
  'debug',
  'file-history',
  'mcp-packages',
  'projects',
  'runtime-tmp',
  'session-env',
  'todos',
]);

function protectedInstructionPath(path: string): boolean {
  const lower = path.toLowerCase();
  const wrapped = `/${lower}/`;
  const segments = lower.split('/');
  const agentState = segments.some((segment, index) => {
    if (segment !== '.cosmew' && segment !== '.claude') return false;
    const entry = segments[index + 1] ?? '';
    return AGENT_STATE_ENTRY.test(entry) || AGENT_STATE_DIRECTORIES.has(entry);
  });
  return (
    SENSITIVE_PROJECT_PATHS.some(sensitive => wrapped.includes(sensitive)) ||
    agentState ||
    /(^|\/)\.?(?:credentials?|service[-_]account)(?:[./_-]|$)/.test(lower)
  );
}

function insideSensitiveHome(absolute: string): boolean {
  const home = homedir().replaceAll('\\', '/').toLowerCase().replace(/\/$/, '');
  const path = absolute.replaceAll('\\', '/').toLowerCase();
  return SENSITIVE_HOME_PATHS.some(entry => {
    const sensitive = home + '/' + entry.toLowerCase();
    return path === sensitive || path.startsWith(sensitive + '/');
  });
}

/** Automatic project context is not a model-exposed tool. It shares read authorization. */
export class InstructionReader {
  constructor(
    private readonly options: ToolDispatcherOptions,
    private readonly orchestrator: ToolOrchestrator,
    private readonly filesystem: FileSystemRuntime,
  ) {}
  async verificationOracle(path: string, signal?: AbortSignal): Promise<VerificationOracle | undefined> {
    if (!verificationOraclePathSchema.safeParse(path).success || this.options.redact(path) !== path) return;
    path = path.replaceAll('\\', '/').replace(/^(?:\.\/)+/, '');
    if (this.options.redact(path) !== path) return;
    const result = await this.read(path, MAX_PATCH_FILE_BYTES, signal, 'fingerprint');
    if (
      result.status === 'ok' &&
      !result.truncated &&
      this.options.redact(result.canonicalPath) === result.canonicalPath
    )
      return {path, canonicalPath: result.canonicalPath, digest: result.content, status: 'pinned'};
  }

  /** Automatic instruction reads share policy/audit but never prompt for newly required access. */
  async readInstruction(
    path: string,
    maxBytes: number,
    signal?: AbortSignal,
    kind: ProjectInstructionKind = 'instruction',
  ): Promise<ProjectInstructionReadResult> {
    if (kind !== 'instruction' && kind !== 'rule' && kind !== 'import') return {status: 'error', code: 'INVALID_INPUT'};
    return this.read(path, maxBytes, signal, kind);
  }

  private async read(
    path: string,
    maxBytes: number,
    signal: AbortSignal | undefined,
    kind: ProjectInstructionKind | 'fingerprint',
  ): Promise<ProjectInstructionReadResult> {
    signal?.throwIfAborted();
    const fingerprint = kind === 'fingerprint';
    if (
      typeof path !== 'string' ||
      !path ||
      path.length > 1024 ||
      /[\x00-\x1f\x7f:]/.test(path) ||
      path.includes('\\') ||
      path.startsWith('~') ||
      win32.isAbsolute(path) ||
      path.split('/').includes('..') ||
      !Number.isSafeInteger(maxBytes) ||
      maxBytes < 1 ||
      maxBytes > (fingerprint ? MAX_PATCH_FILE_BYTES : 65536)
    )
      return {status: 'error', code: 'INVALID_INPUT'};
    path = posix.normalize(path);
    if ((kind === 'instruction' && !INSTRUCTION_PATH.test(path)) || (kind === 'rule' && !RULE_PATH.test(path)))
      return {status: 'error', code: 'INVALID_INPUT'};
    const callId = crypto.randomUUID();
    const audit = (record: Omit<ToolAuditRecord, 'at' | 'callId' | 'tool'>) =>
      this.options.audit?.({
        ...record,
        target: record.target === null ? null : this.options.redact(record.target).slice(0, 1024),
        at: new Date().toISOString(),
        callId,
        tool: 'read',
      });
    let requested = false;
    const start = () => {
      if (!requested) {
        requested = true;
        audit({target: null, phase: 'requested'});
      }
    };
    const finish = (result: ProjectInstructionReadResult): ProjectInstructionReadResult => {
      audit({
        target: result.status === 'ok' ? result.canonicalPath : null,
        phase: 'completed',
        outcome: result.status === 'ok' ? 'ok' : result.status === 'denied' ? 'denied' : 'error',
        code: result.status === 'ok' ? undefined : result.code,
      });
      return result;
    };
    try {
      const {workspace} = this.options;
      const file = workspace.resolve(path);
      start();
      const deny = (reason: string, code = 'DENIED') => {
        audit({target: file.relative, phase: 'decided', decision: 'deny', reason});
        return finish({status: 'denied', code});
      };
      if (file.root !== workspace.root) return deny('outside-workspace');
      if (file.kind !== 'file') return finish({status: 'error', code: 'NOT_A_FILE'});
      const lexicalDecision = () => readDecision(this.options, path, join(workspace.root, path));
      if (!fingerprint) {
        if (
          insideSensitiveHome(file.absolute) ||
          protectedInstructionPath(path) ||
          protectedInstructionPath(file.relative) ||
          (kind === 'rule' && !RULE_PATH.test(file.relative))
        )
          return deny('protected-instruction-path');
        if (path !== file.relative) {
          const decision = lexicalDecision();
          if (decision.effect !== 'allow')
            return deny(decision.reason, decision.effect === 'ask' ? 'APPROVAL_REQUIRED' : 'DENIED');
        }
      }
      const authorization = await this.orchestrator.authorizeRead('read', file, audit, signal, false);
      if (authorization.gate) return finish({status: 'denied', code: authorization.gate.code ?? 'DENIED'});
      const instructionGrant = kind === 'instruction' && authorization.viaSession;
      if (!fingerprint && !instructionGrant && authorization.readDecision?.effect !== 'allow')
        return deny('automatic-read-requires-allow', 'APPROVAL_REQUIRED');
      const again = workspace.resolve(path);
      if (again.absolute !== file.absolute || again.kind !== file.kind) return deny('revalidation');
      if (!fingerprint && path !== file.relative && lexicalDecision().effect !== 'allow') return deny('revalidation');
      const gate = this.orchestrator.revalidateRead(
        file,
        authorization.viaSession,
        audit,
        false,
        undefined,
        authorization.readDecision,
      );
      if (gate) return finish({status: 'denied', code: gate.code ?? 'DENIED'});
      signal?.throwIfAborted();
      const {bytes, size} = this.filesystem.instruction(file, maxBytes);
      if (fingerprint) {
        signal?.throwIfAborted();
        return finish({
          status: 'ok',
          content: createHash('sha256').update(bytes).digest('hex'),
          canonicalPath: file.relative,
          fileBytes: size,
          truncated: size > bytes.byteLength,
        });
      }
      if (bytes.includes(0)) return finish({status: 'error', code: 'BINARY_FILE'});
      const truncated = size > bytes.byteLength;
      let text: string;
      try {
        text = new TextDecoder('utf-8', {fatal: true}).decode(bytes, {stream: truncated});
      } catch {
        return finish({status: 'error', code: 'INVALID_UTF8'});
      }
      if (/^(?:-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|PuTTY-User-Key-File-)/m.test(text)) return deny('private-key');
      const safe = this.options.redact(text, truncated);
      const content = new TextDecoder().decode(Buffer.from(safe).subarray(0, maxBytes), {stream: true});
      signal?.throwIfAborted();
      return finish({
        status: 'ok',
        content,
        canonicalPath: file.relative,
        fileBytes: size,
        truncated: truncated || Buffer.byteLength(safe) > maxBytes,
      });
    } catch (error) {
      if (signal?.aborted || (error instanceof FutrynError && error.code === 'CANCELLED'))
        throw new FutrynError('CANCELLED');
      if (error instanceof WorkspaceDenied && error.reason === 'not-found' && !requested)
        return {status: 'missing', code: 'NOT_FOUND'};
      start();
      if (error instanceof WorkspaceDenied && error.reason === 'outside-workspace') {
        audit({target: null, phase: 'decided', decision: 'deny', reason: error.reason});
        return finish({status: 'denied', code: 'DENIED'});
      }
      return finish({status: 'error', code: 'UNREADABLE'});
    }
  }
}
