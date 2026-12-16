import {closeSync, constants, openSync, writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {StringDecoder} from 'node:string_decoder';
import {FutrynError, type PermissionPromptRequest} from '@cosmew/contracts';
import {terminalText} from '@cosmew/security';

const MAX_STDIN_PROMPT_BYTES = 1_048_576;
const MAX_EXEC_DETAIL_CHARS = 512;
const MAX_EXEC_DIFF_PREVIEW_LINES = 12;
const MAX_EXEC_DIFF_PREVIEW_CHARS = 1200;

function formatDiffPreviewDetails(diffPreview: string, redact: (text: string) => string): string[] {
  const rawLines = diffPreview.replace(/\r\n?/g, '\n').split('\n');
  const keptLines: string[] = [];
  let usedChars = 0;
  let truncated = false;
  for (const rawLine of rawLines) {
    if (keptLines.length >= MAX_EXEC_DIFF_PREVIEW_LINES) {
      truncated = true;
      break;
    }
    const safeLine = terminalText(redact(rawLine));
    if (usedChars + safeLine.length > MAX_EXEC_DIFF_PREVIEW_CHARS) {
      const remaining = Math.max(0, MAX_EXEC_DIFF_PREVIEW_CHARS - usedChars);
      if (remaining > 0) keptLines.push(`${safeLine.slice(0, remaining)}…`);
      truncated = true;
      break;
    }
    keptLines.push(safeLine);
    usedChars += safeLine.length + 1;
  }
  if (keptLines.length === 0) return [];
  const details = ['  diff preview:', ...keptLines.map(line => `    ${line}`)];
  if (truncated) details.push('    … (truncated)');
  return details;
}

/** Định dạng prompt xin quyền TTY tương tác cho `cosmew exec` với ngữ cảnh an toàn có giới hạn và đã redact. */
export function formatExecPermissionPrompt(
  request: PermissionPromptRequest,
  redact: (text: string) => string = text => text,
): string {
  const clean = (value: string, maxChars = MAX_EXEC_DETAIL_CHARS): string => {
    const sanitized = terminalText(redact(value)).trim();
    return sanitized.length > maxChars ? `${sanitized.slice(0, maxChars - 1)}…` : sanitized;
  };
  const badges: string[] = [];
  if (request.commandSandbox === 'escape') badges.push('[NO SANDBOX]');
  if (request.review?.outsideWorkspace) badges.push('[OUTSIDE WORKSPACE]');
  if (request.subagent) {
    badges.push(`[Subagent ${clean(request.subagent.agentType, 64)} (${clean(request.subagent.description, 200)})]`);
  }
  const prefix = badges.length > 0 ? `${badges.join(' ')} ` : '';
  const header = `${prefix}${clean(request.action, 200)} → ${clean(request.target, 1024)}`;

  const details: string[] = [];
  if (request.commandSandbox === 'escape') {
    details.push('  WARNING: Runs WITHOUT the OS sandbox (full user permissions).');
  } else if (request.commandSandbox === 'excluded') {
    details.push('  WARNING: Matches excludedCommands and runs WITHOUT the OS sandbox.');
  }
  if (request.review?.outsideWorkspace) {
    details.push('  WARNING: Target is outside the working directories.');
  }
  if (request.review?.cwd) details.push(`  cwd: ${clean(request.review.cwd)}`);
  if (request.review?.justification) details.push(`  justification: ${clean(request.review.justification)}`);
  if (request.diffPreview) details.push(...formatDiffPreviewDetails(request.diffPreview, redact));

  if (details.length === 0) return `${header}. Allow once? [y/N]`;
  return `${header}\n${details.join('\n')}\nAllow once? [y/N]`;
}

/** Đọc đầu vào prompt UTF-8 từ readable stream mà không cắt đứt ký tự nhiều byte giữa các chunk. */
export async function readBoundedStdin(
  stream: AsyncIterable<Buffer | Uint8Array | string> = process.stdin,
  signal?: AbortSignal,
  maxBytes = MAX_STDIN_PROMPT_BYTES,
): Promise<string> {
  const decoder = new StringDecoder('utf8');
  let bytes = 0;
  let text = '';
  for await (const chunk of stream) {
    if (signal?.aborted) throw new FutrynError('CANCELLED');
    const buf = Buffer.isBuffer(chunk)
      ? chunk
      : typeof chunk === 'string'
        ? Buffer.from(chunk, 'utf8')
        : Buffer.from(chunk);
    bytes += buf.byteLength;
    if (bytes > maxBytes) {
      const limitError = new FutrynError('INVALID_INPUT');
      limitError.message = 'Standard input exceeds the 1 MiB prompt limit.';
      throw limitError;
    }
    text += decoder.write(buf);
  }
  text += decoder.end();
  if (signal?.aborted) throw new FutrynError('CANCELLED');
  return text;
}

export function writeLastMessage(path: string, text: string): void {
  // Đường dẫn người dùng chọn tương đối với cwd của bên gọi (như `codex exec -o`). Symlink cài trong
  // repository không được phép chuyển hướng thao tác ghi phía host này, nên không lần theo thành phần cuối.
  const fd = openSync(
    resolve(path),
    constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    writeFileSync(fd, text + '\n');
  } finally {
    closeSync(fd);
  }
}
