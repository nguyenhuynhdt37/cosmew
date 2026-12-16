/** Che các khối code rào chắn và code inline trong Markdown, giữ nguyên dòng mới và ranh giới token xung quanh. */
export function maskMarkdownCode(prompt: string, maskChar = ' '): string {
  let fence: {marker: string; length: number} | undefined;
  const mask = (text: string) => text.replace(/[^\n]/g, maskChar);
  const prose = prompt.replace(/[^\n]*(?:\n|$)/g, line => {
    const delimiter = /^ {0,3}(`{3,}|~{3,})([^\n]*)(?:\n|$)$/.exec(line);
    if (fence) {
      if (
        delimiter &&
        delimiter[1]![0] === fence.marker &&
        delimiter[1]!.length >= fence.length &&
        !delimiter[2]!.trim()
      )
        fence = undefined;
      return mask(line);
    }
    if (delimiter && (delimiter[1]![0] !== '`' || !delimiter[2]!.includes('`'))) {
      fence = {marker: delimiter[1]![0]!, length: delimiter[1]!.length};
      return mask(line);
    }
    return line;
  });
  // Code inline chỉ đóng lại khi gặp chuỗi backtick dài đúng bằng chuỗi mở đầu.
  // Lập chỉ mục các chuỗi khớp một lần để giữ độ phức tạp tuyến tính theo kích thước prompt khi thiếu dấu đóng.
  const runs = [...prose.matchAll(/`+/g)];
  const next = new Map<number, number>();
  const last = new Map<number, number>();
  for (let i = runs.length - 1; i >= 0; i--) {
    const length = runs[i]![0].length;
    const closing = last.get(length);
    if (closing !== undefined) next.set(i, closing);
    last.set(length, i);
  }
  const parts: string[] = [];
  let cursor = 0;
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i]!;
    let escapes = 0;
    for (let j = run.index! - 1; j >= 0 && prose[j] === '\\'; j--) escapes++;
    const closing = next.get(i);
    if (escapes % 2 || closing === undefined) continue;
    const end = runs[closing]!.index! + runs[closing]![0].length;
    parts.push(prose.slice(cursor, run.index), mask(prose.slice(run.index, end)));
    cursor = end;
    i = closing;
  }
  return parts.join('') + prose.slice(cursor);
}
