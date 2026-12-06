import {BookOpen, Copy, Globe, KeyRound, Languages, Moon, Play, ShieldCheck, Sun, Terminal} from 'lucide-react';
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from '@/components/ui/command';
import {TRANSLATIONS} from '@/lib/i18n';
import {withBase, type Locale} from '@/lib/site-config';

interface CommandPaletteModalProps {
  locale: Locale;
  basePath: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  otherLocaleHref: string;
  isLight: boolean;
  onToggleTheme: () => void;
  onReplayIntro: () => void;
  onCopyCommand: (cmd: string) => void;
}

export function CommandPaletteModal({
  locale,
  basePath,
  open,
  onOpenChange,
  otherLocaleHref,
  isLight,
  onToggleTheme,
  onReplayIntro,
  onCopyCommand,
}: CommandPaletteModalProps) {
  const t = TRANSLATIONS[locale];
  const prefix = locale === 'vi' ? '/vi/docs' : '/docs';

  const docLinks = [
    {
      label: locale === 'vi' ? 'Cài đặt & Khởi chạy' : 'Getting Started',
      href: withBase(`${prefix}/getting-started/`, basePath),
      icon: BookOpen,
    },
    {
      label: locale === 'vi' ? 'Lệnh & Phím tắt TUI' : 'Commands & Shortcuts',
      href: withBase(`${prefix}/commands-and-shortcuts/`, basePath),
      icon: Terminal,
    },
    {
      label: locale === 'vi' ? 'Model, Provider & Keyring' : 'Models, Providers & Keyring',
      href: withBase(`${prefix}/providers-and-auth/`, basePath),
      icon: KeyRound,
    },
    {
      label: locale === 'vi' ? 'Phân quyền & Sandbox OS' : 'Permissions & OS Sandbox',
      href: withBase(`${prefix}/permissions-and-sandbox/`, basePath),
      icon: ShieldCheck,
    },
    {
      label: locale === 'vi' ? 'MCP & Subagents' : 'MCP Manager & Subagents',
      href: withBase(`${prefix}/mcp-and-subagents/`, basePath),
      icon: Globe,
    },
    {
      label: locale === 'vi' ? 'CLI Tự động, Cập nhật & Deploy' : 'Headless CLI, Updates & Deploy',
      href: withBase(`${prefix}/cli-and-automation/`, basePath),
      icon: Terminal,
    },
  ];

  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t.commandPalette.title}
      description={t.commandPalette.placeholder}
      className="rounded-2xl border border-border bg-popover shadow-[0_12px_32px_-12px_rgba(0,0,0,0.22)]"
    >
      <CommandInput placeholder={t.commandPalette.placeholder} className="font-mono text-base sm:text-xs" />
      <CommandList className="p-2">
        <CommandEmpty className="py-8 text-center font-mono text-xs text-muted-foreground">
          {t.commandPalette.empty}
        </CommandEmpty>

        <CommandGroup heading={t.commandPalette.docsGroup}>
          {docLinks.map(item => {
            const Icon = item.icon;
            return (
              <CommandItem
                key={item.href}
                onSelect={() => {
                  onOpenChange(false);
                  window.location.href = item.href;
                }}
                className="cursor-pointer rounded-xl px-3 py-2.5"
              >
                <Icon className="size-4 text-primary" />
                <span>{item.label}</span>
              </CommandItem>
            );
          })}
        </CommandGroup>

        <CommandSeparator className="my-2" />

        <CommandGroup heading={t.commandPalette.actionsGroup}>
          <CommandItem
            onSelect={() => {
              onOpenChange(false);
              onCopyCommand('npm install -g cosmew');
            }}
            className="cursor-pointer rounded-xl px-3 py-2.5"
          >
            <Copy className="size-4 text-muted-foreground" />
            <span>{t.commandPalette.copyNpm}</span>
            <CommandShortcut>npm</CommandShortcut>
          </CommandItem>

          <CommandItem
            onSelect={() => {
              onOpenChange(false);
              onCopyCommand('bun add -g cosmew');
            }}
            className="cursor-pointer rounded-xl px-3 py-2.5"
          >
            <Copy className="size-4 text-primary" />
            <span>{t.commandPalette.copyBun}</span>
            <CommandShortcut>bun</CommandShortcut>
          </CommandItem>

          <CommandItem
            onSelect={() => {
              onOpenChange(false);
              onReplayIntro();
            }}
            className="cursor-pointer rounded-xl px-3 py-2.5"
          >
            <Play className="size-4 text-primary" />
            <span>{t.commandPalette.replayIntro}</span>
          </CommandItem>

          <CommandItem
            onSelect={() => {
              onToggleTheme();
              onOpenChange(false);
            }}
            className="cursor-pointer rounded-xl px-3 py-2.5"
          >
            {isLight ? <Moon className="size-4" /> : <Sun className="size-4" />}
            <span>{t.commandPalette.toggleTheme}</span>
          </CommandItem>

          <CommandItem
            onSelect={() => {
              onOpenChange(false);
              window.location.href = otherLocaleHref;
            }}
            className="cursor-pointer rounded-xl px-3 py-2.5"
          >
            <Languages className="size-4" />
            <span>{t.commandPalette.switchLanguage}</span>
          </CommandItem>
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}
