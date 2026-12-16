type Match = {start: number; end: number};
type SearchResult = {match: Match | null} | {error: 'invalid' | 'timeout' | 'busy' | 'unavailable'};

const SEARCH_DEADLINE_MS = 300;
const MAX_ACTIVE_SEARCHES = 2;
let active = 0;

// URL nhúng sẵn mã worker cố định để binary đóng gói không cần script ngoài. Chỉ văn bản đã redact
// và dữ liệu mẫu vượt ranh giới luồng. Dừng worker ngay khi hết hạn kể cả khi đang trong RegExp.exec.
const WORKER_SOURCE = `
  onmessage = ({data: {pattern, text, offset}}) => {
    try {
      const regex = new RegExp(pattern, 'gmu');
      regex.lastIndex = offset;
      const match = regex.exec(text);
      postMessage({match: match ? {start: match.index, end: regex.lastIndex} : null});
    } catch {
      postMessage({error: 'invalid'});
    }
  };
`;

export async function searchOutputRegex(
  text: string,
  pattern: string,
  offset: number,
  signal?: AbortSignal,
): Promise<SearchResult> {
  signal?.throwIfAborted();
  if (active >= MAX_ACTIVE_SEARCHES) return {error: 'busy'};
  let worker: Worker;
  try {
    worker = new Worker('data:text/javascript,' + encodeURIComponent(WORKER_SOURCE));
  } catch {
    return {error: 'unavailable'};
  }
  active++;
  return new Promise((resolve, reject) => {
    let done = false;
    const cleanup = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      worker.terminate();
      active--;
    };
    const settle = (result: SearchResult) => {
      cleanup();
      resolve(result);
    };
    const abort = () => {
      cleanup();
      reject(signal?.reason);
    };
    const timer = setTimeout(() => settle({error: 'timeout'}), SEARCH_DEADLINE_MS);
    signal?.addEventListener('abort', abort, {once: true});
    worker.onmessage = event => settle(event.data);
    worker.onerror = event => {
      event.preventDefault();
      settle({error: 'unavailable'});
    };
    try {
      worker.postMessage({pattern, text, offset});
    } catch {
      settle({error: 'unavailable'});
    }
  });
}

/** Đếm/dịch chuyển vị trí theo code-point mà không cấp phát mảng ký tự cho artifact. */
export function countCodePoints(text: string, end = text.length) {
  let count = 0;
  for (let index = 0; index < end; count++) index += text.codePointAt(index)! > 0xffff ? 2 : 1;
  return count;
}

export function seekCodePoint(text: string, offset: number) {
  let index = 0;
  for (let count = 0; count < offset && index < text.length; count++) {
    index += text.codePointAt(index)! > 0xffff ? 2 : 1;
  }
  return index;
}

export function seekLine(text: string, line: number) {
  let index = 0;
  for (let current = 1; current < line; current++) {
    const newline = text.indexOf('\n', index);
    if (newline < 0) return text.length;
    index = newline + 1;
  }
  return index;
}

/** Tìm ranh giới trang UTF-8 và ưu tiên dòng hoàn chỉnh gần nhất khi phân trang. */
export function pageOutput(text: string, start: number, limit: number, align: boolean, showRewrites: boolean) {
  let end = start;
  let newline = start;
  let bytes = 0;
  for (; end < text.length;) {
    const code = text.codePointAt(end)!;
    const displayCode = showRewrites && code === 13 ? 0x240d : code;
    const width = displayCode < 0x80 ? 1 : displayCode < 0x800 ? 2 : displayCode <= 0xffff ? 3 : 4;
    if (bytes + width > limit) break;
    bytes += width;
    end += code > 0xffff ? 2 : 1;
    if (code === 10 && bytes >= limit * 0.75) newline = end;
  }
  if (align && end < text.length && newline > start) end = newline;
  const page = text.slice(start, end);
  return showRewrites ? page.replaceAll('\r', '␍') : page;
}
