import {ShikiInlineLine} from '@/components/landing/ShikiCodeBlock';
import {OUTPUT_TONE_CLASSES} from '../constants';
import type {TranscriptEntryRowProps} from '../types';

function stripDiffPrefix(raw: string): {prefix: string; code: string} {
  const m = raw.match(/^(\s*\d+\s*[+-]\s?)(.*)$/);
  if (!m) return {prefix: '', code: raw};
  return {prefix: m[1] ?? '', code: m[2] ?? ''};
}

/** Hiển thị từng dòng hội thoại sát định dạng thật của Cosmew TUI (❯ / ⏺ / ⎿). */
export function TranscriptEntryRow({entry, detailsOpen, themeMode}: TranscriptEntryRowProps) {
  if (entry.kind === 'user') {
    return (
      <div className="pt-1 text-[12px] font-medium text-(--tui-fg)">
        <span className="mr-1.5 text-(--tui-accent)">❯</span>
        <span>{entry.text}</span>
      </div>
    );
  }
  if (entry.kind === 'thinking') {
    return (
      <div className="space-y-1 text-[11.5px] text-(--tui-muted)">
        <div>
          <span className="mr-1.5 text-(--tui-info)">⏺</span>
          {entry.summary}
        </div>
        {detailsOpen ? (
          <div className="ml-3 border-l border-(--tui-border) pl-2.5 text-[11px] opacity-90">{entry.detail}</div>
        ) : null}
      </div>
    );
  }
  if (entry.kind === 'tool') {
    return (
      <div className="space-y-1 text-[11.5px]">
        <div className="flex flex-wrap items-center gap-1.5 text-(--tui-muted)">
          <span className="text-(--tui-info)">⏺</span>
          <span className="font-semibold text-(--tui-fg)">{entry.badge}</span>
          <span>{entry.summary}</span>
          <span className="opacity-75">· {entry.latency}</span>
        </div>
        {detailsOpen ? (
          <div
            data-testid="tui-dispatcher-trace"
            className="ml-3 rounded border border-(--tui-border) bg-(--tui-panel) px-2.5 py-1 text-[10.5px] text-(--tui-info)"
          >
            {entry.dispatcherTrace}
          </div>
        ) : null}
      </div>
    );
  }
  if (entry.kind === 'diff') {
    return (
      <div className="space-y-1 text-[11.5px]">
        <div className="text-(--tui-fg)">
          <span className="mr-1.5 text-(--tui-diff-add)">⏺</span>
          Update({entry.file})
        </div>
        <div className="ml-3 space-y-0.5 text-[11px]">
          <div className="text-(--tui-muted)">
            ⎿ Added {entry.added.length} line{entry.added.length > 1 ? 's' : ''}, removed {entry.removed.length} line
          </div>
          <div className="overflow-x-auto rounded border border-(--tui-border) bg-(--tui-panel) py-1">
            {entry.removed.map((raw, idx) => {
              const {prefix, code} = stripDiffPrefix(raw);
              return (
                <div key={`rm-${idx}`} className="bg-(--tui-diff-remove)/12 px-2.5 whitespace-pre">
                  <span className="text-(--tui-diff-remove)">{prefix}</span>
                  <ShikiInlineLine code={code} lang="typescript" mode={themeMode} />
                </div>
              );
            })}
            {entry.added.map((raw, idx) => {
              const {prefix, code} = stripDiffPrefix(raw);
              return (
                <div key={`add-${idx}`} className="bg-(--tui-diff-add)/12 px-2.5 whitespace-pre">
                  <span className="text-(--tui-diff-add)">{prefix}</span>
                  <ShikiInlineLine code={code} lang="typescript" mode={themeMode} />
                </div>
              );
            })}
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className={`space-y-0.5 rounded-lg border px-3 py-2 text-[11.5px] ${OUTPUT_TONE_CLASSES[entry.tone]}`}>
      {entry.lines.map((line, idx) => (
        <div key={idx} className="leading-relaxed">
          {line}
        </div>
      ))}
    </div>
  );
}
