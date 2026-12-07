/** @jsxImportSource @opentui/solid */
import {createSignal, Match, Show, Switch} from 'solid-js';
import type {SkillVisibility} from '@cosmew/contracts';
import {createKeybindings} from '../../contexts/keymap';
import {useTheme} from '../../contexts/theme';
import {useOverlay} from '../../contexts/overlay';
import {Box, Rule, TextLine, useDialogFullScreen, useDialogRows} from '../../ui';
import {PanelTabs} from '../../ui/panel-tabs';
import {useDialogSize, type DialogProps} from '../../ui/picker-dialog';
import {AgentsDialog} from '../agents';
import {HooksDialog, McpDialog, PluginsDialog} from '../panels';
import {SkillsDialog} from '../skills';

export const EXTENSION_TABS = ['MCP', 'Plugins', 'Hooks', 'Skills', 'Agents'] as const;
export type ExtensionTab = (typeof EXTENSION_TABS)[number];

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

  const selectTab = async (next: ExtensionTab) => {
    if (next === tab() || subflowLocked() || fullscreenChild()) return;
    if (tab() === 'Skills' && props.onFlushSkills) {
      const ok = await props.onFlushSkills();
      if (!ok) {
        setPendingTab(next);
        setSkillsFlushError('Could not save skill visibility.');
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
    {isActive: () => !subflowLocked() && !fullscreenChild()},
  );

  const innerRows = () => Math.max(1, size.visibleRows - (fullscreenChild() ? 0 : subflowLocked() ? 2 : 3));
  const compact = () => size.width < 68;
  const compactLabels = () =>
    size.width < 48 ? {Plugins: 'Plug', Hooks: 'Hook', Skills: 'Skill', Agents: 'Agent'} : undefined;
  const bg = () => theme.color('background');
  const fillViewport = () => Boolean(fullScreen() && availableRows());
  const closeHub = () => (props.onClose ? props.onClose() : overlay.close());

  return (
    <Box
      flexDirection="column"
      width={size.width}
      height={fillViewport() ? availableRows() : undefined}
      maxHeight={availableRows()}
      minWidth={0}
      overflow="hidden"
      backgroundColor={bg()}
    >
      <Show when={!fullscreenChild()}>
        <Rule width={size.width} color={theme.color('accent')} glyph="▔" />
      </Show>
      <Box
        flexDirection="column"
        width="100%"
        flexGrow={fillViewport() ? 1 : 0}
        paddingX={fullscreenChild() ? 0 : 2}
        minWidth={0}
        minHeight={0}
        overflow="hidden"
        backgroundColor={bg()}
      >
        <Show when={!fullscreenChild()}>
          <PanelTabs
            title={size.width < 48 ? 'Ext' : 'Extensions'}
            compact={compact()}
            labels={compactLabels()}
            tabs={EXTENSION_TABS}
            selected={tab()}
            onSelect={next => void selectTab(next as ExtensionTab)}
            onClose={props.onClose ? closeHub : undefined}
            isActive={!subflowLocked()}
          />
          <Show when={!subflowLocked()}>
            <TextLine color={theme.color('foregroundMuted')}>Tab/Shift+Tab switch tabs</TextLine>
          </Show>
        </Show>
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
            <PluginsDialog embedded width={size.width} visibleRows={innerRows()} onSubflowChange={setSubflowLocked} />
          </Match>
          <Match when={tab() === 'Hooks'}>
            <HooksDialog
              embedded
              width={size.width}
              visibleRows={innerRows()}
              onSubflowChange={setSubflowLocked}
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
              onSubflowChange={setSubflowLocked}
              onFullscreenChange={setFullscreenChild}
            />
          </Match>
        </Switch>
      </Box>
    </Box>
  );
}
