import {useCallback, useEffect, useState} from 'react';
import {AnimatePresence, motion} from 'motion/react';
import {SkipForward} from 'lucide-react';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {PUBLIC_CONTRACT_VERSION, type Locale} from '@/lib/site-config';
import {TRANSLATIONS} from '@/lib/i18n';
import {CosmewLogo} from './CosmewLogo';

interface BootIntroOverlayProps {
  locale: Locale;
  open: boolean;
  onComplete: () => void;
}

export function BootIntroOverlay({locale, open, onComplete}: BootIntroOverlayProps) {
  const t = TRANSLATIONS[locale];
  const [phase, setPhase] = useState<'boot' | 'split'>('boot');

  const finish = useCallback(() => {
    try {
      sessionStorage.setItem('cosmew-intro-seen', '1');
    } catch {
      // Ignore storage errors in restricted contexts.
    }
    document.documentElement.dataset.introComplete = '1';
    onComplete();
  }, [onComplete]);

  useEffect(() => {
    if (!open) return;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduced) {
      finish();
      return;
    }

    setPhase('boot');
    const splitTimer = window.setTimeout(() => setPhase('split'), 850);
    const doneTimer = window.setTimeout(finish, 1300);

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') finish();
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      window.clearTimeout(splitTimer);
      window.clearTimeout(doneTimer);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, finish]);

  return (
    <AnimatePresence>
      {open ? (
        <div
          data-boot-overlay
          className="fixed inset-0 z-50 overflow-hidden"
          role="dialog"
          aria-modal="true"
          aria-label={t.intro.eyebrow}
        >
          <motion.div
            initial={{y: '0%'}}
            animate={{y: phase === 'split' ? '-104%' : '0%'}}
            transition={{duration: 0.45, ease: [0.22, 1, 0.36, 1]}}
            className="absolute inset-x-0 top-0 h-[50.5%] border-b border-white/10 bg-[#0a0b0e]"
          />

          <motion.div
            initial={{y: '0%'}}
            animate={{y: phase === 'split' ? '104%' : '0%'}}
            transition={{duration: 0.45, ease: [0.22, 1, 0.36, 1]}}
            className="absolute inset-x-0 bottom-0 h-[50.5%] border-t border-white/10 bg-[#0a0b0e]"
          />

          <motion.div
            initial={{opacity: 1, scale: 1}}
            animate={{opacity: phase === 'split' ? 0 : 1, scale: phase === 'split' ? 0.97 : 1}}
            transition={{duration: 0.2, ease: 'easeOut'}}
            className="relative z-10 flex h-full w-full flex-col items-center justify-center px-6 text-[#f3f4f6]"
          >
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={finish}
              className="absolute top-6 right-6 rounded-full border-white/15 bg-white/5 px-4 font-mono text-xs text-neutral-300 shadow-none hover:border-[#d77757] hover:bg-white/10 hover:text-white"
            >
              <span>{t.intro.skipLabel}</span>
              <SkipForward className="size-3.5" />
            </Button>

            <div className="relative z-10 flex w-full max-w-lg flex-col items-center rounded-2xl border border-white/10 bg-[#111318] p-7 text-center shadow-none">
              <div className="mb-5 flex size-18 items-center justify-center rounded-2xl border border-white/10 bg-[#171a21]">
                <CosmewLogo className="size-11 text-[#d77757]" />
              </div>

              <div className="mb-2 flex items-center gap-3">
                <span className="font-display text-2xl font-bold tracking-tight text-white sm:text-3xl">Cosmew</span>
                <Badge
                  variant="outline"
                  className="rounded-full border-white/15 bg-[#171a21] px-3 font-mono text-[11px] text-[#d77757]"
                >
                  v{PUBLIC_CONTRACT_VERSION}
                </Badge>
              </div>

              <p className="mb-1 font-mono text-[11px] tracking-[0.14em] text-[#d77757]">{t.intro.eyebrow}</p>
              <p className="mb-5 text-xs text-neutral-400">{t.intro.subtitle}</p>

              <div className="mb-5 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                <motion.div
                  initial={{scaleX: 0}}
                  animate={{scaleX: 1}}
                  transition={{duration: 0.78, ease: [0.22, 1, 0.36, 1]}}
                  className="h-full w-full origin-left rounded-full bg-[#d77757]"
                />
              </div>

              <div className="w-full rounded-xl border border-white/10 bg-[#0a0b0e] p-4 text-left font-mono text-[11.5px] leading-relaxed text-neutral-300">
                {t.intro.logs.map((line, index) => (
                  <motion.div
                    key={line}
                    initial={{opacity: 0, y: 4}}
                    animate={{opacity: 1, y: 0}}
                    transition={{duration: 0.22, delay: 0.06 + index * 0.14}}
                    className="truncate"
                  >
                    {line}
                  </motion.div>
                ))}
              </div>
            </div>
          </motion.div>
        </div>
      ) : null}
    </AnimatePresence>
  );
}
