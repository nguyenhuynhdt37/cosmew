import {parseMemoryCitations} from '@cosmew/sdk';

const OPEN = '<oai-mem-citation>';
const CLOSE = '</oai-mem-citation>';
type CitationResult = ReturnType<typeof parseMemoryCitations>;

/** Quét mỗi dòng vừa hoàn tất đúng một lần; SDK chỉ phân tích các khối trích dẫn trọn vẹn. */
export function createMemoryCitationParser(parseComplete = parseMemoryCitations) {
  let previous = '';
  let cursor = 0;
  let kept = '';
  let restoredPrefixes: string | undefined;
  let fence: {char: string; length: number} | undefined;
  let citation: string | undefined;
  let files = new Set<string>();
  let partialCitation = '';
  let partialFiles: string[] = [];
  const collect = (block: string) => {
    // Thẻ đóng chưa nhất thiết phải có ký tự xuống dòng. Tái sử dụng nó khi delta tiếp theo
    // bổ sung xuống dòng thay vì phân tích cùng một trích dẫn hai lần.
    if (block.trimEnd() !== partialCitation) {
      partialCitation = block.trimEnd();
      partialFiles = parseComplete(block).files;
    }
    return partialFiles;
  };
  const marker = (line: string) => /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  return (text: string, streaming = false): CitationResult => {
    if (!text.startsWith(previous)) {
      cursor = 0;
      kept = '';
      restoredPrefixes = undefined;
      fence = undefined;
      citation = undefined;
      files = new Set();
      partialCitation = '';
      partialFiles = [];
      previous = '';
    }
    // Dòng chưa hoàn chỉnh trước đó đã được tìm ký tự xuống dòng rồi.
    // Bắt đầu tìm từ phần đuôi mới nối thêm, kể cả với đoạn văn đang dài ra không ngắt dòng.
    const scanFrom = Math.max(cursor, previous.length);
    previous = text;
    for (let end = text.indexOf('\n', scanFrom); end >= 0; end = text.indexOf('\n', cursor)) {
      const line = text.slice(cursor, end);
      cursor = end + 1;
      if (citation !== undefined) {
        citation += line + '\n';
        if (line.includes(CLOSE)) {
          for (const file of collect(citation)) files.add(file);
          citation = undefined;
        }
        continue;
      }
      const boundary = marker(line);
      if (boundary) {
        if (!fence) fence = {char: boundary[1]![0]!, length: boundary[1]!.length};
        else if (boundary[1]![0] === fence.char && boundary[1]!.length >= fence.length && !boundary[2]!.trim())
          fence = undefined;
      } else if (!fence && line.trimStart().startsWith(OPEN)) {
        citation = line + '\n';
        if (line.includes(CLOSE)) {
          for (const file of collect(citation)) files.add(file);
          citation = undefined;
        }
        continue;
      } else if (!fence && line.trim() && OPEN.startsWith(line.trim())) {
        // SDK ẩn ngay cả thẻ mở sai định dạng kết thúc tại dấu xuống dòng
        // trong lúc streaming. Khôi phục lại khi hoàn tất tắt quy tắc đó đi.
        restoredPrefixes = (restoredPrefixes ?? kept) + line + '\n';
        continue;
      }
      kept += line + '\n';
      if (restoredPrefixes !== undefined) restoredPrefixes += line + '\n';
    }
    const line = text.slice(cursor);
    const resultFiles = new Set(files);
    let visible = line;
    if (citation !== undefined) {
      if (line.includes(CLOSE)) for (const file of collect(citation + line)) resultFiles.add(file);
      visible = '';
    } else if (!fence && !marker(line)) {
      if (line.trimStart().startsWith(OPEN)) {
        if (line.includes(CLOSE)) for (const file of collect(line)) resultFiles.add(file);
        visible = '';
      } else if (streaming && line.trim() && OPEN.startsWith(line.trim())) visible = '';
    }
    const completed = !streaming ? (restoredPrefixes ?? kept) : kept;
    return {content: (completed + visible).trimEnd(), files: [...resultFiles]};
  };
}

/** Phần văn bản cuối đang thay đổi dùng chung trạng thái bộ quét với các phần văn bản đã hoàn tất. */
export function createMemoryCitationPresentation() {
  const parse = createMemoryCitationParser();
  let sources: string[] = [];
  let prefixes: CitationResult[] = [];
  return (texts: string[], streaming: boolean) => {
    let prefix = '';
    let changed = false;
    const next = texts.map((text, index) => {
      prefix += text;
      changed ||= text !== sources[index];
      return !changed && prefixes[index] ? prefixes[index]! : parse(prefix, true);
    });
    sources = texts;
    prefixes = next;
    // Các khối đã hoàn tất đã được phân tích sẵn. Khi kết thúc chỉ có
    // dòng cuối tạm thời thay đổi quy tắc hiển thị.
    const final = !streaming ? parse(prefix, false) : next.at(-1);
    return {prefixes: next, files: final?.files ?? []};
  };
}

/** Giới hạn trạng thái bộ phân tích giữ lại qua các session, bao gồm cả tiền tố cộng dồn của các phần. */
export function createMemoryCitationCache() {
  const entries = new Map<string, {project: ReturnType<typeof createMemoryCitationPresentation>; weight: number}>();
  let retained = 0;
  return (id: string, texts: string[], streaming: boolean) => {
    const entry = entries.get(id) ?? {project: createMemoryCitationPresentation(), weight: 0};
    if (entries.delete(id)) retained -= entry.weight;
    const result = entry.project(texts, streaming);
    // Nguồn, văn bản giữ lại và đầu vào trước đó cùng các chuỗi trình bày cộng dồn.
    entry.weight =
      texts.reduce((sum, text) => sum + text.length * 6, 0) +
      result.prefixes.reduce((sum, prefix) => sum + prefix.content.length * 2, 0);
    if (entry.weight <= 2 * 1024 * 1024) {
      entries.set(id, entry);
      retained += entry.weight;
    }
    while (entries.size > 8 || retained > 2 * 1024 * 1024) {
      const oldest = entries.keys().next().value!;
      retained -= entries.get(oldest)!.weight;
      entries.delete(oldest);
    }
    return result;
  };
}
