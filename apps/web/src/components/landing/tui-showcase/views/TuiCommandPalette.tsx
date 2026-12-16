import {Command as CommandIcon, History, Search, Shield, SplitSquareHorizontal, Terminal} from 'lucide-react';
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
import type {TuiSceneId} from '@/lib/cosmew-theme';
import type {Locale} from '@/lib/site-config';
import {TUI_SLASH_COMMANDS} from '@/lib/tui-scenarios';

interface TuiCommandPaletteProps {
  locale: Locale;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRunCommand: (command: string) => void;
  onSelectScene: (scene: TuiSceneId) => void;
  onCycleMode: () => void;
  onToggleDiff: () => void;
}

export function TuiCommandPalette({
  locale,
  open,
  onOpenChange,
  onRunCommand,
  onSelectScene,
  onCycleMode,
  onToggleDiff,
}: TuiCommandPaletteProps) {
  const isVi = locale === 'vi';

  const runAndClose = (fn: () => void) => {
    onOpenChange(false);
    fn();
  };

  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title={isVi ? 'Bảng lệnh Cosmew' : 'Cosmew Command Palette'}
      description={
        isVi ? 'Tìm và chạy nhanh lệnh slash hoặc chế độ TUI.' : 'Search and run slash commands or TUI overlays.'
      }
    >
      <CommandInput
        placeholder={isVi ? 'Tìm lệnh (/search, /sandbox, Ctrl+R)...' : 'Type a command (/search, /sandbox, Ctrl+R)...'}
      />
      <CommandList>
        <CommandEmpty>{isVi ? 'Không tìm thấy lệnh phù hợp.' : 'No matching commands.'}</CommandEmpty>

        <CommandGroup heading={isVi ? 'Thao tác nhanh' : 'Quick actions'}>
          <CommandItem onSelect={() => runAndClose(() => onSelectScene('search'))}>
            <Search className="size-4 text-primary" />
            <span>{isVi ? 'Mở cấu hình Web Search (/search)' : 'Configure Web Search (/search)'}</span>
            <CommandShortcut>/search</CommandShortcut>
          </CommandItem>
          <CommandItem onSelect={() => runAndClose(() => onSelectScene('history'))}>
            <History className="size-4 text-primary" />
            <span>{isVi ? 'Tìm lịch sử lời nhắc (Ctrl+R)' : 'Search prompt history (Ctrl+R)'}</span>
            <CommandShortcut>Ctrl+R</CommandShortcut>
          </CommandItem>
          <CommandItem onSelect={() => runAndClose(onCycleMode)}>
            <Shield className="size-4 text-primary" />
            <span>
              {isVi
                ? 'Xoay chế độ quyền (default / acceptEdits / plan)'
                : 'Cycle permission mode (default / acceptEdits / plan)'}
            </span>
            <CommandShortcut>Shift+Tab</CommandShortcut>
          </CommandItem>
          <CommandItem onSelect={() => runAndClose(onToggleDiff)}>
            <SplitSquareHorizontal className="size-4 text-primary" />
            <span>{isVi ? 'Bật / tắt khung Diff bên phải' : 'Toggle side Diff panel'}</span>
            <CommandShortcut>/diff</CommandShortcut>
          </CommandItem>
        </CommandGroup>

        <CommandSeparator />

        <CommandGroup heading={isVi ? 'Lệnh Slash TUI' : 'Slash commands'}>
          {TUI_SLASH_COMMANDS.map(item => (
            <CommandItem
              key={item.cmd}
              value={`${item.cmd} ${item.summary[locale]}`}
              onSelect={() => runAndClose(() => onRunCommand(item.requiresArg ? `${item.cmd} ` : item.cmd))}
            >
              {item.cmd === '/search' ? (
                <Search className="size-3.5 text-muted-foreground" />
              ) : item.cmd === '/sandbox' || item.cmd === '/permissions' ? (
                <Shield className="size-3.5 text-muted-foreground" />
              ) : item.cmd === '/help' ? (
                <CommandIcon className="size-3.5 text-muted-foreground" />
              ) : (
                <Terminal className="size-3.5 text-muted-foreground" />
              )}
              <span className="font-mono font-medium">{item.cmd}</span>
              <span className="ml-2 truncate text-xs text-muted-foreground">{item.summary[locale]}</span>
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}
