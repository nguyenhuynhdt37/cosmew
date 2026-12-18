import {DEFAULT_BINDINGS, type KeyContext} from './defaults';
import {chordsFor, type Keymap} from './keymap';
import {parseChord, displayChord} from './keystroke';

export interface HelpCapabilities {
  /** Model đang dùng có khai báo các mức effort (hiển thị `shift+↑/↓ to change effort`). */
  efforts: boolean;
  /** Phím Option được in là `opt` (macOS) thay vì `alt`. */
  mac: boolean;
  transcriptItems?: boolean;
  vim?: boolean;
}
/**
 * Các hành động được nguồn phím tắt công bố. Mục tương đồng bản ghi đăng ký chú giải tại đây;
 * hành vi trên shell của chúng được nối riêng ở các Task 3–6 của kế hoạch tương đồng bản ghi.
 */
export const IMPLEMENTED_ACTIONS: ReadonlySet<string> = new Set([
  'diff:focus',
  'diff:blur',
  'app:cycleDiffBase',
  'diff:nextFile',
  'diff:open',
  'diff:pageDown',
  'chat:cycleMode',
  'chat:modelPicker',
  'chat:fastMode',
  'chat:undo',
  'chat:externalEditor',
  'chat:stash',
  'chat:imagePaste',
  'task:background',
  'chat:suspend',
  'chat:newline',
  'chat:queueSubmit',
  'chat:sendNow',
  'chat:killAgents',
  'chat:clearInput',
  'app:toggleTranscript',
  'app:toggleDisplayMode',
  'app:toggleTodos',
  'history:search',
  'transcript:toggleShowAll',
  'transcript:focusPrevious',
  'transcript:focusNext',
  'transcript:toggleItem',
  'transcript:search',
  'transcript:nextMatch',
  'transcript:previousMatch',
  'scroll:halfPageUp',
  'scroll:halfPageDown',
  'scroll:fullPageUp',
  'scroll:fullPageDown',
  'scroll:lineUp',
  'scroll:lineDown',
  'scroll:top',
  'scroll:bottom',
]);
interface Line {
  column: 0 | 1 | 2;
  /** Văn bản cố định (không phải hành động phím), hoặc hành động có phím hiện tại đứng trước `text`. */
  fixed?: string;
  context?: KeyContext;
  action?: string;
  text?: string;
  needs?: 'efforts' | 'transcriptItems';
  /** Cách viết trợ giúp cho phím mặc định khi phím terminal khác tài liệu (Ctrl+_ được gõ kèm Shift). */
  alias?: Record<string, string>;
}
const LINES: readonly Line[] = [
  {column: 0, fixed: '! for shell mode'},
  {column: 0, fixed: '/ for commands'},
  {column: 0, fixed: '@ for file paths'},
  {column: 0, fixed: '/btw for side question'},
  {column: 0, context: 'Global', action: 'history:search', text: 'to search history'},
  {column: 0, context: 'Chat', action: 'chat:newline', text: 'for newline'},
  {
    column: 0,
    context: 'Transcript',
    action: 'transcript:focusPrevious',
    text: 'previous activity',
    needs: 'transcriptItems',
  },
  {column: 0, context: 'Transcript', action: 'transcript:focusNext', text: 'next activity', needs: 'transcriptItems'},
  {
    column: 0,
    context: 'Transcript',
    action: 'transcript:toggleItem',
    text: 'toggle activity',
    needs: 'transcriptItems',
  },
  {column: 1, fixed: 'esc esc to clear input'},
  {column: 1, context: 'Chat', action: 'chat:cycleMode', text: 'to cycle modes'},
  {column: 1, fixed: 'shift+↑/↓ to change effort', needs: 'efforts'},
  {column: 1, context: 'Global', action: 'app:toggleTranscript', text: 'to see full transcript'},
  {column: 1, context: 'Global', action: 'app:toggleDisplayMode', text: 'to switch inline/fullscreen'},
  {column: 1, context: 'Global', action: 'app:toggleTodos', text: 'to toggle tasks'},
  {column: 1, fixed: '\\ then enter for newline'},
  {column: 2, context: 'Chat', action: 'chat:undo', text: 'to undo', alias: {'ctrl+_': 'ctrl+shift+_'}},
  {column: 2, context: 'Chat', action: 'chat:sendNow', text: 'to send now'},
  {column: 2, context: 'Chat', action: 'chat:suspend', text: 'to suspend'},
  {column: 2, context: 'Chat', action: 'chat:modelPicker', text: 'to switch model'},
  {column: 2, context: 'Chat', action: 'chat:stash', text: 'to stash prompt'},
  {column: 2, context: 'Chat', action: 'chat:externalEditor', text: 'to edit in $EDITOR'},
  {column: 2, context: 'Chat', action: 'chat:imagePaste', text: 'to paste image'},
  {column: 2, context: 'Chat', action: 'task:background', text: 'to background task'},
  {column: 2, fixed: '/keybindings to customize'},
];
/** Bảng phím tắt của `?` và `/help`, xếp theo cột trước. Các dòng phím chưa gán hoặc chưa cài đặt bị lược bỏ. */
export function shortcutColumns(
  keymap: Keymap,
  capabilities: HelpCapabilities,
  translate: (label: string) => string = label => label,
): string[][] {
  const columns: string[][] = [[], [], []];
  for (const line of LINES) {
    if (line.needs && !capabilities[line.needs]) continue;
    if (capabilities.vim && line.fixed?.startsWith('esc esc')) continue;
    if (line.fixed) {
      const fixed = translate(line.fixed);
      const label = capabilities.vim && line.column === 0 ? `${translate('Insert')} ${fixed}` : fixed;
      columns[line.column]!.push(label);
      continue;
    }
    if (!IMPLEMENTED_ACTIONS.has(line.action!)) continue;
    const chord = chordsFor(keymap, line.context!, line.action!)[0];
    if (!chord) continue;
    const parsed = parseChord(chord);
    let label = parsed.ok ? displayChord(parsed.value) : chord;
    label = line.alias?.[label] ?? label;
    if (capabilities.mac) label = label.replace(/\balt\+/g, 'opt+');
    columns[line.column]!.push(`${label} ${translate(line.text ?? '')}`);
  }
  if (capabilities.vim) {
    const label = (token: string) => {
      const action = `vim:${token}`;
      const defaults = DEFAULT_BINDINGS.find(entry => entry.action === action)?.keys ?? [];
      const chords = chordsFor(keymap, 'Vim', action);
      const chord = chords.find(key => !defaults.includes(key)) ?? chords[0];
      return chord?.replace(/^shift\+([a-z])$/, (_, letter: string) => letter.toUpperCase());
    };
    const groups = [
      [['escape'], 'leave mode'],
      [['enter'], 'submit'],
      [['?', '/'], 'help / history'],
      [['h', 'j', 'k', 'l'], 'move'],
      [['w', 'b', 'e', 'W', 'B', 'E'], 'words'],
      [['0', '^', '$', 'g', 'G', '%'], 'line / bracket'],
      [['space', 'backspace'], 'across lines'],
      [['f', 'F', 't', 'T', ';', ','], 'find / repeat'],
      [['d', 'c', 'y'], 'operator'],
      [['i', 'a', 'I', 'A', 'o', 'O'], 'insert'],
      [['x', 'X'], 'delete character'],
      [['D', 'C', 'Y', 's', 'S', 'R'], 'edit shortcuts'],
      [['p', 'P'], 'put'],
      [['u', 'ctrl+r', '.'], 'undo / redo / repeat'],
      [['r', '~', 'U', 'J'], 'replace / case / join'],
      [['v', 'V'], 'visual'],
      [['<', '>'], 'indent'],
      [['"', "'", '`', '(', ')', '[', ']', '{', '}'], 'objects'],
      [['1', '2', '3', '4', '5', '6', '7', '8', '9'], 'counts'],
    ] as const;
    groups.forEach(([tokens, description], index) => {
      const keys = tokens.map(label).filter(Boolean);
      if (keys.length) columns[index % columns.length]!.push(`${keys.join(' ')} ${translate(description)}`);
    });
  }
  return columns;
}

/** Chú giải bản ghi của B3; chỉ ưu tiên bí danh hiển thị của nó khi chúng vẫn còn được gán. */
export function transcriptLegend(keymap: Keymap, editorName = 'editor'): string[] {
  const label = (action: string, preferred?: readonly string[], context: KeyContext = 'Transcript') => {
    const chords = chordsFor(keymap, context, action);
    const shown = preferred?.filter(chord => chords.includes(chord));
    return (shown?.length ? shown : chords).map(chord => {
      const parsed = parseChord(chord);
      return (parsed.ok ? displayChord(parsed.value) : chord).replace(/^shift\+([a-z])$/, (_, letter: string) =>
        letter.toUpperCase(),
      );
    });
  };
  const keys = (action: string, preferred?: readonly string[]) => label(action, preferred).join('/') || 'unbound';
  const pair = (a: string, b: string, ap: string[], bp: string[]) =>
    [...label(a, ap), ...label(b, bp)].join('/') || 'unbound';
  const half = pair('scroll:halfPageUp', 'scroll:halfPageDown', ['ctrl+u'], ['ctrl+d']);
  return [
    `${keys('transcript:exit', ['q'])}/${label('app:toggleTranscript', undefined, 'Global').join('/') || 'unbound'} to exit`,
    `${keys('transcript:help')} to close`,
    `${[...label('scroll:lineUp', ['up']), ...label('scroll:lineDown', ['down']), ...label('scroll:lineDown', ['j']), ...label('scroll:lineUp', ['k'])].filter((key, at, all) => all.indexOf(key) === at).join('/')} to scroll`,
    `${half === 'ctrl+u/ctrl+d' ? 'ctrl+u/d' : half} to move half a page`,
    `${pair('scroll:fullPageDown', 'scroll:fullPageUp', ['space'], ['b'])} to move a page`,
    `${pair('scroll:top', 'scroll:bottom', ['g'], ['shift+g'])} to go to top/bottom`,
    `${pair('transcript:previousPrompt', 'transcript:nextPrompt', ['{'], ['}'])} to jump between prompts`,
    `${keys('transcript:search')} to search`,
    `${pair('transcript:nextMatch', 'transcript:previousMatch', ['n'], ['shift+n'])} to cycle matches`,
    `${keys('transcript:dumpScrollback')} to print to scrollback`,
    `${keys('transcript:openEditor')} to open in ${editorName}`,
  ];
}
