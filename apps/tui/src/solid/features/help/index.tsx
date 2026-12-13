/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, For, onCleanup, Show, type JSX} from 'solid-js';
import {useClient} from '../../contexts/client';
import {createKeybindings} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTheme} from '../../contexts/theme';
import {useUiLanguage} from '../../contexts/ui-language';
import {
  Box,
  DialogBody,
  DialogFrame,
  InspectorActions,
  KeyHint,
  ListPicker,
  LiveDialog,
  MasterDetailPane,
  PillBar,
  Text,
  TextLine,
  canSplitMasterDetail,
  useDialogBodyRows,
  useDialogFullScreen,
  useDialogRows,
  useMasterDetailFocus,
  wrapText,
  type ActionPill,
  type InspectorActionItem,
} from '../../ui';
import {PanelTabs} from '../../ui/panel-tabs';
import {useDialogRefresh, useDialogSize, type DialogProps} from '../picker';
import {keymapStore} from '../../../core/hooks/keymap/store';
import {helpVietnamese, vietnameseCommandDescriptions, vietnameseCommandTitles} from '../../../core/features/help/copy';
import {
  commandRows,
  customCommandRows,
  groupedCommandRows,
  HELP_INTRO,
  HELP_MORE,
  shortcutRows,
  type HelpCommandRow,
} from '../../../core/features/help/logic';

export {
  commandRows,
  groupedCommandRows,
  customCommandRows,
  shortcutRows,
  HELP_SHORTCUT_COLUMNS,
} from '../../../core/features/help/logic';
export const helpItems = commandRows;

export interface HelpDialogProps extends DialogProps {
  onCommand?: (command: string) => void;
  onSelectDraft?: (draft: string) => void;
}

const TABS = ['General', 'Commands', 'Custom commands'] as const;

function HelpListBody(props: {
  maxVisibleRows: number;
  fullScreen?: boolean;
  children: (rows: () => number) => JSX.Element;
}) {
  const available = useDialogBodyRows();
  const rows = () =>
    Math.max(
      1,
      props.fullScreen
        ? available() < 14
          ? Math.max(1, available() - 4)
          : Math.max(1, available() - 7)
        : Math.min(
            props.maxVisibleRows,
            available() < 14 ? Math.max(1, available() - 4) : Math.max(1, available() - 7),
          ),
    );
  return (
    <Box flexDirection="column" maxHeight={available()} overflow="hidden">
      {props.children(rows)}
    </Box>
  );
}

export function HelpDialog(props: HelpDialogProps) {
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

  const [tab, setTab] = createSignal<(typeof TABS)[number]>('General');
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

  const selectTab = (next: (typeof TABS)[number]) => {
    setMessage('');
    setHighlightedId(null);
    setTab(next);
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
    selectTab(TABS[(TABS.indexOf(tab()) + step + TABS.length) % TABS.length]!);
  };
  createKeybindings(
    {Tabs: {'tabs:next': () => turn(1), 'tabs:previous': () => turn(-1)}},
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

  const renderCommandPane = (
    items: readonly (HelpCommandRow & {labelTone: 'command' | 'thinking'; keywords?: string})[],
    placeholder: string,
  ) => (
    <MasterDetailPane
      width={Math.max(20, size.width - 2)}
      rows={dialogRows()}
      minSplitWidth={88}
      masterRatio={0.52}
      masterMin={46}
      arrowFocus={false}
      focus={focus}
      actions={commandActions()}
      master={(_masterWidth, isSplit) => (
        <HelpListBody maxVisibleRows={size.visibleRows} fullScreen={fullScreen()}>
          {rows => (
            <ListPicker
              items={items.map(item => ({
                ...item,
                description: isSplit ? undefined : item.description,
                keywords: `${item.keywords ?? ''} ${item.label} ${item.description} ${item.group}`.trim(),
              }))}
              filterable
              showSearch
              placeholder={placeholder}
              visibleRows={rows()}
              isActive={!isSplit || !focus.detailFocused()}
              hint={false}
              onHighlight={item => {
                setMessage('');
                setHighlightedId(item.id);
              }}
              onSelect={select}
            />
          )}
        </HelpListBody>
      )}
      detail={detailWidth => {
        const cmd = highlightedCommand();
        if (!cmd) {
          return (
            <TextLine color={theme.color('foregroundMuted')}>
              {copy('Select a command to inspect or execute.')}
            </TextLine>
          );
        }
        return (
          <Box flexDirection="column" width={detailWidth} minWidth={0}>
            <Text bold color={theme.color('accent')} wrap="truncate-end">
              {cmd.label}
            </Text>
            <TextLine color={theme.color('foregroundMuted')}>
              {`${copy('Category')}: ${cmd.group}${cmd.arguments ? ` · ${copy('Args')}: ${copy(cmd.arguments)}` : ''}`}
            </TextLine>
            <Box marginTop={1} flexDirection="column" minWidth={0}>
              <For each={wrapText(cmd.description || copy('No description.'), Math.max(16, detailWidth - 2))}>
                {line => <TextLine>{line}</TextLine>}
              </For>
            </Box>
            <InspectorActions
              actions={commandActions()}
              focused={focus.detailFocused()}
              cursor={focus.actionCursor()}
              onInvoke={idx => focus.invokeAction(idx)}
              arrowHint={false}
            />
          </Box>
        );
      }}
    />
  );

  return (
    <LiveDialog rows={dialogRows()}>
      <DialogFrame
        width={size.width}
        ruleGlyph="▔"
        header={{title: copy('Help')}}
        subject={
          <PanelTabs
            compact={size.width < 52}
            tabs={TABS.map(copy)}
            selected={copy(tab())}
            isActive={!focus.detailFocused()}
            onClose={size.width >= 56 ? () => router.close() : undefined}
            onSelect={value => {
              const selected = TABS.find(id => copy(id) === value);
              if (selected) selectTab(selected);
            }}
          />
        }
        body={
          <Show
            when={tab() === 'General'}
            fallback={
              <Show
                when={tab() === 'Commands'}
                fallback={
                  <Show
                    when={customCommands().length}
                    fallback={
                      <TextLine color={theme.color('foregroundMuted')}>
                        {copy('No custom commands found. Add skills under .cosmew/skills/ or ~/.cosmew/skills/.')}
                      </TextLine>
                    }
                  >
                    {renderCommandPane(customCommands(), copy('Filter custom commands…'))}
                  </Show>
                }
              >
                {renderCommandPane(builtInCommands(), copy('Filter commands…'))}
              </Show>
            }
          >
            <DialogBody arrowKeys>
              <TextLine>
                {vietnamese()
                  ? 'Cosmew hiểu kho mã, sửa tệp khi được bạn cho phép và chạy lệnh ngay trong terminal.'
                  : HELP_INTRO}
              </TextLine>
              <TextLine color={theme.color('foregroundMuted')}>
                {vietnamese()
                  ? 'Chế độ hiển thị: toàn màn hình (mặc định) hoặc cuộn trực tiếp trong terminal. Đổi bằng /view, /inline, /fullscreen hoặc Alt+V.'
                  : 'Display modes: Fullscreen workspace (default) or Inline native terminal scrollback — switch anytime with /view, /inline, /fullscreen, or Alt+V.'}
              </TextLine>
              <Show when={fullScreen() && size.width >= 92}>
                <Box marginTop={1}>
                  <PillBar items={quickJumpPills()} />
                </Box>
              </Show>
              <Box height={1} />
              <TextLine bold>{copy('Shortcuts')}</TextLine>
              <For each={shortcuts()}>{row => <TextLine>{row}</TextLine>}</For>
              <Box height={1} />
              <TextLine>{vietnamese() ? 'Xem thêm tài liệu Cosmew trong kho mã (docs/).' : HELP_MORE}</TextLine>
            </DialogBody>
          </Show>
        }
        footer={
          <>
            <Show when={message()}>
              <TextLine wrap="truncate-end" color={theme.color('warning')}>
                {message()}
              </TextLine>
            </Show>
            <KeyHint keys="" label={footerHint()} />
          </>
        }
      />
    </LiveDialog>
  );
}
