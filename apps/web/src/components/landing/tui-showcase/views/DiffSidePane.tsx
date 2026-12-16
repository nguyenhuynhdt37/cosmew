import {X} from 'lucide-react';
import {ShikiInlineLine} from '@/components/landing/ShikiCodeBlock';
import type {ShikiMode} from '@/lib/shiki-highlight';
import type {Locale} from '@/lib/site-config';

interface DiffSidePaneProps {
  locale: Locale;
  file: string;
  removed: readonly string[];
  added: readonly string[];
  themeMode: ShikiMode;
  onClose: () => void;
}

function parseDiffLine(raw: string): {lineNo: string; sign: '+' | '-' | ' '; code: string} {
  const match = raw.match(/^\s*(\d+)\s*([+-])\s?(.*)$/);
  if (!match) return {lineNo: '', sign: ' ', code: raw};
  return {lineNo: match[1] ?? '', sign: (match[2] as '+' | '-') ?? ' ', code: match[3] ?? ''};
}

/** Khung Diff chia đôi bên phải mô phỏng chính xác turn-finished-120x40.txt kèm tô màu Shiki. */
export function DiffSidePane({locale, file, removed, added, themeMode, onClose}: DiffSidePaneProps) {
  const isVi = locale === 'vi';
  const shortName = file.split('/').slice(-2).join('/');

  return (
    <aside
      data-testid="tui-diff-pane"
      className="flex min-w-0 flex-col border-t border-(--tui-border) bg-(--tui-bg) lg:border-t-0 lg:border-l"
    >
      <div className="flex items-center justify-between gap-2 border-b border-(--tui-border) px-3.5 py-2 text-[11px]">
        <div className="flex items-center gap-2 font-semibold text-(--tui-fg)">
          <span>Diff</span>
          <span className="font-normal text-(--tui-diff-add)">+{added.length}</span>
          <span className="font-normal text-(--tui-diff-remove)">-{removed.length}</span>
        </div>
        <div className="flex items-center gap-2 text-[10.5px] text-(--tui-muted)">
          <span>{isVi ? 'nguồn: Chưa commit ▾' : 'source: Uncommitted ▾'}</span>
          <button
            type="button"
            onClick={onClose}
            aria-label={isVi ? 'Đóng khung Diff' : 'Close Diff panel'}
            className="cursor-pointer rounded p-0.5 text-(--tui-muted) hover:bg-(--tui-elevated) hover:text-(--tui-fg)"
          >
            <X className="size-3" />
          </button>
        </div>
      </div>

      <div className="border-b border-(--tui-border) px-3.5 py-2 text-[11px]">
        <div className="flex items-center justify-between gap-2 rounded bg-(--tui-elevated) px-2 py-1 text-(--tui-fg)">
          <span className="truncate">
            <span className="text-(--tui-accent)">❯</span> M {shortName}
          </span>
          <span className="shrink-0 text-[10.5px]">
            <span className="text-(--tui-diff-add)">+{added.length}</span>{' '}
            <span className="text-(--tui-diff-remove)">-{removed.length}</span>
          </span>
        </div>
      </div>

      <div className="flex-1 overflow-x-auto px-3.5 py-2.5 text-[11px] leading-[1.6]">
        <div className="mb-1.5 flex items-center justify-between gap-2 border-b border-(--tui-border) pb-1 text-[10.5px] text-(--tui-muted)">
          <span className="truncate">1/1 {file}</span>
          <span className="shrink-0">{isVi ? 'đã sửa' : 'modified'}</span>
        </div>
        <div className="mb-1 text-[10.5px] text-(--tui-info)">
          @@ -91,{removed.length} +91,{added.length} @@
        </div>

        <div className="space-y-0.5">
          {removed.map((raw, idx) => {
            const parsed = parseDiffLine(raw);
            return (
              <div key={`rm-${idx}`} className="flex gap-2 rounded-xs bg-(--tui-diff-remove)/12 px-1.5 whitespace-pre">
                <span className="w-5 shrink-0 text-right text-(--tui-muted) select-none">{parsed.lineNo}</span>
                <span className="shrink-0 font-bold text-(--tui-diff-remove) select-none">-</span>
                <ShikiInlineLine code={parsed.code} lang="typescript" mode={themeMode} />
              </div>
            );
          })}
          {added.map((raw, idx) => {
            const parsed = parseDiffLine(raw);
            return (
              <div key={`add-${idx}`} className="flex gap-2 rounded-xs bg-(--tui-diff-add)/12 px-1.5 whitespace-pre">
                <span className="w-5 shrink-0 text-right text-(--tui-muted) select-none">{parsed.lineNo}</span>
                <span className="shrink-0 font-bold text-(--tui-diff-add) select-none">+</span>
                <ShikiInlineLine code={parsed.code} lang="typescript" mode={themeMode} />
              </div>
            );
          })}
        </div>
      </div>

      <div className="border-t border-(--tui-border) px-3.5 py-1.5 text-[10.5px] text-(--tui-muted)">
        {isVi ? '/diff bật/tắt · /undo khôi phục checkpoint' : '/diff toggle · /undo restore checkpoint'}
      </div>
    </aside>
  );
}
