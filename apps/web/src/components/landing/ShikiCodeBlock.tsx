import {useEffect, useState} from 'react';
import {tokenizeCodeLines, tokenizeSingleLine, type ShikiLang, type ShikiMode} from '@/lib/shiki-highlight';

function readDocumentTheme(): ShikiMode {
  if (typeof document === 'undefined') return 'dark';
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

/** Theo dõi chế độ sáng/tối hiện tại của tài liệu (đồng bộ với nút đổi theme Starlight). */
export function useDocumentThemeMode(override?: ShikiMode): ShikiMode {
  const [docMode, setDocMode] = useState<ShikiMode>(() => override ?? readDocumentTheme());

  useEffect(() => {
    if (override) {
      setDocMode(override);
      return;
    }
    const sync = () => setDocMode(readDocumentTheme());
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, {attributes: true, attributeFilter: ['data-theme']});
    return () => observer.disconnect();
  }, [override]);

  return override ?? docMode;
}

interface ShikiCodeBlockProps {
  code: string;
  lang: ShikiLang;
  mode?: ShikiMode;
  className?: string;
}

/** Hiển thị đoạn mã nhiều dòng được tô màu bằng Shiki (thuần React span, không innerHTML). */
export function ShikiCodeBlock({code, lang, mode, className = ''}: ShikiCodeBlockProps) {
  const activeMode = useDocumentThemeMode(mode);
  const lines = tokenizeCodeLines(code, lang, activeMode);

  return (
    <pre
      className={`overflow-x-auto font-mono text-[11.5px] leading-[1.55] whitespace-pre ${className}`}
      data-shiki-lang={lang}
    >
      <code>
        {lines.map((tokens, lineIdx) => (
          <div key={lineIdx} className="min-h-[1.55em]">
            {tokens.map((token, tokenIdx) => (
              <span
                key={tokenIdx}
                style={{
                  color: token.color,
                  fontStyle: token.italic ? 'italic' : undefined,
                  fontWeight: token.bold ? 600 : undefined,
                }}
              >
                {token.content}
              </span>
            ))}
          </div>
        ))}
      </code>
    </pre>
  );
}

interface ShikiInlineLineProps {
  code: string;
  lang: ShikiLang;
  mode?: ShikiMode;
}

/** Tô màu một dòng mã đơn lẻ bằng Shiki (dùng cho từng dòng trong unified diff). */
export function ShikiInlineLine({code, lang, mode}: ShikiInlineLineProps) {
  const activeMode = useDocumentThemeMode(mode);
  const tokens = tokenizeSingleLine(code, lang, activeMode);

  return (
    <span>
      {tokens.map((token, idx) => (
        <span
          key={idx}
          style={{
            color: token.color,
            fontStyle: token.italic ? 'italic' : undefined,
            fontWeight: token.bold ? 600 : undefined,
          }}
        >
          {token.content}
        </span>
      ))}
    </span>
  );
}
