import {useMemo, useState} from 'react';
import {Search, X} from 'lucide-react';
import {Badge} from '@/components/ui/badge';
import type {Locale} from '@/lib/site-config';
import type {HistoryDemoItem, HistoryScopeId} from '@/lib/tui-types';

interface HistorySearchPanelProps {
  locale: Locale;
  items: readonly HistoryDemoItem[];
  onAccept: (text: string) => void;
  onCancel: () => void;
}

const SCOPES: ReadonlyArray<{id: HistoryScopeId; label: Record<Locale, string>}> = [
  {id: 'session', label: {en: 'This session', vi: 'Phiên này'}},
  {id: 'project', label: {en: 'Project', vi: 'Dự án'}},
  {id: 'all', label: {en: 'Everywhere', vi: 'Mọi nơi'}},
];

function matchesScope(itemScope: HistoryScopeId, selectedScope: HistoryScopeId): boolean {
  if (selectedScope === 'all') return true;
  if (selectedScope === 'project') return itemScope === 'session' || itemScope === 'project';
  return itemScope === 'session';
}

function HighlightedText({text, query}: {text: string; query: string}) {
  const needle = query.trim();
  if (!needle) return <>{text}</>;
  const lower = text.toLowerCase();
  const idx = lower.indexOf(needle.toLowerCase());
  if (idx === -1) return <>{text}</>;
  return (
    <>
      {text.slice(0, idx)}
      <mark className="rounded-xs bg-(--tui-accent)/30 px-0.5 text-(--tui-fg)">
        {text.slice(idx, idx + needle.length)}
      </mark>
      {text.slice(idx + needle.length)}
    </>
  );
}

/**
 * Bảng tìm lịch sử Ctrl+R mới ra mắt ở v0.5.4 (ADR 0201):
 * 3 pill phạm vi bấm/Tab được, ↑/↓ đúng chiều, bộ đếm 1/N, badge shell/lệnh/nhiều dòng và khung xem trước tô sáng.
 */
export function HistorySearchPanel({locale, items, onAccept, onCancel}: HistorySearchPanelProps) {
  const isVi = locale === 'vi';
  const [scope, setScope] = useState<HistoryScopeId>('project');
  const [query, setQuery] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(0);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter(item => matchesScope(item.scope, scope) && (!q || item.text.toLowerCase().includes(q)));
  }, [items, scope, query]);

  const safeIdx = filtered.length > 0 ? Math.min(selectedIdx, filtered.length - 1) : 0;
  const active = filtered[safeIdx];

  const cycleScope = (dir: 1 | -1) => {
    const idx = SCOPES.findIndex(s => s.id === scope);
    setScope(SCOPES[(idx + dir + SCOPES.length) % SCOPES.length]!.id);
    setSelectedIdx(0);
  };

  return (
    <div data-testid="tui-history-panel" className="space-y-2.5 p-4 text-xs">
      {/* Thanh tiêu đề + 3 pill phạm vi + bộ đếm */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-(--tui-fg)">{isVi ? 'Tìm lịch sử' : 'Search history'}</span>
          <div className="flex flex-wrap items-center gap-1" role="tablist" aria-label="History scope">
            {SCOPES.map(s => {
              const isSelected = s.id === scope;
              return (
                <button
                  key={s.id}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  onClick={() => {
                    setScope(s.id);
                    setSelectedIdx(0);
                  }}
                  className={`cursor-pointer rounded-full border px-2.5 py-0.5 text-[10.5px] transition-colors ${
                    isSelected
                      ? 'border-(--tui-accent) bg-(--tui-elevated) font-medium text-(--tui-fg)'
                      : 'border-(--tui-border) bg-(--tui-panel) text-(--tui-muted) hover:text-(--tui-fg)'
                  }`}
                >
                  {s.label[locale]}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex items-center gap-2 text-[11px] text-(--tui-muted)">
          <span>{filtered.length > 0 ? `${safeIdx + 1}/${filtered.length}` : '0/0'}</span>
          <button
            type="button"
            onClick={onCancel}
            className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 hover:bg-(--tui-elevated) hover:text-(--tui-fg)"
          >
            <span>esc</span>
            <X className="size-3" />
          </button>
        </div>
      </div>

      {/* Ô lọc có hỗ trợ phím ↑/↓/Tab/Enter/Esc chuẩn v0.5.4 */}
      <div className="flex items-center gap-2 rounded-lg border border-(--tui-accent)/60 bg-(--tui-panel) px-3 py-1.5">
        <Search className="size-3.5 shrink-0 text-(--tui-accent)" aria-hidden="true" />
        <input
          type="text"
          value={query}
          onChange={e => {
            setQuery(e.target.value);
            setSelectedIdx(0);
          }}
          onKeyDown={e => {
            if (e.key === 'ArrowDown' || (e.ctrlKey && e.key.toLowerCase() === 'n')) {
              e.preventDefault();
              if (filtered.length > 0) setSelectedIdx(i => (i + 1) % filtered.length);
            } else if (e.key === 'ArrowUp' || (e.ctrlKey && e.key.toLowerCase() === 'p')) {
              e.preventDefault();
              if (filtered.length > 0) setSelectedIdx(i => (i - 1 + filtered.length) % filtered.length);
            } else if (e.key === 'Tab') {
              e.preventDefault();
              cycleScope(e.shiftKey ? -1 : 1);
            } else if (e.key === 'Enter') {
              e.preventDefault();
              if (active) onAccept(active.text);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              onCancel();
            }
          }}
          placeholder={
            isVi
              ? 'Lọc lịch sử lời nhắc... (Tab đổi phạm vi, ↑/↓ di chuyển)'
              : 'Filter prompt history... (Tab scope, ↑/↓ navigate)'
          }
          className="min-w-0 flex-1 bg-transparent font-mono text-xs text-(--tui-fg) placeholder:text-(--tui-muted)/70 focus:outline-none"
        />
      </div>

      {/* Danh sách kết quả với nền chọn + badge phân loại */}
      <div className="space-y-0.5 rounded-lg border border-(--tui-border) bg-(--tui-panel) p-1.5">
        {filtered.length === 0 ? (
          <div className="px-2.5 py-3 text-center text-[11px] text-(--tui-muted)">
            {isVi ? 'Không có lời nhắc nào khớp trong phạm vi này.' : 'No matching prompts in this scope.'}
          </div>
        ) : (
          filtered.map((item, idx) => {
            const isSelected = idx === safeIdx;
            const lineCount = item.text.split('\n').length;
            const firstLine = item.text.split('\n')[0] ?? item.text;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setSelectedIdx(idx);
                  onAccept(item.text);
                }}
                onMouseEnter={() => setSelectedIdx(idx)}
                className={`flex w-full cursor-pointer items-center gap-2.5 rounded px-2.5 py-1.5 text-left transition-colors ${
                  isSelected ? 'bg-(--tui-elevated) text-(--tui-fg)' : 'text-(--tui-muted) hover:text-(--tui-fg)'
                }`}
              >
                <span className={isSelected ? 'text-(--tui-accent)' : 'text-transparent'} aria-hidden="true">
                  ❯
                </span>
                <span className="w-20 shrink-0 text-[10.5px] text-(--tui-muted)">{item.age[locale]}</span>
                <span className="min-w-0 flex-1 truncate">
                  <HighlightedText text={firstLine} query={query} />
                </span>
                <div className="flex shrink-0 items-center gap-1">
                  {item.kind !== 'prompt' ? (
                    <Badge
                      variant="outline"
                      className="rounded px-1.5 py-0 text-[9.5px] border-(--tui-border) text-(--tui-info)"
                    >
                      {item.kind === 'shell' ? 'shell' : isVi ? 'lệnh' : 'cmd'}
                    </Badge>
                  ) : null}
                  {lineCount > 1 ? (
                    <Badge
                      variant="outline"
                      className="rounded px-1.5 py-0 text-[9.5px] border-(--tui-border) text-(--tui-muted)"
                    >
                      ↵ {lineCount} {isVi ? 'dòng' : 'lines'}
                    </Badge>
                  ) : null}
                </div>
              </button>
            );
          })
        )}
      </div>

      {/* Khung xem trước phân tách có highlight từ khóa khớp */}
      {active ? (
        <div className="rounded-lg border border-(--tui-border) bg-(--tui-bg) px-3 py-2 text-[11px] leading-relaxed">
          <div className="mb-1 flex items-center justify-between text-[10px] text-(--tui-muted)">
            <span>{isVi ? 'Xem trước đầy đủ' : 'Full preview'}</span>
            <span>{isVi ? 'Enter để chèn vào ô nhập' : 'Enter to insert into composer'}</span>
          </div>
          <pre className="whitespace-pre-wrap text-(--tui-fg)">
            <HighlightedText text={active.text} query={query} />
          </pre>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-(--tui-muted)">
        <span>
          {isVi
            ? '↓/↑ hoặc Ctrl+N/P di chuyển · Tab đổi phạm vi · Enter dùng · Esc huỷ'
            : '↓/↑ or Ctrl+N/P move · Tab scope · Enter use · Esc cancel'}
        </span>
      </div>
    </div>
  );
}
