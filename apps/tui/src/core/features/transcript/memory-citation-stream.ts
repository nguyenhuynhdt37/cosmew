import {parseMemoryCitations} from '@cosmew/sdk';

const OPEN = '<oai-mem-citation>';
const CLOSE = '</oai-mem-citation>';
type CitationResult = ReturnType<typeof parseMemoryCitations>;

/** Scan newly completed lines once; the SDK only parses complete citation blocks. */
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
    // A closing tag need not have a newline yet. Reuse it when the next
    // delta supplies that newline instead of parsing the same citation twice.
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
    // The previous incomplete line has already been searched for newlines.
    // Start in the appended suffix, even for an unbroken growing paragraph.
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
        // The SDK hides even a malformed opening tag ending at a newline
        // during streaming. Restore it when completion switches that rule off.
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

/** The changing last text part shares scanner state with completed text parts. */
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
    // Completed blocks have already been parsed. On completion only the
    // provisional final line changes its visibility rules.
    const final = !streaming ? parse(prefix, false) : next.at(-1);
    return {prefixes: next, files: final?.files ?? []};
  };
}

/** Bound retained parser state across sessions, including cumulative part prefixes. */
export function createMemoryCitationCache() {
  const entries = new Map<string, {project: ReturnType<typeof createMemoryCitationPresentation>; weight: number}>();
  let retained = 0;
  return (id: string, texts: string[], streaming: boolean) => {
    const entry = entries.get(id) ?? {project: createMemoryCitationPresentation(), weight: 0};
    if (entries.delete(id)) retained -= entry.weight;
    const result = entry.project(texts, streaming);
    // Source, kept text and previous inputs plus cumulative presentation strings.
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
