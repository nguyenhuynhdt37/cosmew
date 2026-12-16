import {useState} from 'react';
import {Check, Copy, Terminal} from 'lucide-react';
import {MotionConfig, motion} from 'motion/react';
import {Tabs, TabsList, TabsTrigger} from '@/components/ui/tabs';
import {INSTALL_METHODS, type InstallMethod, type Locale} from '@/lib/site-config';

interface InstallCommandTabsProps {
  locale: Locale;
  copyLabel: string;
  copiedLabel: string;
  copyFailedLabel: string;
  platformsCaption: string;
}

export function InstallCommandTabs({
  locale,
  copyLabel,
  copiedLabel,
  copyFailedLabel,
  platformsCaption,
}: InstallCommandTabsProps) {
  const [activeId, setActiveId] = useState<InstallMethod['id']>('npm');
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');

  const current = INSTALL_METHODS.find(item => item.id === activeId) ?? INSTALL_METHODS[0]!;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(current.command);
      setCopyState('copied');
      window.setTimeout(() => setCopyState('idle'), 2000);
    } catch {
      setCopyState('failed');
      window.setTimeout(() => setCopyState('idle'), 2600);
    }
  };

  return (
    <MotionConfig reducedMotion="user">
      <div className="mt-6 w-full max-w-[33rem]">
        <Tabs value={activeId} onValueChange={v => setActiveId(v as InstallMethod['id'])} className="gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <TabsList className="h-8 gap-0.5 rounded-lg border border-border bg-secondary/60 p-0.5">
              {INSTALL_METHODS.map(method => {
                const isSelected = method.id === activeId;
                return (
                  <TabsTrigger
                    key={method.id}
                    value={method.id}
                    className="relative h-7 rounded-md border-0 px-2.5 font-mono text-xs text-muted-foreground shadow-none transition-colors data-[state=active]:bg-transparent data-[state=active]:text-foreground data-[state=active]:shadow-none"
                  >
                    {isSelected ? (
                      <motion.span
                        layoutId="install-tab-pill"
                        transition={{type: 'spring', stiffness: 460, damping: 34}}
                        className="absolute inset-0 rounded-md border border-border bg-background shadow-xs"
                      />
                    ) : null}
                    <span className="relative z-10">{method.label}</span>
                  </TabsTrigger>
                );
              })}
            </TabsList>
            <span className="font-mono text-[11px] text-muted-foreground">{platformsCaption}</span>
          </div>

          <div className="flex min-h-[3.25rem] items-center gap-2.5 rounded-md border border-input bg-card px-3.5 py-2">
            <Terminal className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
            <code
              id="install-command"
              className="min-w-0 flex-1 overflow-x-auto font-mono text-[0.875rem] whitespace-nowrap text-foreground"
            >
              {current.command}
            </code>
            <button
              type="button"
              onClick={handleCopy}
              aria-label={copyLabel}
              className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md border border-transparent text-muted-foreground transition-colors hover:border-border hover:bg-secondary hover:text-foreground"
            >
              {copyState === 'copied' ? (
                <Check className="size-4 text-emerald-500" aria-hidden="true" />
              ) : (
                <Copy className="size-4" aria-hidden="true" />
              )}
            </button>
          </div>
        </Tabs>

        <p className="mt-2 min-h-[1.25rem] text-[0.82rem] leading-snug text-muted-foreground" role="status">
          {copyState === 'copied' ? copiedLabel : copyState === 'failed' ? copyFailedLabel : current.note[locale]}
        </p>
      </div>
    </MotionConfig>
  );
}
