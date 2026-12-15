import {OUTPUT_TONE_CLASSES} from '../constants';
import type {TranscriptEntryRowProps} from '../types';

export function TranscriptEntryRow({entry, detailsOpen}: TranscriptEntryRowProps) {
  if (entry.kind === 'user') {
    return (
      <div className="pt-1 text-[12.5px] font-medium text-(--tui-fg)">
        <span className="mr-2 text-(--tui-accent)">&gt;</span>
        <span>{entry.text}</span>
      </div>
    );
  }
  if (entry.kind === 'thinking') {
    return (
      <div className="space-y-1 text-(--tui-muted)">
        <div>* {entry.summary}</div>
        {detailsOpen ? (
          <div className="border-l border-(--tui-border) pl-3 text-[11px] opacity-90">{entry.detail}</div>
        ) : null}
      </div>
    );
  }
  if (entry.kind === 'tool') {
    return (
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-2 text-(--tui-info)">
          <span className="font-semibold">{entry.badge}</span>
          <span>{entry.summary}</span>
          <span className="text-(--tui-muted)">· {entry.latency}</span>
        </div>
        {detailsOpen ? (
          <div
            data-testid="tui-dispatcher-trace"
            className="rounded-lg border border-(--tui-border) bg-(--tui-bg) px-3 py-1.5 text-[11px] text-(--tui-info)"
          >
            {entry.dispatcherTrace}
          </div>
        ) : null}
      </div>
    );
  }
  if (entry.kind === 'diff') {
    const groups = [
      {
        prefix: 'rm',
        lines: entry.removed,
        cls: 'bg-[color-mix(in_srgb,var(--tui-diff-remove)_14%,transparent)] text-(--tui-diff-remove)',
      },
      {
        prefix: 'add',
        lines: entry.added,
        cls: 'bg-[color-mix(in_srgb,var(--tui-diff-add)_14%,transparent)] text-(--tui-diff-add)',
      },
    ];
    return (
      <div className="overflow-hidden rounded-xl border border-(--tui-border) bg-(--tui-bg) text-xs">
        <div className="border-b border-(--tui-border) px-3 py-1.5 text-[11px] text-(--tui-muted)">
          apply_patch · {entry.file}
        </div>
        {groups.flatMap(g =>
          g.lines.map((line, idx) => (
            <div key={`${g.prefix}-${idx}`} className={`px-3 py-1 ${g.cls}`}>
              {line}
            </div>
          )),
        )}
      </div>
    );
  }
  return (
    <div className={`space-y-1 rounded-xl border px-3.5 py-2.5 text-xs ${OUTPUT_TONE_CLASSES[entry.tone]}`}>
      {entry.lines.map((line, idx) => (
        <div key={idx} className="leading-relaxed">
          {line}
        </div>
      ))}
    </div>
  );
}
