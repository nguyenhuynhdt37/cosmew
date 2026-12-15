/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, Match, onCleanup, Show, Switch} from 'solid-js';
import type {SkillVisibility} from '@cosmew/contracts';
import {createKeybindings} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useTheme} from '../../contexts/theme';
import {Box} from '../../ui/primitives/primitives';
import {LiveDialog, useDialogFullScreen, useDialogRows} from '../../ui/dialog/dialog-layout';
import {OpenDialogHeader, OpenDialogTabs, openDialogInset, type OpenDialogTabItem} from '../../ui/dialog/open-dialog';
import {Rule} from '../../ui/primitives/rule';
import {useDialogSize, type DialogProps} from '../../ui/dialog/picker-dialog';
import {AgentsDialog} from '../agents/main';
import {HooksDialog} from '../hooks-manager/dialog/main';
import {McpDialog} from '../mcp-manager/mcp-dialog';
import {PluginsDialog} from '../plugins/main';
import {SkillsDialog} from '../skills/main';
import {useUiText} from '../../contexts/ui-language';

export const EXTENSION_TABS = ['MCP', 'Plugins', 'Hooks', 'Skills', 'Agents'] as const;
export type ExtensionTab = (typeof EXTENSION_TABS)[number];

const HUB_TABS: readonly OpenDialogTabItem<ExtensionTab>[] = [
  {id: 'MCP', label: 'MCP', compactLabel: 'MCP'},
  {id: 'Plugins', label: 'Plugins', compactLabel: 'Plug'},
  {id: 'Hooks', label: 'Hooks', compactLabel: 'Hook'},
  {id: 'Skills', label: 'Skills', compactLabel: 'Skill'},
  {id: 'Agents', label: 'Agents', compactLabel: 'Agent'},
];

export interface ExtensionsDialogProps extends DialogProps {
  initialTab?: ExtensionTab;
  initialMcpAdd?: boolean;
  onClose?: () => void;
  onSkillChange?: (changes: Record<string, SkillVisibility>) => void;
  onFlushSkills?: () => Promise<boolean>;
  onOpenPermissions?: () => void;
}

/** Unified tabbed Extensions Hub integrating MCP, Plugins, Hooks, Skills, and Agents. */
export function ExtensionsDialog(props: ExtensionsDialogProps) {
  const theme = useTheme();
  const title = useUiText('Extensions', 'Tiện ích mở rộng');
  const skillSaveError = useUiText('Could not save skill visibility.', 'Không lưu được chế độ hiển thị kỹ năng.');
  const hubTabs = useUiText(HUB_TABS, [
    {id: 'MCP', label: 'MCP', compactLabel: 'MCP'},
    {id: 'Plugins', label: 'Plugin', compactLabel: 'Plug'},
    {id: 'Hooks', label: 'Hook', compactLabel: 'Hook'},
    {id: 'Skills', label: 'Kỹ năng', compactLabel: 'Kỹ năng'},
    {id: 'Agents', label: 'Tác nhân', compactLabel: 'Tác nhân'},
  ]);
  const overlay = useOverlay();
  const size = useDialogSize(props);
  const availableRows = useDialogRows();
  const fullScreen = useDialogFullScreen();

  const [tab, setTab] = createSignal<ExtensionTab>(props.initialTab ?? 'MCP');
  const [mcpInitialAdd, setMcpInitialAdd] = createSignal(Boolean(props.initialMcpAdd));
  const [subflowLocked, setSubflowLocked] = createSignal(false);
  const [fullscreenChild, setFullscreenChild] = createSignal(false);
  const [skillsFlushError, setSkillsFlushError] = createSignal('');
  const [pendingTab, setPendingTab] = createSignal<ExtensionTab>();
  const [headerHeight, setHeaderHeight] = createSignal(3);
  const [flushingSkills, setFlushingSkills] = createSignal(false);
  let mounted = true;
  onCleanup(() => {
    mounted = false;
  });

  const flushSkillsBeforeLeave = async (): Promise<boolean> => {
    if (tab() !== 'Skills' || !props.onFlushSkills) return true;
    if (flushingSkills()) return false;
    setFlushingSkills(true);
    try {
      return await props.onFlushSkills();
    } catch {
      return false;
    } finally {
      if (mounted) setFlushingSkills(false);
    }
  };

  const selectTab = async (next: ExtensionTab) => {
    if (flushingSkills() || next === tab() || subflowLocked() || fullscreenChild()) return;
    if (tab() === 'Skills' && props.onFlushSkills) {
      const ok = await flushSkillsBeforeLeave();
      if (!mounted) return;
      if (!ok) {
        setPendingTab(next);
        setSkillsFlushError(skillSaveError());
        return;
      }
      setPendingTab(undefined);
      setSkillsFlushError('');
    }
    if (tab() === 'MCP') setMcpInitialAdd(false);
    setSubflowLocked(false);
    setFullscreenChild(false);
    setTab(next);
  };

  const switchTab = (delta: number) => {
    const idx = EXTENSION_TABS.indexOf(tab());
    const next = EXTENSION_TABS[(idx + delta + EXTENSION_TABS.length) % EXTENSION_TABS.length]!;
    void selectTab(next);
  };

  createKeybindings(
    {
      Tabs: {
        'tabs:next': stroke => (stroke.key === 'right' ? false : void switchTab(1)),
        'tabs:previous': stroke => (stroke.key === 'left' ? false : void switchTab(-1)),
      },
    },
    {
      isActive: () => !subflowLocked() && !fullscreenChild() && !flushingSkills(),
      onKey: (input, key) => {
        if (key.eventType === 'release') return false;
        if (key.ctrl && key.tab) {
          switchTab(key.shift ? -1 : 1);
          return true;
        }
        if (key.meta && !key.ctrl && !key.super && input >= '1' && input <= '5') {
          const target = EXTENSION_TABS[Number(input) - 1];
          if (target) void selectTab(target);
          return true;
        }
        return false;
      },
    },
  );

  const inset = () => openDialogInset(size.width);
  const innerWidth = () => Math.max(12, size.width - inset() * 2);
  const inlineTabs = () => size.width >= 56;
  const innerRows = () => Math.max(1, size.visibleRows - (fullscreenChild() ? 0 : headerHeight()));
  const bg = () => theme.color('background');
  const fillViewport = () => Boolean(fullScreen() && availableRows());
  const closeHub = async () => {
    if (flushingSkills()) return;
    if (tab() === 'Skills' && props.onFlushSkills) {
      const ok = await flushSkillsBeforeLeave();
      if (!mounted) return;
      if (!ok) {
        setSkillsFlushError(skillSaveError());
        return;
      }
      setSkillsFlushError('');
    }
    if (props.onClose) props.onClose();
    else overlay.close();
  };

  const childAvailableRows = createMemo(() => {
    const rows = availableRows();
    if (!rows) return undefined;
    if (fullscreenChild()) return rows;
    return Math.max(4, rows - headerHeight());
  });

  const renderActiveChild = () => (
    <Switch>
      <Match when={tab() === 'MCP'}>
        <McpDialog
          embedded
          width={size.width}
          visibleRows={innerRows()}
          initialAdd={mcpInitialAdd()}
          onSubflowChange={setSubflowLocked}
          onFullscreenChange={setFullscreenChild}
        />
      </Match>
      <Match when={tab() === 'Plugins'}>
        <PluginsDialog
          embedded
          width={size.width}
          visibleRows={innerRows()}
          onSubflowChange={setSubflowLocked}
          onFullscreenChange={setFullscreenChild}
          onOpenMcp={() => void selectTab('MCP')}
        />
      </Match>
      <Match when={tab() === 'Hooks'}>
        <HooksDialog
          embedded
          width={size.width}
          visibleRows={innerRows()}
          onSubflowChange={setSubflowLocked}
          onFullscreenChange={setFullscreenChild}
          onOpenPermissions={props.onOpenPermissions}
          onOpenPlugins={() => void selectTab('Plugins')}
        />
      </Match>
      <Match when={tab() === 'Skills'}>
        <SkillsDialog
          embedded
          width={size.width}
          visibleRows={innerRows()}
          onChange={changes => props.onSkillChange?.(changes)}
          onFlush={props.onFlushSkills}
          onClose={props.onClose}
          saveError={skillsFlushError()}
          onClearSaveError={() => {
            setSkillsFlushError('');
            setPendingTab(undefined);
          }}
          onRetrySuccess={() => {
            const next = pendingTab();
            setSkillsFlushError('');
            setPendingTab(undefined);
            if (next) setTab(next);
          }}
          onSubflowChange={setSubflowLocked}
        />
      </Match>
      <Match when={tab() === 'Agents'}>
        <AgentsDialog
          embedded
          width={size.width}
          visibleRows={innerRows()}
          onClose={props.onClose}
          onSubflowChange={setSubflowLocked}
          onFullscreenChange={setFullscreenChild}
        />
      </Match>
    </Switch>
  );

  return (
    <Box
      flexDirection="column"
      width={size.width}
      height={fillViewport() ? availableRows() : undefined}
      maxHeight={availableRows()}
      minWidth={0}
      minHeight={0}
      overflow="hidden"
      backgroundColor={bg()}
    >
      <Show when={!fullscreenChild()}>
        <Box
          flexDirection="column"
          width="100%"
          flexShrink={0}
          paddingTop={1}
          paddingLeft={inset()}
          paddingRight={inset()}
          backgroundColor={bg()}
          onSizeChange={function () {
            setHeaderHeight(Math.max(2, this.height));
          }}
        >
          <Show
            when={inlineTabs()}
            fallback={
              <>
                <OpenDialogHeader
                  title={title()}
                  width={size.width}
                  isActive={!subflowLocked() && !flushingSkills()}
                  onClose={() => void closeHub()}
                />
                <OpenDialogTabs
                  tabs={hubTabs()}
                  selected={tab()}
                  onSelect={next => void selectTab(next)}
                  width={innerWidth()}
                  isActive={!subflowLocked() && !flushingSkills()}
                />
              </>
            }
          >
            <OpenDialogHeader
              width={size.width}
              isActive={!subflowLocked() && !flushingSkills()}
              onClose={() => void closeHub()}
              left={
                <OpenDialogTabs
                  tabs={hubTabs()}
                  selected={tab()}
                  onSelect={next => void selectTab(next)}
                  width={Math.max(16, innerWidth() - 6)}
                  isActive={!subflowLocked() && !flushingSkills()}
                />
              }
            />
          </Show>
          <Rule width={innerWidth()} color={theme.color('border')} glyph="─" />
        </Box>
      </Show>

      <Box
        flexDirection="column"
        width="100%"
        flexGrow={fillViewport() ? 1 : 0}
        flexShrink={1}
        minWidth={0}
        minHeight={0}
        overflow="hidden"
        backgroundColor={bg()}
      >
        <Show when={childAvailableRows() !== undefined} fallback={renderActiveChild()}>
          <LiveDialog rows={childAvailableRows()} fullScreen={fullScreen()}>
            {renderActiveChild()}
          </LiveDialog>
        </Show>
      </Box>
    </Box>
  );
}
