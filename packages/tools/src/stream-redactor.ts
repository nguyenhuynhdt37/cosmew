import {createHash} from 'node:crypto';
import {
  toolResultSchema,
  verificationProbeSchema,
  type CommandOutputChunk,
  type OutputArchiveScope,
  type OutputArchiveSource,
  type ToolCall,
  type ToolResult,
} from '@cosmew/contracts';
import type {Audit, ToolDispatcherOptions, ToolOutput} from './context';
import {plainTerminalText} from './exec/output';
import {lessonPaths} from './lesson-evidence';
import {clipBytes} from './limits';

const ARCHIVE_TAIL_LIMIT = 8192;
const ARCHIVE_SESSION_LIMIT = 128;

type ArchiveTail = {text: string; skipLine: boolean};
type ArchiveTails = Record<'stdout' | 'stderr', ArchiveTail>;

/** Hold back incomplete ANSI escapes and URL credentials across live stream chunk boundaries. */
export function streamSafePrefix(text: string): string {
  let end = text.length;
  // Hold back incomplete trailing ANSI CSI/OSC escapes so chunk boundaries never shrink sanitized text.
  const ansi = /\x1b(?:\[[0-9;?:<=>!#$%&'()*+,\-./]*|\][^\x07\x1b]*(?:\x1b)?)?$/.exec(text);
  if (ansi) end = Math.min(end, ansi.index);
  // Hold back incomplete URL userinfo (`https://user:pass` before `@`) up to 256 chars.
  const tail = text.slice(Math.max(0, end - 256), end);
  const urlCred = /https?:\/\/[^\s"'<>/@]*:[^\s"'<>/@]*$/i.exec(tail);
  if (urlCred) end = Math.min(end, end - (tail.length - urlCred.index));
  return text.slice(0, end);
}

/**
 * Redact the cumulative stream prefix before emitting each delta so registered secrets split
 * across chunk boundaries cannot leak to live observers.
 */
export function createOutputStreamForwarder(
  redact: ToolDispatcherOptions['redact'],
  onOutput: (chunk: CommandOutputChunk) => void,
): (chunk: CommandOutputChunk) => void {
  const raw = {stdout: '', stderr: ''};
  const sent = {stdout: 0, stderr: 0};
  let streamed = 0;
  return (chunk: CommandOutputChunk) => {
    if (streamed >= 56000) return;
    const text = chunk.text.slice(0, 56000 - streamed);
    streamed += text.length;
    raw[chunk.stream] += text;
    const safe = plainTerminalText(redact(streamSafePrefix(raw[chunk.stream]), true));
    const delta = safe.slice(sent[chunk.stream]);
    if (safe.length > sent[chunk.stream]) sent[chunk.stream] = safe.length;
    if (delta) onOutput({stream: chunk.stream, text: delta});
    if (raw[chunk.stream].length > 4096) {
      const cut = raw[chunk.stream].lastIndexOf('\n', raw[chunk.stream].length - 1024);
      if (cut > 0) {
        const prefix = raw[chunk.stream].slice(0, cut + 1);
        if (prefix.lastIndexOf('-----BEGIN') <= prefix.lastIndexOf('-----END')) {
          const prefixSafe = plainTerminalText(redact(prefix, false));
          if (sent[chunk.stream] >= prefixSafe.length && safe.startsWith(prefixSafe)) {
            raw[chunk.stream] = raw[chunk.stream].slice(cut + 1);
            sent[chunk.stream] -= prefixSafe.length;
          }
        }
      }
    }
  };
}

/** Stateful capture sanitizer preserving line boundaries and secret masking across `write_stdin` polls. */
export class CommandCaptureSanitizer {
  private readonly archiveTails = new Map<string, ArchiveTails>();

  constructor(private readonly redact: ToolDispatcherOptions['redact']) {}

  sanitize(output: ToolOutput, polledSession?: string): {content: string; truncated: boolean} | undefined {
    const id = polledSession ?? output.sessionId;
    const previous = id ? this.archiveTails.get(id) : undefined;
    if (id) this.archiveTails.delete(id);
    const capture = output.commandCapture;
    if (!capture) return undefined;

    const gap = capture.omittedBytes > 0;
    const open = !!output.sessionId;
    const incomplete = open || capture.incomplete || gap;
    let truncated = gap || (capture.incomplete && !open);
    const clean = (stream: keyof ArchiveTails) => {
      const tail = previous?.[stream];
      let chunk = capture[stream];
      // A lost tail or capture gap is a discontinuity. Discard an orphaned line fragment.
      let skipLine = tail?.skipLine === true || (polledSession !== undefined && (!tail || (gap && !!tail.text)));
      if (skipLine) {
        const newline = chunk.indexOf('\n');
        truncated ||= chunk.length > 0;
        chunk = newline < 0 ? '' : chunk.slice(newline + 1);
        skipLine = newline < 0;
      }
      const plain = plainTerminalText((gap ? '' : (tail?.text ?? '')) + chunk).replaceAll('://***@', '://[REDACTED]@');
      let end = plain.length;
      if (incomplete) {
        end = plain.lastIndexOf('\n') + 1;
        // The redactor recognizes Bearer followed by whitespace, which can span lines.
        const bearer = /Bearer(?:\s+[^\s"']*)?$/i.exec(plain);
        if (bearer) end = Math.min(end, bearer.index);
      }
      const suffix = plain.slice(end);
      const overflow = suffix.length > ARCHIVE_TAIL_LIMIT;
      truncated ||= overflow;
      return {
        content: this.redact(plain.slice(0, end), incomplete),
        tail: {
          // Copy the suffix so keeping a short tail cannot pin a whole capture window.
          text: open && !gap && !overflow ? Buffer.from(suffix, 'utf16le').toString('utf16le') : '',
          skipLine: skipLine || gap || overflow,
        },
      };
    };
    const stdout = clean('stdout');
    const stderr = clean('stderr');
    if (output.sessionId) {
      this.archiveTails.set(output.sessionId, {stdout: stdout.tail, stderr: stderr.tail});
      while (this.archiveTails.size > ARCHIVE_SESSION_LIMIT) {
        const oldest = this.archiveTails.keys().next().value;
        if (oldest !== undefined) this.archiveTails.delete(oldest);
      }
    }
    return {content: stdout.content + (stderr.content ? '\n[stderr]\n' + stderr.content : ''), truncated};
  }
}

export interface FinalizeToolResultParams {
  options: ToolDispatcherOptions;
  outputFolding: boolean;
  call: ToolCall;
  rawOutput: ToolOutput;
  hookContext?: string;
  signal?: AbortSignal;
  audit: Audit;
  hasProbe: boolean;
  observation?: ToolResult['verification'];
  capturedEvidence?: {content: string; truncated: boolean};
  archive?: {source: OutputArchiveSource; context: string; scope: OutputArchiveScope};
  learn: boolean;
  learnedTarget?: ToolResult['lessonEvidence'];
  changedPaths?: string[];
  unscopedChange?: true;
  authorizationScopeHash?: string;
}

/** Redact, digest, optionally archive, clip to byte budget, validate schema, and emit completed audit. */
export function finalizeToolResult(params: FinalizeToolResultParams): ToolResult {
  const {
    options,
    outputFolding,
    call,
    rawOutput,
    hookContext,
    signal,
    audit,
    hasProbe,
    observation,
    capturedEvidence,
    archive,
    learn,
    learnedTarget,
    changedPaths,
    unscopedChange,
    authorizationScopeHash,
  } = params;
  const {
    archiveReadProjection,
    commandCapture,
    commandObservation: _commandObservation,
    mcpReport: _mcpReport,
    verificationProbe,
    readPaths: _readPaths,
    readCursor,
    lessonPaths: earlyPaths,
    lessonEvidence: _producerEvidence,
    verification: _producerVerification,
    ...result
  } = rawOutput;

  if (observation && verificationProbe && hasProbe) {
    observation.probe = verificationProbeSchema.parse(verificationProbe);
  }
  // Native Read is the only producer of this private receipt. Its page was redacted
  // before slicing, including matches that cross this page's boundaries.
  const cursorPage = call.name === 'read' ? readCursor : undefined;
  if (cursorPage) signal?.throwIfAborted();
  if (cursorPage && !cursorPage.publish()) {
    return finalizeToolResult({
      ...params,
      rawOutput: {
        status: 'error',
        code: 'READ_CURSOR_UNAVAILABLE',
        target: result.target,
        content: 'Read cursor unavailable. Start a fresh read at the desired line or column.',
      },
      hookContext: undefined,
    });
  }

  let content = cursorPage ? result.content : options.redact(result.content);
  const cursorFooter = cursorPage?.next
    ? '\n\n[continue line ' + cursorPage.line + ' with read cursor ' + cursorPage.next + ']'
    : '';
  if (hookContext) content += options.redact('\n\n[Hook context]\n' + hookContext);
  let pointer = '';
  let evidenceOutputId: string | undefined;
  const attachments = result.attachments?.map(a => ({
    ...a,
    ...(a.name ? {name: options.redact(a.name)} : {}),
  }));
  const archived = capturedEvidence?.content ?? content;
  const sourceTruncated = capturedEvidence?.truncated ?? !!result.truncated;
  // Hash the actual evidence so two shell previews with different middle output
  // do not share a digest. Producer-supplied handles are never authoritative.
  const evidenceDigest = createHash('sha256')
    .update(
      JSON.stringify([
        content,
        attachments ?? null,
        !!result.truncated,
        ...(commandCapture ? [archived, sourceTruncated] : []),
      ]),
    )
    .digest('hex');
  // Best-effort evidence persistence must never turn a completed side effect into a retryable failure.
  const budget = call.name === 'skill' ? 65536 : 60000;
  const contentBytes = Buffer.byteLength(content);
  const skipCompleteReadArchive = outputFolding && archive?.source.tool === 'read';
  const publishArchivePointer =
    commandCapture || result.truncated || contentBytes > budget || (!skipCompleteReadArchive && contentBytes > 24000);
  const archiveProjection = archiveReadProjection && result.status === 'ok';
  const checkResult = (call.name === 'exec_command' || call.name === 'write_stdin') && result.exitCode !== undefined;
  if (
    archive &&
    !cursorPage &&
    archive.scope?.session &&
    archive.context &&
    result.status !== 'denied' &&
    (publishArchivePointer || archiveProjection || checkResult)
  ) {
    try {
      const outputId = options.outputArchive!.store.put(archive.scope, {
        content: archived,
        source: {...archive.source, truncated: sourceTruncated},
        permissionContext: archive.context,
        sourceTruncated,
      });
      evidenceOutputId = outputId;
      if (publishArchivePointer || archiveProjection)
        pointer = `\n\n[tool_output output_id=${outputId}; use tool_output to retrieve archived evidence]`;
    } catch {
      if (publishArchivePointer)
        pointer = '\n\n[tool_output unavailable: archive storage failed; captured evidence cannot be retrieved.]';
    }
  }
  const clipped = clipBytes(content, budget - Buffer.byteLength(pointer + cursorFooter));
  content = clipped.text + pointer + cursorFooter;
  const final = toolResultSchema.parse({
    ...result,
    ...(learn && (learnedTarget || earlyPaths || changedPaths)
      ? {
          lessonEvidence: {
            ...learnedTarget,
            ...(earlyPaths ? {paths: lessonPaths(earlyPaths, options.redact)} : {}),
            ...(changedPaths ? {changedPaths} : {}),
            ...(unscopedChange ? {unscopedChange} : {}),
          },
        }
      : {}),
    ...(observation && Object.keys(observation).length ? {verification: observation} : {}),
    evidenceDigest,
    evidenceOutputId,
    ...(result.skillDirectory ? {skillDirectory: options.redact(result.skillDirectory)} : {}),
    ...(result.target ? {target: options.redact(result.target)} : {}),
    ...(result.attachments ? {attachments} : {}),
    content,
    truncated: result.truncated || clipped.clipped || undefined,
    callId: call.id,
    name: call.name,
    ...(authorizationScopeHash ? {authorizationScopeHash} : {}),
  });
  audit({target: final.target ?? null, phase: 'completed', outcome: final.status, code: final.code});
  return final;
}
