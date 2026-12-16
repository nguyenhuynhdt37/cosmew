import {plainTerminalText} from './output';

const JS_EXCEPTION =
  /^(?:(?:Uncaught(?: exception)?|Uncaught \(in promise\))\s*:?\s*)?(?:TypeError|ReferenceError|SyntaxError|RangeError|UnhandledPromiseRejection(?:Warning|Error)?|\[?ERR_UNHANDLED_REJECTION\]?)(?:\b|:)/i;
const JS_ERROR = /^(?:(?:Uncaught(?: exception)?|Uncaught \(in promise\))\s*:?\s*)?Error:/i;
const JS_FRAME = /^\s*at\s+\S/;
const PY_TRACE = /^(?:Traceback \(most recent call last\):|During handling of the above exception)/;
const PY_ERROR = /^(?:(?:[\w.]+\.)?[A-Za-z_]\w*:|(?:[\w.]+\.)?\w*(?:Error|Exception|Interrupt|Exit|Warning)$)/;
const CRASH =
  /^(?:panic:|fatal error:|thread ['"].+['"] panicked at(?:\b|:)|(?:.*?:\s*)?(?:\d+\s+)?(?:Segmentation fault|SIGSEGV|SIGABRT|Out of memory)\b)/i;

/** Nhận các stream có giới hạn. Bên gọi cung cấp bộ redact bí mật của host cho các dòng được báo cáo. */
export function detectRuntimeErrors(
  stderr: string,
  stdout = '',
  redact: (text: string) => string = text => text,
): string[] {
  const errors = new Set<string>();
  for (const stream of [stderr, stdout]) {
    const lines = plainTerminalText(stream).split('\n');
    let traceback = false;
    for (const [index, line] of lines.entries()) {
      if (errors.size === 5) return [...errors];
      const text = line.trim();
      if (PY_TRACE.test(text)) traceback = true;
      const python = traceback && PY_ERROR.test(text);
      if (python) traceback = false;
      if (
        python ||
        JS_EXCEPTION.test(text) ||
        (JS_ERROR.test(text) && JS_FRAME.test(lines[index + 1] ?? '')) ||
        CRASH.test(text)
      )
        errors.add(redact(text).slice(0, 240));
    }
  }
  return [...errors];
}
