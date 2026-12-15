import {createMemo, createSignal, onCleanup} from 'solid-js';
import {useClient} from '../../contexts/client';
import {createKeybindings} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTheme} from '../../contexts/theme';
import {useUiLanguage} from '../../contexts/ui-language';
import {keymapStore} from '../../keymap/store';
import {useDialogFullScreen, useDialogRows} from '../../ui/dialog/dialog-layout';
import {useDialogRefresh, useDialogSize} from '../../ui/dialog/picker-dialog';
import type {ActionPill} from '../../ui/layout/action-bar';
import {canSplitMasterDetail, useMasterDetailFocus, type InspectorActionItem} from '../../ui/layout/master-detail';
import {helpVietnamese, vietnameseCommandDescriptions, vietnameseCommandTitles} from './copy';
import {customCommandRows, groupedCommandRows, shortcutRows, type HelpCommandRow} from './logic';
import {HELP_TABS, type HelpDialogProps, type HelpTab} from './types';

export function useHelp(props: HelpDialogProps) {
  const router = useOverlay();
  const client = useClient();
  const theme = useTheme();
  const {language} = useUiLanguage();
  const vietnamese = () => language() === 'vi';
  const copy = (text: string) => (vietnamese() ? helpVietnamese(text) : text);
  const terminal = useTerminalSize();
  const allocatedRows = useDialogRows();
  const fullScreen = useDialogFullScreen();
  const dialogRows = () => allocatedRows() ?? terminal().rows;
  const size = useDialogSize(props);
  const {revision} = useDialogRefresh();
  const [keymapRevision, refreshKeymap] = createSignal(0);
  onCleanup(keymapStore.subscribe(() => refreshKeymap(value => value + 1)));

  const [vim, setVim] = createSignal(typeof client.editorMode === 'function' ? client.editorMode() === 'vim' : false);
  if (typeof client.subscribeEditorMode === 'function') {
    onCleanup(client.subscribeEditorMode(() => setVim(client.editorMode() === 'vim')));
  }

  const efforts = createMemo(() => {
    revision();
    return Boolean(client.status().activeModel?.reasoningEfforts?.length);
  });

  const shortcuts = createMemo(() => {
    keymapRevision();
    return shortcutRows(size.width, undefined, {efforts: efforts(), vim: vim(), language: language()});
  });

  const [tab, setTab] = createSignal<HelpTab>('General');
  const [message, setMessage] = createSignal('');
  const [highlightedId, setHighlightedId] = createSignal<string | null>(null);

  const builtInCommands = createMemo(() =>
    groupedCommandRows().map(item => ({
      ...item,
      description: vietnamese() ? (vietnameseCommandDescriptions[item.id] ?? item.description) : item.description,
      group: copy(item.group),
      labelTone: 'command' as const,
      ...(item.arguments === 'required' || vietnamese()
        ? {
            keywords: `${item.label} ${item.description} ${item.group}${item.arguments === 'required' ? ' args' : ''}${vietnamese() && vietnameseCommandTitles[item.id] ? ` ${vietnameseCommandTitles[item.id]}` : ''}`,
          }
        : {}),
    })),
  );
  const customCommands = createMemo(() =>
    customCommandRows(client.skills().skills).map(item => ({
      ...item,
      group: copy(item.group),
      labelTone: 'thinking' as const,
    })),
  );

  const select = (item: Pick<HelpCommandRow, 'id' | 'arguments'>) => {
    if (item.arguments === 'required') {
      const draft = item.id.startsWith('/') ? `${item.id} ` : `/${item.id} `;
      if (props.onSelectDraft) {
        router.close();
        props.onSelectDraft(draft);
        return;
      }
      setMessage(
        vietnamese()
          ? `${item.id} cần tham số. Đóng Trợ giúp rồi nhập ${draft}<value>.`
          : `${item.id} requires arguments — close Help and type ${draft}<value>.`,
      );
      return;
    }
    if (props.onCommand) {
      router.close();
      props.onCommand(item.id);
    }
  };

  const activeCommandRows = createMemo(() =>
    tab() === 'Commands' ? builtInCommands() : tab() === 'Custom commands' ? customCommands() : [],
  );
  const highlightedCommand = createMemo(() => {
    const list = activeCommandRows();
    if (!list.length) return undefined;
    const id = highlightedId();
    return (id ? list.find(c => c.id === id) : undefined) ?? list[0];
  });
  const canCommandSplit = () =>
    tab() !== 'General' &&
    activeCommandRows().length > 0 &&
    canSplitMasterDetail(Math.max(20, size.width - 2), dialogRows(), 88, 18);

  const commandActions = createMemo<InspectorActionItem[]>(() => {
    const cmd = highlightedCommand();
    if (!cmd) return [];
    return [
      {
        id: 'run',
        label:
          cmd.arguments === 'required'
            ? `${vietnamese() ? 'Chèn lệnh' : 'Insert draft'} ${cmd.id}…`
            : `${vietnamese() ? 'Chạy' : 'Run'} ${cmd.id}`,
        tone: 'accent',
        hint: 'Enter',
        onTrigger: () => select(cmd),
      },
    ];
  });

  const focus = useMasterDetailFocus({
    enabled: canCommandSplit,
    actions: commandActions,
  });

  const selectTab = (next: HelpTab) => {
    setMessage('');
    setHighlightedId(null);
    setTab(next);
  };

  const selectTabByLabel = (value: string) => {
    const selected = HELP_TABS.find(id => copy(id) === value);
    if (selected) selectTab(selected);
  };

  const quickJumpPills = createMemo<ActionPill[]>(() => {
    const items: ActionPill[] = [
      {
        id: 'tab-commands',
        label: copy('Commands'),
        tone: 'accent',
        onTrigger: () => selectTab('Commands'),
      },
      {
        id: 'tab-custom-commands',
        label: copy('Custom commands'),
        tone: 'accent',
        onTrigger: () => selectTab('Custom commands'),
      },
    ];
    if (props.onCommand) {
      for (const command of ['/model', '/view', '/permissions', '/sandbox', '/mcp'] as const) {
        items.push({
          id: `cmd-${command}`,
          label: command,
          tone: 'command',
          onTrigger: () => {
            router.close();
            props.onCommand?.(command);
          },
        });
      }
    }
    return items;
  });

  const turn = (step: 1 | -1) => {
    selectTab(HELP_TABS[(HELP_TABS.indexOf(tab()) + step + HELP_TABS.length) % HELP_TABS.length]!);
  };

  createKeybindings(
    {
      Tabs: {
        'tabs:next': () => {
          turn(1);
        },
        'tabs:previous': () => {
          turn(-1);
        },
      },
    },
    {isActive: () => !focus.detailFocused()},
  );

  const footerHint = () =>
    copy(
      tab() === 'General'
        ? '↑/↓/PgUp/PgDn scroll · ←/→ tabs · Esc close'
        : canCommandSplit() && focus.detailFocused()
          ? '↑/↓ action · Enter apply · Alt+←/Esc back to list'
          : 'Type to filter · ↑/↓ move · Enter run · ←/→ tabs · Esc close',
    );

  const handleHighlight = (id: string) => {
    setMessage('');
    setHighlightedId(id);
  };

  return {
    router,
    theme,
    size,
    dialogRows,
    fullScreen,
    vietnamese,
    copy,
    shortcuts,
    tab,
    message,
    builtInCommands,
    customCommands,
    highlightedCommand,
    commandActions,
    focus,
    quickJumpPills,
    footerHint,
    select,
    selectTabByLabel,
    handleHighlight,
  };
}
