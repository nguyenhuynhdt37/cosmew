import {useCallback, useEffect, useRef, useState} from 'react';
import {MotionConfig, motion} from 'motion/react';
import {
  ArrowRight,
  ArrowUpRight,
  Blocks,
  Check,
  Copy,
  Cpu,
  Database,
  KeyRound,
  Moon,
  Play,
  Search,
  ShieldCheck,
  Sun,
  Terminal,
} from 'lucide-react';
import {GitHubLogoIcon} from '@radix-ui/react-icons';
import {Toaster, toast} from 'sonner';
import {Accordion, AccordionContent, AccordionItem, AccordionTrigger} from '@/components/ui/accordion';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import {Tabs, TabsContent, TabsList, TabsTrigger} from '@/components/ui/tabs';
import {Tooltip, TooltipContent, TooltipProvider, TooltipTrigger} from '@/components/ui/tooltip';
import {Marquee} from '@/components/ui/marquee';
import {NumberTicker} from '@/components/ui/number-ticker';
import {BootIntroOverlay} from './BootIntroOverlay';
import {CommandPaletteModal} from './CommandPaletteModal';
import {CosmewLogo} from './CosmewLogo';
import {GlobalGlobeCard} from './GlobalGlobeCard';
import {TaskFlowThreeSection} from './TaskFlowThreeSection';
import {TuiShowcaseSection} from './TuiShowcaseSection';
import {TRANSLATIONS, type FeatureCell} from '@/lib/i18n';
import {GITHUB_REPO_URL, INSTALL_METHODS, withBase, type Locale} from '@/lib/site-config';

interface CosmewLandingAppProps {
  locale: Locale;
  basePath: string;
  homePath: string;
  otherLocaleHref: string;
  docsEntryPath: string;
  providersDocPath: string;
  sandboxDocPath: string;
  cliDocPath: string;
}

const ECOSYSTEM_ITEMS = [
  'OpenAI Responses',
  'Anthropic Messages',
  'Google Gemini',
  'Amazon Bedrock',
  'Google Vertex AI',
  'Azure OpenAI',
  'DeepSeek Reasoning',
  'OpenRouter',
  'Local Ollama',
  'MCP Registry + OAuth',
  'OS Keyring Vault',
  'Seatbelt & Bubblewrap',
];

const FEATURE_ICONS = {
  key: KeyRound,
  shield: ShieldCheck,
  cpu: Cpu,
  blocks: Blocks,
  database: Database,
  terminal: Terminal,
} as const;

const ARCHITECTURE_DOC_SLUGS: Record<string, string> = {
  '01': 'providers-and-auth/',
  '02': 'permissions-and-sandbox/',
  '03': 'mcp-and-subagents/',
  '04': 'mcp-and-subagents/',
  '05': 'commands-and-shortcuts/',
  '06': 'cli-and-automation/',
};

const ARCHITECTURE_ICON_SLUGS: Record<FeatureCell['icon'], string> = {
  key: 'providers-and-auth/',
  shield: 'permissions-and-sandbox/',
  cpu: 'mcp-and-subagents/',
  blocks: 'mcp-and-subagents/',
  database: 'commands-and-shortcuts/',
  terminal: 'cli-and-automation/',
};

function getArchitectureDocHref(cell: FeatureCell, locale: Locale, basePath: string): string {
  const slug = ARCHITECTURE_DOC_SLUGS[cell.code] ?? ARCHITECTURE_ICON_SLUGS[cell.icon] ?? 'getting-started/';
  const prefix = locale === 'vi' ? '/vi/docs' : '/docs';
  return withBase(`${prefix}/${slug}`, basePath);
}

export function CosmewLandingApp({
  locale,
  basePath,
  homePath,
  otherLocaleHref,
  docsEntryPath,
  providersDocPath,
  sandboxDocPath,
  cliDocPath,
}: CosmewLandingAppProps) {
  const t = TRANSLATIONS[locale];
  const [introOpen, setIntroOpen] = useState(false);
  const [isLight, setIsLight] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [installTab, setInstallTab] = useState(INSTALL_METHODS[0]!.id);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setIsLight(document.documentElement.dataset.theme === 'light');

    let introSeen = false;
    try {
      introSeen = window.localStorage.getItem('cosmew-intro-seen') === '1';
    } catch {
      introSeen = true;
    }
    const prefersReducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    if (!prefersReducedMotion && !introSeen) {
      delete document.documentElement.dataset.introComplete;
      setIntroOpen(true);
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setCmdOpen(prev => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  const toggleTheme = () => {
    const next = isLight ? 'dark' : 'light';
    document.documentElement.dataset.theme = next;
    setIsLight(next === 'light');
    try {
      localStorage.setItem('starlight-theme', next);
    } catch {
      // Ignore storage errors in restricted environments.
    }
  };

  const handleIntroComplete = useCallback(() => {
    try {
      window.localStorage.setItem('cosmew-intro-seen', '1');
    } catch {
      // Ignore storage errors in restricted environments.
    }
    document.documentElement.dataset.introComplete = '1';
    setIntroOpen(false);
  }, []);

  const replayIntro = () => {
    delete document.documentElement.dataset.introComplete;
    setIntroOpen(true);
  };

  const handleCopyCommand = async (command: string) => {
    try {
      await navigator.clipboard.writeText(command);
    } catch {
      const helper = document.createElement('textarea');
      helper.value = command;
      helper.setAttribute('readonly', '');
      helper.style.position = 'fixed';
      helper.style.opacity = '0';
      document.body.appendChild(helper);
      helper.select();
      document.execCommand('copy');
      helper.remove();
    }
    setCopied(true);
    toast.success(t.hero.copiedToast);
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = setTimeout(() => {
      copyTimerRef.current = null;
      setCopied(false);
    }, 1800);
  };

  return (
    <MotionConfig reducedMotion="user">
      <TooltipProvider>
        <Toaster position="bottom-right" theme={isLight ? 'light' : 'dark'} />

        <BootIntroOverlay locale={locale} open={introOpen} onComplete={handleIntroComplete} />

        <CommandPaletteModal
          locale={locale}
          basePath={basePath}
          open={cmdOpen}
          onOpenChange={setCmdOpen}
          otherLocaleHref={otherLocaleHref}
          isLight={isLight}
          onToggleTheme={toggleTheme}
          onReplayIntro={replayIntro}
          onCopyCommand={cmd => void handleCopyCommand(cmd)}
        />

        {/* Floating Rounded Pill Header */}
        <div id="top" className="sticky top-4 z-40 px-4 sm:px-6 lg:px-8">
          <header className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-4 rounded-full border border-border bg-background/88 px-4 shadow-none backdrop-blur-md sm:px-5">
            <a
              href={homePath}
              className="inline-flex items-center gap-2.5 font-display text-[15.5px] font-bold tracking-tight text-foreground"
            >
              <CosmewLogo className="size-6 shrink-0 text-primary" />
              <span>Cosmew</span>
            </a>

            <nav
              className="hidden items-center gap-6 font-mono text-xs text-muted-foreground lg:flex"
              aria-label="Primary"
            >
              <a href={docsEntryPath} className="transition-colors hover:text-foreground">
                {t.nav.docs}
              </a>
              <a href="#guardrails" className="transition-colors hover:text-foreground">
                {t.nav.security}
              </a>
              <a href="#global" className="transition-colors hover:text-foreground">
                {t.nav.distribution}
              </a>
              <a href="#workflow" className="transition-colors hover:text-foreground">
                {t.nav.shortcuts}
              </a>
              <a
                href={GITHUB_REPO_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 transition-colors hover:text-foreground"
              >
                <span>{t.nav.github}</span>
                <ArrowUpRight className="size-3.5" />
              </a>
            </nav>

            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                onClick={() => setCmdOpen(true)}
                aria-label={t.nav.searchTrigger}
                className="rounded-full border-border bg-card font-mono text-xs text-muted-foreground shadow-none sm:w-auto sm:gap-1.5 sm:px-3"
              >
                <Search className="size-3.5" />
                <span className="hidden sm:inline">{t.nav.searchTrigger}</span>
                <kbd className="ml-1 hidden rounded-full border border-border px-1.5 py-0.5 text-[10px] sm:inline">
                  ⌘K
                </kbd>
              </Button>

              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon-sm"
                    onClick={replayIntro}
                    aria-label={locale === 'vi' ? 'Phát lại màn Boot Intro' : 'Replay Boot Intro animation'}
                    className="rounded-full font-mono text-xs shadow-none sm:w-auto sm:gap-1.5 sm:px-3"
                  >
                    <Play className="size-3 text-primary" />
                    <span className="hidden sm:inline">{t.intro.replayLabel}</span>
                  </Button>
                </TooltipTrigger>
                <TooltipContent className="rounded-xl font-mono text-xs">{t.intro.eyebrow}</TooltipContent>
              </Tooltip>

              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="outline"
                    size="sm"
                    asChild
                    className="rounded-full px-3 font-mono text-xs shadow-none"
                  >
                    <a href={otherLocaleHref} aria-label={t.nav.langSwitchLabel}>
                      {locale === 'en' ? 'VI' : 'EN'}
                    </a>
                  </Button>
                </TooltipTrigger>
                <TooltipContent className="rounded-xl font-mono text-xs">{t.nav.langSwitchLabel}</TooltipContent>
              </Tooltip>

              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon-sm"
                    onClick={toggleTheme}
                    aria-label={t.nav.themeToggleLabel}
                    className="rounded-full shadow-none"
                  >
                    {isLight ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
                  </Button>
                </TooltipTrigger>
                <TooltipContent className="rounded-xl font-mono text-xs">{t.nav.themeToggleLabel}</TooltipContent>
              </Tooltip>
            </div>
          </header>
        </div>

        <main id="main-content" tabIndex={-1} className="pb-12 outline-none">
          {/* Hero Section */}
          <section className="cosmew-hero-surface pt-12 pb-12 sm:pt-16 sm:pb-16">
            <div className="mx-auto max-w-7xl px-6 sm:px-10 lg:px-12">
              <motion.div
                initial={{opacity: 0, y: 12}}
                animate={{opacity: 1, y: 0}}
                transition={{duration: 0.4, ease: [0.22, 1, 0.36, 1]}}
                className="max-w-4xl"
              >
                <Badge
                  variant="outline"
                  className="mb-6 gap-2 rounded-full border-border bg-card px-3.5 py-1 font-mono text-[11px] tracking-wider text-primary shadow-none"
                >
                  <span className="size-1.5 rounded-full bg-primary" />
                  <span>{t.hero.statusTag}</span>
                </Badge>

                <h1 className="mb-6 font-display text-4xl leading-[1.08] font-semibold tracking-[-0.03em] text-foreground sm:text-5xl lg:text-[3.75rem]">
                  {t.hero.titlePrefix} <span className="text-primary">{t.hero.titleHighlight}</span>
                </h1>

                <p className="mb-8 max-w-3xl text-base leading-relaxed text-muted-foreground sm:text-lg">
                  {t.hero.subtitle}
                </p>

                <div className="mb-9 flex flex-wrap items-center gap-3.5">
                  <Button
                    asChild
                    size="lg"
                    className="h-11 rounded-full px-6 font-mono text-xs font-semibold shadow-none"
                  >
                    <a href={docsEntryPath}>
                      <span>{t.hero.primaryCta}</span>
                      <ArrowRight className="size-4" />
                    </a>
                  </Button>

                  <Button
                    variant="outline"
                    size="lg"
                    asChild
                    className="h-11 rounded-full bg-card px-6 font-mono text-xs shadow-none"
                  >
                    <a href={GITHUB_REPO_URL} target="_blank" rel="noopener noreferrer">
                      <GitHubLogoIcon className="size-4" />
                      <span>{t.hero.secondaryCta}</span>
                      <ArrowUpRight className="size-3.5" />
                    </a>
                  </Button>
                </div>

                <Card className="max-w-4xl gap-0 rounded-2xl border border-border bg-card p-3 shadow-none sm:p-4">
                  <Tabs
                    value={installTab}
                    onValueChange={v => setInstallTab(v as (typeof INSTALL_METHODS)[number]['id'])}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 px-2 pb-3">
                      <span className="inline-flex items-center gap-2 font-mono text-[11px] tracking-wider text-muted-foreground">
                        <Terminal className="size-3.5 text-primary" />
                        <span>{t.hero.installHeading}</span>
                      </span>
                      <TabsList className="h-auto gap-1 rounded-full bg-secondary p-1">
                        {INSTALL_METHODS.map(method => (
                          <TabsTrigger
                            key={method.id}
                            value={method.id}
                            className="rounded-full px-3.5 py-1 font-mono text-xs text-muted-foreground shadow-none data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-none"
                          >
                            {method.label}
                          </TabsTrigger>
                        ))}
                      </TabsList>
                    </div>

                    {INSTALL_METHODS.map(method => (
                      <TabsContent key={method.id} value={method.id} className="mt-0">
                        <div className="flex items-center gap-3 rounded-xl border border-border bg-background px-4 py-3.5 font-mono text-xs sm:text-sm">
                          <span className="shrink-0 text-primary select-none">$</span>
                          <code className="flex-1 overflow-x-auto whitespace-nowrap text-foreground">
                            {method.command}
                          </code>
                          <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            onClick={() => void handleCopyCommand(method.command)}
                            className="shrink-0 rounded-full px-3.5 py-1 font-mono text-xs shadow-none"
                          >
                            {copied ? <Check className="size-3.5 text-emerald-500" /> : <Copy className="size-3.5" />}
                            <span>{copied ? t.hero.copiedLabel : t.hero.copyLabel}</span>
                          </Button>
                        </div>
                        <p className="px-2 pt-3 pb-1 text-xs text-muted-foreground">{method.note[locale]}</p>
                      </TabsContent>
                    ))}
                  </Tabs>
                </Card>
              </motion.div>

              {/* Numeric Metrics Cards */}
              <div className="mt-10 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {t.hero.numericStats.map(stat => (
                  <Card
                    key={stat.label}
                    className="gap-0 rounded-2xl border border-border bg-card p-5 shadow-none sm:p-6"
                  >
                    <span className="font-mono text-[11px] font-medium tracking-widest text-muted-foreground">
                      {stat.label}
                    </span>
                    <div className="mt-2 font-display text-3xl font-bold tracking-tight text-foreground">
                      <span>{stat.prefix ?? ''}</span>
                      <NumberTicker
                        value={stat.value}
                        startValue={Math.max(1, Math.floor(stat.value * 0.75))}
                        className="font-display text-3xl font-bold text-foreground"
                      />
                      <span>{stat.suffix ?? ''}</span>
                    </div>
                    <p className="mt-1.5 text-xs text-muted-foreground">{stat.caption}</p>
                  </Card>
                ))}
              </div>

              {/* Live TUI Showcase */}
              <div id="tui-demo" className="mt-8">
                <TuiShowcaseSection locale={locale} />
              </div>

              {/* Marquee Ribbon */}
              <div className="mt-8 overflow-hidden [mask-image:linear-gradient(to_right,transparent,black_6%,black_94%,transparent)]">
                <Marquee pauseOnHover className="[--duration:34s] [--gap:1rem]">
                  {ECOSYSTEM_ITEMS.map(item => (
                    <Badge
                      key={item}
                      variant="outline"
                      className="rounded-full border-border bg-card px-4 py-1.5 font-mono text-xs text-muted-foreground shadow-none"
                    >
                      {item}
                    </Badge>
                  ))}
                </Marquee>
              </div>
            </div>
          </section>

          {/* Architecture Grid */}
          <section id="architecture" className="mx-auto max-w-7xl px-6 py-16 sm:px-10 sm:py-20 lg:px-12">
            <div className="mb-10 max-w-3xl">
              <p className="mb-3 font-mono text-[11.5px] font-semibold tracking-[0.12em] text-primary uppercase">
                {t.architecture.eyebrow}
              </p>
              <h2 className="mb-3 font-display text-3xl font-bold tracking-tight text-foreground sm:text-4xl">
                {t.architecture.heading}
              </h2>
              <p className="text-[15.5px] leading-relaxed text-muted-foreground">{t.architecture.lead}</p>
            </div>

            <div className="grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3">
              {t.architecture.cells.map(cell => {
                const IconComp = FEATURE_ICONS[cell.icon];
                return (
                  <Card
                    key={cell.code}
                    className="flex h-full flex-col justify-between gap-4 rounded-2xl border border-border bg-card p-6 shadow-none transition-colors hover:border-primary/40 sm:p-7"
                  >
                    <div>
                      <div className="mb-5 flex items-center justify-between gap-3">
                        <div className="rounded-xl border border-border bg-secondary p-2.5 text-primary">
                          <IconComp className="size-4" />
                        </div>
                        <span className="font-mono text-[11px] tracking-wider text-muted-foreground">
                          {cell.code} · {cell.tag}
                        </span>
                      </div>
                      <h3 className="mb-2.5 font-display text-lg font-semibold text-foreground">{cell.title}</h3>
                      <p className="text-sm leading-relaxed text-muted-foreground">
                        {cell.description} {cell.detail}
                      </p>
                    </div>

                    <div className="pt-2">
                      <a
                        href={getArchitectureDocHref(cell, locale, basePath)}
                        className="inline-flex items-center gap-1.5 font-mono text-xs font-medium text-primary hover:underline"
                      >
                        <span>{locale === 'vi' ? 'Xem tài liệu' : 'Read docs'}</span>
                        <ArrowRight className="size-3.5" />
                      </a>
                    </div>
                  </Card>
                );
              })}
            </div>
          </section>

          {/* Long-Task 3D Lifecycle + ToolDispatcher Pipeline */}
          <section id="guardrails" className="mx-auto max-w-7xl px-6 py-16 sm:px-10 sm:py-20 lg:px-12">
            <div className="mb-10 max-w-3xl">
              <p className="mb-3 font-mono text-[11.5px] font-semibold tracking-[0.12em] text-primary uppercase">
                {t.securitySection.eyebrow}
              </p>
              <h2 className="mb-3 font-display text-3xl font-bold tracking-tight text-foreground sm:text-4xl">
                {t.securitySection.heading}
              </h2>
              <p className="text-[15.5px] leading-relaxed text-muted-foreground">{t.securitySection.lead}</p>
            </div>
            <TaskFlowThreeSection locale={locale} />
          </section>

          {/* Global Distribution + 3D Cobe Globe */}
          <section id="global" className="mx-auto max-w-7xl px-6 py-16 sm:px-10 sm:py-20 lg:px-12">
            <GlobalGlobeCard locale={locale} />
          </section>

          {/* Workflow Cards */}
          <section id="workflow" className="mx-auto max-w-7xl px-6 py-16 sm:px-10 sm:py-20 lg:px-12">
            <div className="mb-10 max-w-3xl">
              <p className="mb-3 font-mono text-[11.5px] font-semibold tracking-[0.12em] text-primary uppercase">
                {t.workflowSection.eyebrow}
              </p>
              <h2 className="mb-3 font-display text-3xl font-bold tracking-tight text-foreground sm:text-4xl">
                {t.workflowSection.heading}
              </h2>
              <p className="text-[15.5px] leading-relaxed text-muted-foreground">{t.workflowSection.lead}</p>
            </div>

            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              <Card className="gap-0 rounded-2xl border border-border bg-card p-6 shadow-none sm:p-8">
                <h3 className="mb-5 font-mono text-xs font-semibold tracking-wider text-primary uppercase">
                  {t.workflowSection.commandsTitle}
                </h3>
                <ul className="divide-y divide-border">
                  {t.workflowSection.commands.map(row => (
                    <li
                      key={row.keys}
                      className="grid grid-cols-1 gap-1.5 py-3.5 text-xs sm:grid-cols-[200px_1fr] sm:gap-4"
                    >
                      <span className="font-mono font-semibold text-foreground">{row.keys}</span>
                      <span className="text-muted-foreground">{row.action}</span>
                    </li>
                  ))}
                </ul>
              </Card>

              <Card className="gap-0 rounded-2xl border border-border bg-card p-6 shadow-none sm:p-8">
                <h3 className="mb-5 font-mono text-xs font-semibold tracking-wider text-primary uppercase">
                  {t.workflowSection.shortcutsTitle}
                </h3>
                <ul className="divide-y divide-border">
                  {t.workflowSection.shortcuts.map(row => (
                    <li
                      key={row.keys}
                      className="grid grid-cols-1 gap-1.5 py-3.5 text-xs sm:grid-cols-[200px_1fr] sm:gap-4"
                    >
                      <span className="font-mono font-semibold text-foreground">{row.keys}</span>
                      <span className="text-muted-foreground">{row.action}</span>
                    </li>
                  ))}
                </ul>
              </Card>
            </div>
          </section>

          {/* Engineering FAQ Accordion */}
          <section id="faq" className="mx-auto max-w-5xl px-6 py-16 sm:px-10 sm:py-20">
            <div className="mb-10 text-center">
              <p className="mb-3 font-mono text-[11.5px] font-semibold tracking-[0.12em] text-primary uppercase">
                {t.faq.eyebrow}
              </p>
              <h2 className="mb-3 font-display text-3xl font-bold tracking-tight text-foreground sm:text-4xl">
                {t.faq.heading}
              </h2>
              <p className="mx-auto max-w-2xl text-[15px] text-muted-foreground">{t.faq.lead}</p>
            </div>

            <Accordion type="single" collapsible className="space-y-3">
              {t.faq.items.map(item => (
                <AccordionItem
                  key={item.id}
                  value={item.id}
                  className="rounded-2xl border border-border bg-card px-6 py-1 shadow-none"
                >
                  <AccordionTrigger className="py-5 text-left font-display text-base font-semibold text-foreground hover:no-underline">
                    {item.question}
                  </AccordionTrigger>
                  <AccordionContent className="pb-5 text-sm leading-relaxed text-muted-foreground">
                    {item.answer}
                  </AccordionContent>
                </AccordionItem>
              ))}
            </Accordion>
          </section>

          {/* CTA Banner */}
          <section className="mx-auto max-w-7xl px-6 py-14 sm:px-10 sm:py-16 lg:px-12">
            <Card className="cosmew-hero-surface flex flex-row flex-wrap items-center justify-between gap-6 rounded-2xl border border-border bg-card p-7 shadow-none sm:p-10">
              <div>
                <p className="mb-3 font-mono text-[11.5px] font-semibold tracking-[0.12em] text-primary uppercase">
                  {t.ctaBanner.eyebrow}
                </p>
                <h2 className="mb-3 max-w-2xl font-display text-2xl font-bold tracking-tight text-foreground sm:text-4xl">
                  {t.ctaBanner.heading}
                </h2>
                <p className="max-w-2xl text-[15px] text-muted-foreground">{t.ctaBanner.lead}</p>
                <p className="mt-3 font-mono text-xs text-muted-foreground">{t.ctaBanner.deployNote}</p>
              </div>

              <Button asChild size="lg" className="h-11 rounded-full px-6 font-mono text-xs font-semibold shadow-none">
                <a href={docsEntryPath}>
                  <span>{t.ctaBanner.docsButton}</span>
                  <ArrowRight className="size-4" />
                </a>
              </Button>
            </Card>
          </section>

          <footer className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 border-t border-border px-6 py-8 font-mono text-xs text-muted-foreground sm:px-10 lg:px-12">
            <span>{t.footer.builtWith}</span>
            <div className="flex flex-wrap gap-6">
              <a href={docsEntryPath} className="hover:text-primary">
                {t.footer.docsLink}
              </a>
              <a href={providersDocPath} className="hover:text-primary">
                {t.footer.providersLink}
              </a>
              <a href={sandboxDocPath} className="hover:text-primary">
                {t.footer.sandboxLink}
              </a>
              <a href={cliDocPath} className="hover:text-primary">
                {t.footer.cliLink}
              </a>
            </div>
          </footer>
        </main>
      </TooltipProvider>
    </MotionConfig>
  );
}
