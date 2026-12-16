import {useEffect, useRef, useState, type KeyboardEvent} from 'react';
import {Check, Copy, Terminal} from 'lucide-react';
import {LANDING_COPY} from '@/lib/landing-copy';
import {INSTALL_METHODS, type InstallMethod, type Locale} from '@/lib/site-config';

interface InstallTabsProps {
  readonly locale: Locale;
}

async function copyTextSafe(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below when Clipboard API is restricted
    }
  }
  if (typeof document === 'undefined') return false;
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

export function InstallTabs({locale}: InstallTabsProps) {
  const copy = LANDING_COPY[locale].hero;
  const [activeId, setActiveId] = useState<InstallMethod['id']>(INSTALL_METHODS[0]!.id);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const timerRef = useRef<number | null>(null);

  const activeMethod = INSTALL_METHODS.find(item => item.id === activeId) ?? INSTALL_METHODS[0]!;

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const selectMethod = (id: InstallMethod['id'], focusTab = false) => {
    setActiveId(id);
    setCopyState('idle');
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (focusTab) {
      tabRefs.current[id]?.focus();
    }
  };

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const count = INSTALL_METHODS.length;
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % count;
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + count) % count;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = count - 1;
    if (nextIndex === null) return;

    event.preventDefault();
    const nextMethod = INSTALL_METHODS[nextIndex];
    if (nextMethod) selectMethod(nextMethod.id, true);
  };

  const handleCopy = async () => {
    const ok = await copyTextSafe(activeMethod.command);
    setCopyState(ok ? 'copied' : 'failed');
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      setCopyState('idle');
      timerRef.current = null;
    }, 2200);
  };

  const statusText =
    copyState === 'copied'
      ? copy.copiedLabel
      : copyState === 'failed'
        ? copy.copyFailedLabel
        : activeMethod.note[locale];

  return (
    <div className="install-widget" data-testid="install-tabs">
      <div className="install-widget-bar">
        <div role="tablist" aria-label={copy.installTabsLabel} className="install-tablist">
          {INSTALL_METHODS.map((method, index) => {
            const selected = method.id === activeMethod.id;
            return (
              <button
                key={method.id}
                ref={el => {
                  tabRefs.current[method.id] = el;
                }}
                id={`install-tab-${method.id}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={`install-panel-${method.id}`}
                tabIndex={selected ? 0 : -1}
                onClick={() => selectMethod(method.id)}
                onKeyDown={event => handleTabKeyDown(event, index)}
                className={selected ? 'install-tab is-active' : 'install-tab'}
              >
                {method.label}
              </button>
            );
          })}
        </div>
        <span className="install-widget-hint" aria-hidden="true">
          <Terminal className="size-3.5" />
          <span>macOS · Linux · Win</span>
        </span>
      </div>

      <div
        id={`install-panel-${activeMethod.id}`}
        role="tabpanel"
        aria-labelledby={`install-tab-${activeMethod.id}`}
        className="install-command-box"
      >
        <span className="install-prompt" aria-hidden="true">
          $
        </span>
        <code className="install-code" data-testid="install-command-text">
          {activeMethod.command}
        </code>
        <button
          type="button"
          onClick={() => void handleCopy()}
          aria-label={copy.copyLabel}
          className={copyState === 'copied' ? 'install-copy-btn is-copied' : 'install-copy-btn'}
        >
          {copyState === 'copied' ? (
            <Check className="size-4" aria-hidden="true" />
          ) : (
            <Copy className="size-4" aria-hidden="true" />
          )}
        </button>
      </div>

      <p
        className={copyState === 'copied' ? 'install-note is-copied' : 'install-note'}
        role="status"
        aria-live="polite"
      >
        {statusText}
      </p>
    </div>
  );
}
