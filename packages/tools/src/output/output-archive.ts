import {createHash} from 'node:crypto';
import {AsyncLocalStorage} from 'node:async_hooks';
import type {ArchivedToolOutput, ToolCall, ToolOutputArchive, ToolResult} from '@cosmew/contracts';
import {sandboxConfig, type ToolDispatcherOptions, type ToolOutput} from '../context/main';
import {EXEC_LIMITS, execInput} from '../exec/command';
import {plainTerminalText} from '../exec/output';
import type {ToolHandler} from '../handlers/types';
import {boundFoldedOutput, foldCommandOutput} from './output-folding';

const ARCHIVE_ITEM_BYTES = 1024 * 1024;
/** Cả việc thu hồi quyền lẫn thay đổi policy hiệu lực đều vô hiệu hoá vĩnh viễn bằng chứng trước đó. */
export function outputPermissionContext(options: ToolDispatcherOptions): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        options.outputArchive?.permissionContext(),
        options.outputArchive?.policy?.(),
        options.grants.scopeId,
        options.grants.generation,
        sandboxConfig(options),
        options.analysisOnly?.() ?? false,
      ]),
    )
    .digest('hex');
}

const ARCHIVE_POINTER = '; use tool_output to retrieve archived evidence]';
const TAIL_LIMIT = 8192;
const SESSION_LIMIT = 128;
type StreamTail = {text: string; skipLine: boolean};
type Tails = Record<'stdout' | 'stderr', StreamTail>;

interface Presentation {
  name: string;
  command?: string;
  polledSession?: string;
  previewBudget: number;
  output?: ToolOutput;
  artifact?: ArchivedToolOutput;
}

/**
 * Dispatcher bọc bước ghi archive đã cấp quyền của orchestrator và thay thế bản xem trước
 * sau khi thực thi. Hook, audit và digest bằng chứng đều nhìn thấy kết quả từ producer.
 */
export class OutputPresentation {
  private readonly invocation = new AsyncLocalStorage<Presentation>();
  private readonly tails = new Map<string, {streams: Tails; previewBudget: number; command?: string}>();

  constructor(private readonly redact: ToolDispatcherOptions['redact']) {}

  wrapStore(store: ToolOutputArchive): ToolOutputArchive {
    return {
      get: (scope, id) => store.get(scope, id),
      put: (scope, output) => {
        const current = this.invocation.getStore();
        const evidence = current && current.name === output.source.tool && this.commandEvidence(current);
        const artifact = evidence
          ? {...output, ...evidence, source: {...output.source, truncated: evidence.sourceTruncated}}
          : output;
        const outputId = store.put(scope, artifact);
        if (current && evidence) current.artifact = {...artifact, outputId};
        return outputId;
      },
    };
  }

  wrapHandler(handler: ToolHandler): ToolHandler {
    if (handler.descriptor.name !== 'exec_command' && handler.descriptor.name !== 'write_stdin') return handler;
    return {
      ...handler,
      prepare: (input, userSkill) => {
        const prepared = handler.prepare(input, userSkill);
        if (!('kind' in prepared) || prepared.kind !== 'command') return prepared;
        const execute = prepared.execute;
        prepared.execute = async (...args) => {
          const current = this.invocation.getStore();
          const output = await execute(...args);
          if (current?.name === handler.descriptor.name) {
            current.command = prepared.observedCommand ?? prepared.command;
            current.polledSession = prepared.sessionId;
            current.output = output;
          }
          return output;
        };
        return prepared;
      },
    };
  }

  async invoke(call: ToolCall, invoke: () => Promise<ToolResult>): Promise<ToolResult> {
    const parsed = call.name === 'exec_command' ? execInput.safeParse(call.input) : undefined;
    const current: Presentation = {
      name: call.name,
      previewBudget: (parsed?.data?.max_output_tokens ?? EXEC_LIMITS.defaultOutputTokens) * EXEC_LIMITS.bytesPerToken,
    };
    try {
      const result = await this.invocation.run(current, invoke);
      if (!current.artifact || !current.output || result.evidenceOutputId !== current.artifact.outputId) return result;
      return this.preview(result, current, current.output, current.artifact);
    } finally {
      // Tác vụ nền sinh ra trong lần gọi này vẫn có thể giữ nguyên async context của nó.
      current.command = undefined;
      current.output = undefined;
      current.artifact = undefined;
    }
  }

  private commandEvidence(current: Presentation) {
    const {output, polledSession} = current;
    if (!output?.commandObservation) return;
    const capture = output.commandCapture;
    if (!capture) {
      if (polledSession) this.tails.delete(polledSession);
      if (polledSession || output.sessionId || output.commandObservation.truncated) return;
      const content = this.clean(output.commandObservation.output);
      return this.limitCapture(content, false);
    }

    const id = polledSession ?? output.sessionId;
    const previous = id ? this.tails.get(id) : undefined;
    if (id) this.tails.delete(id);
    if (previous) {
      current.previewBudget = previous.previewBudget;
      // Giữ lại tên lệnh gốc khi `write_stdin` poll tiếp phiên `exec_command` để bộ gấp routine nhận diện đúng.
      if (polledSession && previous.command) current.command = previous.command;
    }
    const gap = capture.omittedBytes > 0;
    const open = !!output.sessionId;
    const incomplete = open || capture.incomplete || gap;
    let sourceTruncated = gap || (capture.incomplete && !open);
    const sanitize = (stream: keyof Tails) => {
      const tail = previous?.streams[stream];
      let chunk = capture[stream];
      // Khởi động lại tại ranh giới xác định sau khoảng trống hoặc mất đuôi. Mảnh sót có thể ghép thành bí mật.
      let skipLine = tail?.skipLine === true || (polledSession !== undefined && (!tail || (gap && !!tail.text)));
      if (skipLine) {
        const newline = chunk.indexOf('\n');
        sourceTruncated ||= chunk.length > 0;
        chunk = newline < 0 ? '' : chunk.slice(newline + 1);
        skipLine = newline < 0;
      }
      // Giữ nguyên ký tự CR trần qua bước redact; lớp chiếu sẽ quyết định lần vẽ lại nào được hiển thị.
      const plain = plainTerminalText((gap ? '' : (tail?.text ?? '')) + chunk, true).replaceAll(
        '://***@',
        '://[REDACTED]@',
      );
      let end = plain.length;
      if (incomplete) {
        end = plain.lastIndexOf('\n') + 1;
        const bearer = /Bearer(?:\s+[^\s"']*)?$/i.exec(plain);
        if (bearer) end = Math.min(end, bearer.index);
      }
      const suffix = plain.slice(end);
      const overflow = suffix.length > TAIL_LIMIT;
      sourceTruncated ||= overflow;
      // Prompt tương tác thường không có ký tự xuống dòng. Hiện tiền tố an toàn trong khi vẫn giữ
      // dòng đó để redact xuyên cửa sổ. Một URL dở dang có thể lộ userinfo ở cửa sổ tiếp theo.
      const pending =
        open && !gap && !overflow && !suffix.includes('\n') && !/\b[a-z][a-z0-9+.-]*:\/\/[^\s/@'"<>]*$/i.test(suffix)
          ? this.redact(suffix, true)
          : '';
      return {
        content: this.redact(plain.slice(0, end), incomplete) + pending,
        tail: {
          text: open && !gap && !overflow ? Buffer.from(suffix, 'utf16le').toString('utf16le') : '',
          skipLine: skipLine || gap || overflow,
        },
      };
    };
    const stdout = sanitize('stdout');
    const stderr = sanitize('stderr');
    if (output.sessionId) {
      this.tails.set(output.sessionId, {
        streams: {stdout: stdout.tail, stderr: stderr.tail},
        previewBudget: current.previewBudget,
        command: current.command,
      });
      while (this.tails.size > SESSION_LIMIT) {
        const oldest = this.tails.keys().next().value;
        if (oldest !== undefined) this.tails.delete(oldest);
      }
    }
    const content = stdout.content + (stderr.content ? '\n[stderr]\n' + stderr.content : '');
    return this.limitCapture(this.redact(content, incomplete), sourceTruncated);
  }

  private limitCapture(content: string, sourceTruncated: boolean) {
    if (Buffer.byteLength(content) <= ARCHIVE_ITEM_BYTES) return {content, sourceTruncated};
    const bytes = Buffer.from(content).subarray(0, ARCHIVE_ITEM_BYTES);
    return {content: new TextDecoder().decode(bytes, {stream: true}), sourceTruncated: true};
  }

  private clean(content: string): string {
    return this.redact(plainTerminalText(content, true).replaceAll('://***@', '://[REDACTED]@'));
  }

  private preview(result: ToolResult, current: Presentation, output: ToolOutput, artifact: ArchivedToolOutput) {
    // Giữ nguyên hook, chi tiết huỷ/trạng thái và phần đầu lệnh đúng như dispatcher đã tạo ra.
    const original = this.redact(output.content);
    const pointer = `\n\n[tool_output output_id=${artifact.outputId}${ARCHIVE_POINTER}`;
    const displayed = result.content.endsWith(pointer) ? result.content.slice(0, -pointer.length) : result.content;
    const hooks = displayed.startsWith(original) ? displayed.slice(original.length) : '';
    if (hooks && !hooks.startsWith('\n\n[Hook context]\n')) return result;
    if (!displayed.startsWith(original) && !(result.truncated && original.startsWith(displayed))) return result;
    const header = /^.*\n(?:[^\n]*\n)*?Output(?: \([^\n]*\))?:\n/.exec(original)?.[0];
    if (!header) return result;
    const omission = output.commandCapture?.omittedBytes;
    const runtimeOmitted = /Output \(\d+ bytes omitted from the middle\):\n$/.test(header);
    const defaultPreviewBytes = EXEC_LIMITS.defaultOutputTokens * EXEC_LIMITS.bytesPerToken;
    const foldBudget =
      runtimeOmitted && current.previewBudget <= defaultPreviewBytes
        ? Math.min(current.previewBudget, 1800)
        : current.previewBudget;
    // Trần giới hạn của producer có thể khiến archive chỉ giữ phần tiền tố. Gấp trực tiếp phần
    // đầu/đuôi mà producer giữ lại để gọn nhiễu lặp/thường nhật mà vẫn bảo toàn bằng chứng cuối.
    const failed = result.status !== 'ok' || (result.exitCode !== undefined && result.exitCode !== 0);
    const {body, summary} = omission
      ? foldCommandOutput(original.slice(header.length), current.command ?? '', foldBudget, failed)
      : foldCommandOutput(artifact.content, current.command ?? '', foldBudget, failed);
    const folded = summary.length > 0;
    const pending = !!output.sessionId;
    if (!folded && !pending && !artifact.sourceTruncated && !result.truncated && !result.content.endsWith(pointer))
      return result;
    const note = folded ? `\n[Folding: ${summary.join(', ')}.]` : '';
    const coverage = artifact.sourceTruncated
      ? '\n[Capture incomplete: some producer output is unavailable; tool_output covers the retained capture.]'
      : pending
        ? '\n[Open session: a trailing partial line may continue in the next write_stdin capture.]'
        : '';
    const gap = omission ? `\n[Capture limit: ${omission} producer bytes exceeded the capture budget.]` : '';
    const paging =
      '\n[Use tool_output with output_id and an archive line or offset, then next_offset; query searches the capture.]';
    const prefix = omission ? header : header.replace(/Output \(\d+ bytes omitted from the middle\):\n$/, 'Output:\n');
    const budget = 60000 - Buffer.byteLength(prefix + note + coverage + gap + hooks + pointer + paging);
    if (budget < 200) return result;
    const rendered = boundFoldedOutput(body || '(no output)', budget);
    return {
      ...result,
      content: this.redact(prefix + rendered + note + coverage + gap + hooks + paging + pointer),
      truncated: folded || (body !== '' && rendered !== body) || artifact.sourceTruncated || undefined,
    };
  }
}
