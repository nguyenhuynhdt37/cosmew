import {clipBytes} from '../limits';

const DIAGNOSTIC =
  /(?:^|[^a-z0-9])(?:errors?|fail(?:ed|ures?|ing)?|warn(?:ings?)?|exception|panic|fatal|deprecated|traceback|assertion|caused by|not ok|segmentation fault|undefined reference)(?![a-z0-9])|\b(?:\w{1,48}(?:Error|Exception)|EACCES|ENOENT|ERR_[A-Z_]+)\b|(?:^|[\s('"\[])[\w./\\-]+(?:\.[a-z0-9]{1,10})+:\d+(?::\d+)?\b|\(\d+,\s*\d+\)|^\s*(?:at |File .{1,500}, line \d|\^|E\s{2,}|[×✗✘])|^(?:@@ |diff --git |[+-]{3} [ab]\/)/i;
const SUMMARY =
  /^\s*(?:Test Files|Tests(?::|\s+\d)|Suites:|Snapshots:|Time:|Ran \d|test result:|ok\s+\S+\s+\d[\d.]*s|\d+\s+(?:(?:pass(?:ed)?|fail(?:ed)?|warnings?|tests?|files? changed)\b|expect\(\) calls?)|(?:added|removed|changed|audited) \d+ packages?)/i;
const PROGRESS =
  /^(?:(?:remote: )?(?:Counting|Compressing|Receiving|Resolving|Writing|Enumerating|Updating|Downloading) (?:objects|deltas|files|packages|dependencies):|(?:Progress: )?(?:resolved|downloaded|reused|added) \d+[,/]|[\s[=>#█░-]*\d{1,3}%[\s\])█░#=>/-]*$)/i;

function normalizeFoldCommand(command: string): string {
  let cmd = command.trim();
  // Bỏ qua các lệnh đổi thư mục vô hại ở đầu, phép gán biến môi trường đơn giản và chuyển hướng stderr sang stdout.
  let changed = true;
  while (changed) {
    changed = false;
    const cdTrimmed = cmd.replace(/^cd\s+[^&;|`\n$]+\s*&&\s*/, '');
    if (cdTrimmed !== cmd) {
      cmd = cdTrimmed.trimStart();
      changed = true;
    }
    const envTrimmed = cmd.replace(/^(?:[A-Za-z_]\w*=[A-Za-z0-9_./:-]*\s+)+/, '');
    if (envTrimmed !== cmd) {
      cmd = envTrimmed.trimStart();
      changed = true;
    }
  }
  return cmd.replace(/(?:\s+(?:2>&1|1>&2|>&2))+\s*$/, '').trim();
}

function singleCommandNoiseMatcher(cmd: string): ((line: string) => boolean) | undefined {
  // Lệnh shell ghép phức tạp (pipe, redirect, subshell, background) chỉ áp dụng gấp tổng quát.
  if (/[&;|<>$`\n]/.test(cmd)) return;
  if (
    /^(?:(?:bun|npm|pnpm|yarn)\s+(?:(?:--filter|-F|--dir|-C|--cwd|--prefix)\s+\S+\s+)*(?:(?:run|exec)\s+)?(?:test(?:[-:\w]*)?|vitest|jest)(?:\s|$)|(?:bunx|npx)\s+(?:vitest|jest)\b|(?:vitest|jest|(?:python(?:3)?\s+-m\s+)?pytest)\b|go\s+test\b|cargo\s+test\b)/.test(
      cmd,
    )
  ) {
    return line =>
      /^\s*(?:\(pass\) |[✓✔] |(?:--- )?PASS\s+|ok \d+ - |test .+ \.\.\. ok$|[\w./-]+\.py\s+[.]+\s+\[\s*\d+%\])/.test(
        line,
      );
  }
  if (/^cargo (?:build|check)(?:\s|$)/.test(cmd)) {
    return line => /^\s*(?:Compiling|Checking|Downloading|Downloaded|Fresh|Locking)\s+\S+\s+v\d/.test(line);
  }
  if (/^(?:bun|npm|pnpm|yarn) (?:add|i|install|ci)(?:\s|$)/.test(cmd)) {
    return line =>
      PROGRESS.test(line) || /^\s*(?:\+ [@\w./-]+@[^\s]+|npm (?:silly|verbose) (?:fetch|reify|tarball) )/.test(line);
  }
  if (/^(?:(?:bunx|npx|pnpm exec) )?(?:tsc|eslint)(?:\s|$)/.test(cmd)) {
    return line =>
      /^\s*(?:Files|Lines of (?:Library|Definitions|TypeScript|JavaScript|JSON|Other)|Identifiers|Symbols|Types|Instantiations|Memory used|I\/O Read time|Parse time|Bind time|Check time|Emit time):\s+\d/.test(
        line,
      );
  }
  if (/^git (?:clone|fetch|pull|push|checkout|switch|status|diff|log)(?:\s|$)/.test(cmd))
    return line => PROGRESS.test(line);
}

function noiseMatcher(command: string): ((line: string) => boolean) | undefined {
  const cmd = normalizeFoldCommand(command);
  if (!cmd.includes('&&')) return singleCommandNoiseMatcher(cmd);
  // Chỉ tách chuỗi nối tuần tự sạch bằng `&&` (vd `pnpm run build && pnpm run test-unit`);
  // bất kỳ vế nào chứa pipe, redirect, `;`, `||`, `&` đơn hay subshell đều từ chối để giữ an toàn.
  const segments = cmd.split(/\s*&&\s*/);
  const matchers: ((line: string) => boolean)[] = [];
  for (const raw of segments) {
    const part = normalizeFoldCommand(raw);
    if (!part || /[&;|<>$`\n]/.test(part)) return;
    const matcher = singleCommandNoiseMatcher(part);
    if (matcher) matchers.push(matcher);
  }
  if (matchers.length === 0) return;
  if (matchers.length === 1) return matchers[0];
  return line => matchers.some(matcher => matcher(line));
}

function normalizeAndProtectLines(
  lines: string[],
  isNoise?: (line: string) => boolean,
): {
  protectedLines: Uint8Array;
  rewrites: number;
  hasDiagnostic: boolean;
} {
  const protectedLines = new Uint8Array(lines.length);
  let rewrites = 0;
  let hasDiagnostic = false;
  for (let index = 0; index < lines.length; index++) {
    const segments = lines[index]!.split('\r');
    if (segments.length > 1) {
      // Coi CR là thao tác vẽ lại dòng. Bảo toàn các chẩn đoán và bản tóm tắt bị ghi đè làm bằng chứng.
      const final = segments.findLastIndex(segment => segment !== '');
      const visible = segments.filter(
        (segment, part) => part === final || (part < final && (DIAGNOSTIC.test(segment) || SUMMARY.test(segment))),
      );
      rewrites += segments.length - 1 - Math.max(0, visible.length - 1);
      lines[index] = visible.join('\n');
    }
    const line = lines[index]!;
    // Dòng đã khớp tường minh mẫu test PASS/nhiễu routine (vd "✓ throws error on bad input")
    // không được gắn nhầm cờ DIAGNOSTIC để tránh mở vùng bảo vệ 11 dòng PASS xung quanh.
    if (!(isNoise?.(line) ?? false) && DIAGNOSTIC.test(line)) {
      hasDiagnostic = true;
      protectedLines.fill(1, Math.max(0, index - 5), Math.min(lines.length, index + 6));
    }
    if (index >= lines.length - 16 || line === '[stderr]' || SUMMARY.test(line)) {
      protectedLines[index] = 1;
    }
  }
  return {protectedLines, rewrites, hasDiagnostic};
}

function findRepeatedBlockEnd(
  lines: readonly string[],
  protectedLines: Uint8Array,
  start: number,
  width: number,
): number {
  let end = start + width;
  while (end + width <= lines.length) {
    let same = true;
    for (let offset = 0; offset < width; offset++) {
      if (
        protectedLines[end + offset] ||
        protectedLines[start + offset] ||
        lines[start + offset] !== lines[end + offset]
      ) {
        same = false;
        break;
      }
    }
    if (!same) break;
    end += width;
  }
  return end;
}

function markRepeatedAndRoutineLines(
  lines: readonly string[],
  protectedLines: Uint8Array,
  noise: ((line: string) => boolean) | undefined,
): {
  omitted: Uint8Array;
  repeatedBlocks: Map<number, {width: number; copies: number}>;
  repeats: number;
  routine: number;
} {
  const omitted = new Uint8Array(lines.length);
  const repeatedBlocks = new Map<number, {width: number; copies: number}>();
  let repeats = 0;
  let routine = 0;
  for (let start = 0; start < lines.length; start++) {
    if (protectedLines[start]) continue;
    // Giữ bản sao đầu tiên của khối lặp lại. Thăm dò tối đa tám dòng cho mỗi ứng viên.
    for (let width = 1; width <= 8 && start + width * 2 <= lines.length; width++) {
      const end = findRepeatedBlockEnd(lines, protectedLines, start, width);
      if (end === start + width) continue;
      omitted.fill(1, start + width, end);
      repeatedBlocks.set(start + width, {width, copies: (end - start) / width - 1});
      repeats += end - start - width;
      start = end - 1;
      break;
    }
    if (!omitted[start] && start >= 3 && noise?.(lines[start]!)) {
      omitted[start] = 2;
      routine++;
    }
  }
  return {omitted, repeatedBlocks, repeats, routine};
}

function renderFoldedLines(
  lines: readonly string[],
  omitted: Uint8Array,
  repeatedBlocks: ReadonlyMap<number, {width: number; copies: number}>,
  trailingNewline: boolean,
): string {
  const parts: string[] = [];
  for (let start = 0; start < lines.length; start++) {
    if (!omitted[start]) {
      parts.push(lines[start]!);
      continue;
    }
    let end = start + 1;
    while (omitted[end] === omitted[start]) end++;
    const reason = omitted[start] === 1 ? 'repeated' : omitted[start] === 2 ? 'routine' : 'middle';
    const block = repeatedBlocks.get(start);
    const copies = block ? ` (${block.copies} extra copies of ${block.width} line${block.width === 1 ? '' : 's'})` : '';
    parts.push(`[… folded ${end - start} ${reason} lines${copies}; archive lines ${start + 1}–${end} …]`);
    start = end - 1;
  }
  return parts.join('\n') + (trailingNewline ? '\n' : '');
}

function collapseMiddleToBudget(
  lines: readonly string[],
  protectedLines: Uint8Array,
  omitted: Uint8Array,
  render: () => string,
  budget: number,
): {body: string; middle: number} {
  // Giữ lại chẩn đoán, tóm tắt cuối và hai đầu; mở rộng dần vào trong để lấp đầy `budget`
  // trước khi thu gọn các dòng ở giữa còn lại.
  const minEdge = Math.min(8, Math.max(1, Math.floor(lines.length / 4)));
  let middle = 0;
  for (let index = minEdge; index < lines.length - minEdge; index++) {
    if (omitted[index] || protectedLines[index]) continue;
    omitted[index] = 3;
    middle++;
  }
  let body = render();
  const baseBytes = Buffer.byteLength(body);
  const margin = budget - 64;
  if (middle <= 0 || baseBytes >= margin) return {body, middle};

  let estimatedBytes = baseBytes;
  let left = minEdge;
  let right = lines.length - minEdge - 1;
  let leftOpen = true;
  let rightOpen = true;
  let takeHead = true;
  const restored: number[] = [];

  while (left <= right && (leftOpen || rightOpen)) {
    const fromHead = takeHead ? leftOpen : !rightOpen;
    takeHead = !takeHead;
    if (fromHead) {
      while (left <= right && omitted[left] !== 3) left++;
      const cost = left <= right ? Buffer.byteLength(lines[left]!) + 1 : Infinity;
      if (left > right || estimatedBytes + cost > margin) {
        leftOpen = false;
        continue;
      }
      omitted[left] = 0;
      restored.push(left++);
      estimatedBytes += cost;
      middle--;
    } else {
      while (left <= right && omitted[right] !== 3) right--;
      const cost = left <= right ? Buffer.byteLength(lines[right]!) + 1 : Infinity;
      if (left > right || estimatedBytes + cost > margin) {
        rightOpen = false;
        continue;
      }
      omitted[right] = 0;
      restored.push(right--);
      estimatedBytes += cost;
      middle--;
    }
  }

  if (restored.length > 0) {
    body = render();
    let rollbacks = 0;
    while (restored.length > 0 && Buffer.byteLength(body) > budget) {
      if (++rollbacks > 8) {
        while (restored.length > 0) {
          omitted[restored.pop()!] = 3;
          middle++;
        }
        body = render();
        break;
      }
      omitted[restored.pop()!] = 3;
      middle++;
      body = render();
    }
  }
  return {body, middle};
}

export function foldCommandOutput(text: string, command: string, budget: number, failed: boolean) {
  // Phần tử mảng đại diện cho các dòng archive thực tế. Ký tự xuống dòng ở cuối là dấu kết thúc, không phải dòng mới.
  const lines = text.split('\n');
  const trailingNewline = text.endsWith('\n');
  if (trailingNewline) lines.pop();

  const matcher = noiseMatcher(command);
  const {protectedLines, rewrites, hasDiagnostic} = normalizeAndProtectLines(lines, matcher);
  const noise = !failed || hasDiagnostic ? matcher : undefined;
  const {omitted, repeatedBlocks, repeats, routine} = markRepeatedAndRoutineLines(lines, protectedLines, noise);
  const render = () => renderFoldedLines(lines, omitted, repeatedBlocks, trailingNewline);

  let body = render();
  let middle = 0;
  if (Buffer.byteLength(body) > budget) {
    ({body, middle} = collapseMiddleToBudget(lines, protectedLines, omitted, render, budget));
  }
  const summary = [
    rewrites && `${rewrites} carriage-return rewrites`,
    repeats && `${repeats} repeated lines`,
    routine && `${routine} routine lines`,
    middle && `${middle} middle lines`,
  ].filter(Boolean);
  return {body, summary};
}

/** Biện pháp cuối cùng khi bản thân bằng chứng được bảo vệ đã vượt giới hạn truyền tải. */
export function boundFoldedOutput(text: string, bytes: number): string {
  const size = Buffer.byteLength(text);
  if (size <= bytes) return text;
  const portion = Math.max(0, Math.floor((bytes - 110) / 2));
  const head = clipBytes(text, portion).text;
  const data = Buffer.from(text);
  let tailStart = size - portion;
  while ((data[tailStart]! & 0xc0) === 0x80) tailStart++;
  const tail = data.subarray(tailStart).toString();
  const omitted = size - Buffer.byteLength(head) - Buffer.byteLength(tail);
  return `${head}\n[… folded ${omitted} rendered bytes from the middle (may include diagnostics); page the archive …]\n${tail}`;
}
