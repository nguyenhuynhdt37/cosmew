/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, For, onCleanup, Show, type JSX} from 'solid-js';
import {useClient} from '../../contexts/client';
import {createKeybindings} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTheme} from '../../contexts/theme';
import {
  Box,
  DialogBody,
  DialogFrame,
  KeyHint,
  ListPicker,
  LiveDialog,
  TextLine,
  useDialogBodyRows,
  useDialogRows,
} from '../../ui';
import {PanelTabs} from '../../ui/panel-tabs';
import {useDialogRefresh, useDialogSize, type DialogProps} from '../picker';
import {keymapStore} from '../../../core/hooks/keymap/store';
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

function HelpListBody(props: {maxVisibleRows: number; children: (rows: () => number) => JSX.Element}) {
  const available = useDialogBodyRows();
  const rows = () =>
    Math.max(
      1,
      Math.min(props.maxVisibleRows, available() < 14 ? Math.max(1, available() - 4) : Math.max(1, available() - 7)),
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
  const terminal = useTerminalSize();
  const allocatedRows = useDialogRows();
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
    return shortcutRows(size.width, undefined, {efforts: efforts(), vim: vim()});
  });

  const [tab, setTab] = createSignal<(typeof TABS)[number]>('General');
  const [message, setMessage] = createSignal('');

  const selectTab = (next: (typeof TABS)[number]) => {
    setMessage('');
    setTab(next);
  };
  const turn = (step: 1 | -1) => {
    selectTab(TABS[(TABS.indexOf(tab()) + step + TABS.length) % TABS.length]!);
  };
  createKeybindings({Tabs: {'tabs:next': () => turn(1), 'tabs:previous': () => turn(-1)}});

  const builtInCommands = createMemo(() =>
    groupedCommandRows().map(item => ({
      ...item,
      labelTone: 'command' as const,
      ...(item.arguments === 'required' ? {keywords: `${item.label} ${item.description} ${item.group} args`} : {}),
    })),
  );
  const customCommands = createMemo(() =>
    customCommandRows(client.skills().skills).map(item => ({
      ...item,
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
      setMessage(`${item.id} requires arguments — close Help and type ${draft}<value>.`);
      return;
    }
    if (props.onCommand) {
      router.close();
      props.onCommand(item.id);
    }
  };

  const footerHint = () =>
    tab() === 'General'
      ? '↑/↓/PgUp/PgDn scroll · ←/→ tabs · Esc close'
      : 'Type to filter · ↑/↓ move · Enter run · ←/→ tabs · Esc close';

  return (
    <LiveDialog rows={dialogRows()}>
      <DialogFrame
        width={size.width}
        ruleGlyph="▔"
        header={{title: 'Help'}}
        subject={
          <PanelTabs
            compact={size.width < 52}
            tabs={TABS}
            selected={tab()}
            onSelect={value => selectTab(value as (typeof TABS)[number])}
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
                        No custom commands found. Add skills under .cosmew/skills/ or ~/.cosmew/skills/.
                      </TextLine>
                    }
                  >
                    <HelpListBody maxVisibleRows={size.visibleRows}>
                      {rows => (
                        <ListPicker
                          items={customCommands()}
                          filterable
                          showSearch
                          placeholder="Filter custom commands…"
                          visibleRows={rows()}
                          hint={false}
                          onHighlight={() => setMessage('')}
                          onSelect={select}
                        />
                      )}
                    </HelpListBody>
                  </Show>
                }
              >
                <HelpListBody maxVisibleRows={size.visibleRows}>
                  {rows => (
                    <ListPicker
                      items={builtInCommands()}
                      filterable
                      showSearch
                      placeholder="Filter commands…"
                      visibleRows={rows()}
                      hint={false}
                      onHighlight={() => setMessage('')}
                      onSelect={select}
                    />
                  )}
                </HelpListBody>
              </Show>
            }
          >
            <DialogBody arrowKeys>
              <TextLine>{HELP_INTRO}</TextLine>
              <Box height={1} />
              <TextLine bold>Shortcuts</TextLine>
              <For each={shortcuts()}>{row => <TextLine>{row}</TextLine>}</For>
              <Box height={1} />
              <TextLine>{HELP_MORE}</TextLine>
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
