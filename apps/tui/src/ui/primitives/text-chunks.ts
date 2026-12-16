import {StyledText, type TextChunk, type TextRenderable, Yoga} from '@opentui/core';
import {createEffect} from 'solid-js';
import {safeText, stringCells, truncateRuns} from './text-layout';
import {wrapStyledText} from './wrap-styled-text';

export type TextWrapMode = 'wrap' | 'truncate' | 'truncate-end' | 'truncate-middle' | 'truncate-start';

export interface TextChunkControllerOptions {
  wrap: () => TextWrapMode | undefined;
  preserveWhitespace: () => boolean | undefined;
  hasExplicitWidth: () => boolean;
  onSizeChange: () => ((this: TextRenderable) => void) | undefined;
}

function measureDimensions(source: string): {width: number; height: number} {
  const lines = source.split('\n');
  return {width: lines.reduce((max, line) => Math.max(max, stringCells(line)), 0), height: lines.length};
}

function truncateTextChunks(chunks: TextChunk[], width: number, wrap: TextWrapMode): TextChunk[] {
  const position = wrap === 'truncate-start' ? 'start' : wrap === 'truncate-middle' ? 'middle' : 'end';
  const lines: {text: string; style: TextChunk}[][] = [[]];
  for (const chunk of chunks) {
    chunk.text.split('\n').forEach((text, index) => {
      if (index) lines.push([]);
      lines.at(-1)!.push({text, style: chunk});
    });
  }
  return lines.flatMap((line, index) => [
    ...(index ? [{__isChunk: true as const, text: '\n'}] : []),
    ...truncateRuns(line, width, position).map(run => ({...run.style!, text: run.text})),
  ]);
}

function sameChunks(clipped: readonly TextChunk[], previous: readonly TextChunk[]): boolean {
  return (
    clipped.length === previous.length &&
    clipped.every((chunk, at) => {
      const prior = previous[at]!;
      return (
        chunk.text === prior.text &&
        chunk.attributes === prior.attributes &&
        (chunk.fg === prior.fg || !!chunk.fg?.equals(prior.fg)) &&
        (chunk.bg === prior.bg || !!chunk.bg?.equals(prior.bg)) &&
        chunk.link?.url === prior.link?.url
      );
    })
  );
}

/** Gắn đo đạc, ngắt dòng và cắt ngắn có cache theo nguồn vào node CosmewText gốc. */
export function attachTextChunkController(node: TextRenderable, options: TextChunkControllerOptions): void {
  // Đo trực tiếp nguồn thay vì buffer vẽ đã ngắt mềm. Ngắt từ gốc bỏ qua
  // khoảng trắng ranh giới khỏi độ rộng nội tại; giữ chúng tại đây giúp
  // bố cục flex và các lần dàn trang sau nhất quán qua mọi độ rộng terminal.
  let measuredWidth: number | undefined;
  // Đo đạc gốc có thể ghi nhận cờ dirty trước khi vẽ. Theo dõi thay đổi
  // nguồn độc lập để bước đo không bao giờ che giấu cập nhật văn bản/kiểu.
  let sourceRevision = 0;
  const requestText = node.textNode.requestRender.bind(node.textNode);
  node.textNode.requestRender = () => {
    sourceRevision++;
    schedule();
    requestText();
  };
  let cachedRevision = -1;
  let cachedChunks: TextChunk[] = [];
  let cachedText = '';
  let natural = {width: 0, height: 0};
  const wrapped = new Map<number, TextChunk[]>();
  const clippedByWidth = new Map<string, TextChunk[]>();
  const sourceChunks = () => {
    if (cachedRevision !== sourceRevision) {
      cachedRevision = sourceRevision;
      // Văn bản không tin cậy (đường dẫn, tên nhánh, đầu ra tool) không được mang chuỗi điều khiển
      // terminal lên màn hình; chỉ chạy khi nguồn thay đổi, không chạy mỗi khung hình.
      cachedChunks = node.textNode.toChunks().map(chunk => {
        const text = safeText(chunk.text);
        return text === chunk.text ? chunk : {...chunk, text};
      });
      cachedText = cachedChunks.map(chunk => chunk.text).join('');
      natural = cachedText ? measureDimensions(cachedText) : {width: 0, height: 0};
      wrapped.clear();
      clippedByWidth.clear();
    }
    return cachedChunks;
  };
  const wrapAt = (width: number) => {
    sourceChunks();
    let result = wrapped.get(width);
    if (!result) {
      result = wrapStyledText(cachedChunks, width);
      if (wrapped.size >= 4) wrapped.delete(wrapped.keys().next().value!);
      wrapped.set(width, result);
    }
    return result;
  };
  node.setMeasureProvider((width, widthMode) => {
    if (widthMode === Yoga.MeasureMode.Exactly) measuredWidth = Math.ceil(width);
    sourceChunks();
    if (!cachedText) return {width: 0, height: 0};
    if (widthMode === Yoga.MeasureMode.Undefined || natural.width <= width || width <= 0) return natural;
    if (options.wrap()?.startsWith('truncate')) return {width, height: natural.height};
    return measureDimensions(
      wrapAt(width)
        .map(chunk => chunk.text)
        .join(''),
    );
  });
  let previous: TextChunk[] = [];
  let previousWidth = -1;
  let paintedRevision = -1;
  let previousWrap: TextWrapMode | undefined;
  let previousWhitespace: boolean | undefined;
  // Mỗi thay đổi nguồn chỉ lập lịch đúng một lượt ghép. Giữ cài sẵn
  // hook vòng đời tuỳ chỉnh vĩnh viễn sẽ bỏ qua tối ưu ngủ đông sẵn có
  // của TextRenderable, ngay cả khi nguồn và độ rộng không đổi.
  const schedule = () => {
    node.onLifecyclePass = clip;
  };
  const clip = () => {
    node.onLifecyclePass = null;
    const wrap = options.wrap();
    const preserveWhitespace = options.preserveWhitespace();
    const dirty = paintedRevision !== sourceRevision;
    const width = node.width;
    if (!dirty && previousWidth === width && previousWrap === wrap && previousWhitespace === preserveWhitespace) return;
    paintedRevision = sourceRevision;
    previousWidth = width;
    previousWrap = wrap;
    previousWhitespace = preserveWhitespace;
    const chunks = sourceChunks();
    // Yoga và bước vẽ dùng chung cùng một cache nguồn/độ rộng; tác vụ khung không liên quan
    // không bao giờ gom hay cắt lại chuỗi này. Chỉ giữ bốn độ rộng gần nhất.
    const wrapWidth =
      measuredWidth !== undefined && measuredWidth >= width && measuredWidth <= width + 1 ? measuredWidth : width;
    const cacheKey = `${width}:${wrapWidth}:${wrap}:${preserveWhitespace}`;
    let clipped = clippedByWidth.get(cacheKey);
    if (!clipped) {
      if (width <= 1 && !options.hasExplicitWidth()) clipped = chunks;
      else if (!wrap?.startsWith('truncate')) clipped = preserveWhitespace === false ? chunks : wrapAt(wrapWidth);
      else clipped = truncateTextChunks(chunks, width, wrap);
      if (clippedByWidth.size >= 4) clippedByWidth.delete(clippedByWidth.keys().next().value!);
      clippedByWidth.set(cacheKey, clipped);
    }
    if (!sameChunks(clipped, previous)) {
      previous = clipped;
      node.content = new StyledText(clipped);
    }
  };
  // Ghi đè onResize đăng ký văn bản này nhận thông báo kích thước hoàn tất;
  // văn bản gốc thông thường bỏ qua callback JS onSizeChange.
  node.onSizeChange = () => {
    clip();
    options.onSizeChange()?.call(node);
  };
  createEffect(() => {
    options.wrap();
    options.preserveWhitespace();
    paintedRevision = -1;
    schedule();
    node.invalidateIntrinsicSize();
  });
}
