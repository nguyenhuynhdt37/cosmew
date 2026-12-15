import {createMemo, createSignal, onCleanup} from 'solid-js';
import {createKeybindings} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useTheme} from '../../contexts/theme';
import {useUiText} from '../../contexts/ui-language';
import {useDialogFullScreen, useDialogRows} from '../../ui/dialog/dialog-layout';
import {openDialogInset} from '../../ui/dialog/open-dialog';
import {useDialogSize} from '../../ui/dialog/picker-dialog';
import {EXTENSION_TABS, HUB_TABS, HUB_TABS_VI, type ExtensionTab, type ExtensionsDialogProps} from './types';

export function useExtensions(props: ExtensionsDialogProps) {
  const theme = useTheme();
  const title = useUiText('Extensions', 'Tiện ích mở rộng');
  const skillSaveError = useUiText('Could not save skill visibility.', 'Không lưu được chế độ hiển thị kỹ năng.');
  const hubTabs = useUiText(HUB_TABS, HUB_TABS_VI);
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
        'tabs:next': stroke => {
          if (stroke.key === 'right') return false;
          switchTab(1);
        },
        'tabs:previous': stroke => {
          if (stroke.key === 'left') return false;
          switchTab(-1);
        },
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
  const borderColor = () => theme.color('border');
  const fillViewport = () => Boolean(fullScreen() && availableRows());
  const headerActive = () => !subflowLocked() && !flushingSkills();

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

  const clearSkillsSaveError = () => {
    setSkillsFlushError('');
    setPendingTab(undefined);
  };

  const retrySkillsSuccess = () => {
    const next = pendingTab();
    setSkillsFlushError('');
    setPendingTab(undefined);
    if (next) setTab(next);
  };

  return {
    title,
    hubTabs,
    size,
    availableRows,
    fullScreen,
    tab,
    mcpInitialAdd,
    fullscreenChild,
    skillsFlushError,
    headerActive,
    inset,
    innerWidth,
    inlineTabs,
    innerRows,
    bg,
    borderColor,
    fillViewport,
    childAvailableRows,
    setSubflowLocked,
    setFullscreenChild,
    setHeaderHeight,
    selectTab,
    closeHub,
    clearSkillsSaveError,
    retrySkillsSuccess,
  };
}
