import {SLASH_COMMANDS, normalizeSlashCommandName, type CosmewClient, type McpPromptView} from '@cosmew/sdk';
import {safeText} from '../../ui/primitives/text-layout';
import {EMOJI} from '../composer/logic';

export interface MatchSpan {
  text: string;
  match: boolean;
}

export interface Completion {
  label: string;
  description: string;
  replacement: string;
  kind: 'command' | 'skill' | 'mcp-prompt' | 'file' | 'emoji';
  /** Kết quả khớp mờ vẫn chọn được nhưng cần nhấn tường minh phím Tab hoặc mũi tên. */
  autoSelect?: boolean;
}
export interface CompletionContext {
  start: number;
  query: string;
  prefix: '/' | '@' | '$' | ':';
  fileLineSuffix?: string;
  midPrompt?: boolean;
  previousSkills?: string[];
}

const FILE_LINE_SUFFIX = /^([^#:]+)(#L?\d*(?:-L?\d*)?|:\d*(?:-\d*)?)$/i;

export function completionContext(value: string, cursor: number): CompletionContext | null {
  const before = value.slice(0, cursor);
  if (/^\s*[!#]/.test(before)) return null;
  const mention = /(?:^|\s)([@$])([^\s@$]*)$/.exec(before);
  if (mention) {
    const prefix = mention[1] as '@' | '$';
    const query = mention[2]!;
    const start = before.length - query.length - 1;
    // Composer dùng query cho cả tra cứu tệp cục bộ lẫn từ xa trước khi tạo danh sách gợi ý.
    const range = prefix === '@' ? FILE_LINE_SUFFIX.exec(query) : null;
    return range ? {start, query: range[1]!, prefix, fileLineSuffix: range[2]!} : {start, query, prefix};
  }
  const emoji = /(?:^|\s):([a-z0-9_+-]{2,})$/i.exec(before);
  if (emoji) return {start: before.length - emoji[1]!.length - 1, query: emoji[1]!, prefix: ':'};
  const slash = /^\s*((?:\/[\w-]+[ \t]+)*)\/([^\s/]*)$/.exec(before);
  if (!slash) {
    const inline = /\s\/([a-z0-9_:-]*)$/i.exec(before);
    if (!inline || !before.slice(0, inline.index).trim()) return null;
    return {start: before.lastIndexOf('/'), query: inline[1]!, prefix: '/', midPrompt: true};
  }
  const previousSkills = slash[1]?.trim().split(/\s+/).filter(Boolean) ?? [];
  return {
    start: before.lastIndexOf('/'),
    query: slash[2]!,
    prefix: '/',
    ...(previousSkills.length ? {previousSkills} : {}),
  };
}

export function getCompletions(
  context: CompletionContext | null,
  skills: ReturnType<CosmewClient['skills']>['skills'] = [],
  files: readonly string[] = [],
  mcpPrompts: readonly McpPromptView[] = [],
): Completion[] {
  if (!context) return [];
  const q = context.query.normalize('NFC').toLowerCase();
  if (context.prefix === ':')
    return Object.entries(EMOJI).flatMap(([name, emoji]) =>
      name.startsWith(q) ? [{label: `:${name}:`, description: emoji, replacement: emoji, kind: 'emoji'}] : [],
    );
  if (context.prefix === '@') {
    const range = FILE_LINE_SUFFIX.exec(context.query);
    const pathQuery = (range?.[1] ?? context.query).normalize('NFC').toLowerCase();
    const suffix = context.fileLineSuffix ?? range?.[2] ?? '';
    return files
      .map(rawFile => {
        const file = rawFile.normalize('NFC');
        const lower = file.toLowerCase();
        if (pathQuery && !lower.includes(pathQuery)) return null;
        const slash = Math.max(lower.lastIndexOf('/'), lower.lastIndexOf('\\'));
        const base = slash >= 0 ? lower.slice(slash + 1) : lower;
        const rank = !pathQuery
          ? 0
          : base === pathQuery
            ? 0
            : base.startsWith(pathQuery)
              ? 1
              : base.includes(pathQuery)
                ? 2
                : lower.startsWith(pathQuery)
                  ? 3
                  : 4;
        const label = `@${file}${suffix}`;
        return {
          rank,
          item: {label, description: 'Workspace file', replacement: label + ' ', kind: 'file' as const},
        };
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
      .sort((a, b) => a.rank - b.rank)
      .map(entry => entry.item);
  }
  const reserved = (label: string) =>
    SLASH_COMMANDS.some(command => command.command === label || command.aliases.includes(label));
  const skillItems: Completion[] = skills
    .filter(skill => skill.visibility !== 'off' && (context.prefix === '$' || !reserved(`/${skill.name}`)))
    .map(skill => ({
      label: `${context.prefix}${skill.name}`,
      description: skill.description,
      replacement: `${context.prefix}${skill.name} `,
      kind: 'skill',
    }));
  if (context.prefix === '$') {
    if (!q) return skillItems;
    return skillItems
      .map(item => {
        const name = item.label.slice(1).normalize('NFC').toLowerCase();
        const tokens = name.split(/[-_:./]+/).filter(Boolean);
        const rank =
          name === q
            ? 0
            : name.startsWith(q)
              ? 1
              : tokens.some(token => token.startsWith(q))
                ? 2
                : name.includes(q)
                  ? 3
                  : Infinity;
        return {rank, item};
      })
      .filter(entry => entry.rank < Infinity)
      .sort((a, b) => a.rank - b.rank)
      .map(entry => entry.item);
  }
  const names = new Set(skillItems.map(item => item.label));
  if (
    context.previousSkills &&
    (context.previousSkills.length >= 6 || !context.previousSkills.every(name => names.has(name)))
  )
    return [];
  const query = normalizeSlashCommandName(q);
  const commands = context.previousSkills
    ? []
    : SLASH_COMMANDS.flatMap(command => {
        const names = [command.command, ...command.aliases];
        const exact = names.find(name => name.slice(1).toLowerCase() === q);
        if (command.autocomplete === false && (!exact || command.unavailable || command.handler === 'unavailable'))
          return [];
        return [
          {
            names,
            item: {
              label: command.command,
              description: `${command.unavailable ? 'Unavailable · ' : ''}${command.description}`,
              replacement: exact ?? command.command,
              kind: 'command' as const,
            },
          },
        ];
      });
  const mcpPromptItems = context.previousSkills
    ? []
    : mcpPrompts.map(prompt => {
        const label = `/${prompt.qualifiedName}`;
        const argHint = prompt.arguments.map(a => (a.required ? `<${a.name}>` : `[${a.name}]`)).join(' ');
        const desc = [prompt.description || `MCP prompt (${prompt.server})`, argHint].filter(Boolean).join(' · ');
        return {
          names: [label, `/${prompt.name}`],
          item: {
            label,
            description: desc,
            replacement: prompt.arguments.length ? `${label} ` : label,
            kind: 'mcp-prompt' as const,
          },
        };
      });
  return [...commands, ...mcpPromptItems, ...skillItems.map(item => ({names: [item.label], item}))]
    .map(({names, item}) => ({
      item,
      rank: Math.min(
        ...names.map(name =>
          context.midPrompt && !normalizeSlashCommandName(name).startsWith(query) ? Infinity : slashRank(name, query),
        ),
      ),
    }))
    .filter(entry => entry.rank < Infinity)
    .sort((a, b) => a.rank - b.rank)
    .map(({item, rank}) => ({...item, autoSelect: !context.midPrompt && rank < 3}));
}

function slashRank(name: string, query: string): number {
  const normalized = normalizeSlashCommandName(name);
  if (normalized === query) return 0;
  if (normalized.startsWith(query)) return 1;
  const words = name.toLowerCase().slice(1).split(/[-_:]/);
  if (words.some(word => word.startsWith(query))) return 2;
  if (normalized.includes(query)) return 3;
  return query.length >= 3 && nearTypo(normalized, query) ? 4 : Infinity;
}

/** Một phép chèn, xóa, thay thế hoặc hoán đổi hai ký tự kề nhau. */
function nearTypo(name: string, query: string): boolean {
  if (Math.abs(name.length - query.length) > 1) return false;
  let index = 0;
  while (index < name.length && name[index] === query[index]) index++;
  const a = name.slice(index);
  const b = query.slice(index);
  if (a.length !== b.length) return a.length > b.length ? a.slice(1) === b : b.slice(1) === a;
  return a.slice(1) === b.slice(1) || (a[0] === b[1] && a[1] === b[0] && a.slice(2) === b.slice(2));
}

/** Giữ kết quả khớp đang chọn nằm gọn trong ngân sách một dòng cho mỗi mục. */
export function menuWindow(count: number, selected: number, rowBudget: number): {start: number; end: number} {
  const start = Math.max(0, Math.min(selected, count - 1) - rowBudget + 1);
  return {start, end: Math.min(count, start + rowBudget)};
}

/** Thu gọn các byte điều khiển và chuỗi khoảng trắng thành một chuỗi hiển thị một dòng. */
export function singleLineText(value: string): string {
  return safeText(value).replace(/\s+/g, ' ').trim();
}

/** Tách văn bản thành các đoạn không khớp và khớp để tô sáng query, ưu tiên tên tệp gốc với đường dẫn. */
export function splitMatchSpans(text: string, query: string, preferBasename: boolean): MatchSpan[] {
  const source = text.normalize('NFC');
  const needle = safeText(query).normalize('NFC');
  if (!source) return [];
  if (!needle) return [{text: source, match: false}];
  const lowerSource = source.toLocaleLowerCase();
  const lowerNeedle = needle.toLocaleLowerCase();
  if (lowerSource.length !== source.length) return [{text: source, match: false}];
  let hit = -1;
  if (preferBasename) {
    const slash = Math.max(source.lastIndexOf('/'), source.lastIndexOf('\\'));
    if (slash >= 0) hit = lowerSource.indexOf(lowerNeedle, slash + 1);
  }
  if (hit < 0) hit = lowerSource.indexOf(lowerNeedle);
  if (hit < 0) return [{text: source, match: false}];
  const parts: MatchSpan[] = [];
  if (hit > 0) parts.push({text: source.slice(0, hit), match: false});
  parts.push({text: source.slice(hit, hit + needle.length), match: true});
  if (hit + needle.length < source.length) parts.push({text: source.slice(hit + needle.length), match: false});
  return parts;
}
