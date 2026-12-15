import {createMemo, createSignal} from 'solid-js';
import {useClient} from '../../contexts/client';
import {createKeybindings, useBindingLabel} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTheme} from '../../contexts/theme';
import {useUiText} from '../../contexts/ui-language';
import {useDialogFullScreen, useDialogRows} from '../../ui/dialog/dialog-layout';
import {useUiTheme} from '../../ui/tokens/ui-theme';
import {useDialogSize, useDialogTask} from '../../ui/dialog/picker-dialog';
import {firstChordLabel, initialTab, sideListWidth, slotMode, stepTab, themeLayout, type ThemeTab} from './logic';
import {SYNTAX_OPTION, THEME_APPEARANCE_KEYS, type ThemesDialogProps} from './types';

export function useThemes(props: ThemesDialogProps) {
  const theme = useTheme();
  const {engine, color} = theme;
  const client = useClient();
  const copy = useUiText(
    {
      title: 'Theme',
      choose: 'Choose a theme',
      preview: 'Preview the terminal colors.',
      later: 'To change this later, run /theme',
      onboardingSelect: 'select · s skip (Auto)',
      onboardingBack: 'select · s skip (Auto) · Esc back',
      onboardingBackCompact: 'select · s skip · Esc back',
      auto: 'Auto',
      dark: 'Dark',
      light: 'Light',
      settingsScope: 'Scope: session override (applies to this project only).',
      shadowWarning: '⚠ Session override is active and shadows global theme settings.',
      off: 'Off',
      on: 'On',
      codeColors: 'Code colors',
      noColor: 'No color',
      colors: (count: string) => `${count} colors`,
      savedDay: 'Saved Day theme · Tab to choose Night · Esc done',
      savedNight: 'Saved Night theme · Tab to choose Day · Esc done',
      dayTheme: 'Day theme',
      nightTheme: 'Night theme',
      active: ' (active)',
      style: 'Choose the text style that looks best with your terminal',
      single: 'Single theme',
      sync: 'Sync with system',
      help: 'Single / Day / Night · ↑/↓ preview · Enter select · Esc cancel',
      compactHelp: 'select · Esc cancel',
    },
    {
      title: 'Giao diện',
      choose: 'Chọn giao diện',
      preview: 'Xem trước màu trên terminal.',
      later: 'Để đổi sau, chạy /theme',
      onboardingSelect: 'chọn · s bỏ qua (Tự động)',
      onboardingBack: 'chọn · s bỏ qua (Tự động) · Esc quay lại',
      onboardingBackCompact: 'chọn · s bỏ qua · Esc quay lại',
      auto: 'Tự động',
      dark: 'Tối',
      light: 'Sáng',
      settingsScope: 'Phạm vi: thiết lập riêng cho dự án này.',
      shadowWarning: '⚠ Thiết lập riêng của phiên đang được ưu tiên hơn giao diện mặc định.',
      off: 'Tắt',
      on: 'Bật',
      codeColors: 'Màu cú pháp',
      noColor: 'Không màu',
      colors: (count: string) => `${count} màu`,
      savedDay: 'Đã lưu giao diện ban ngày · Tab chọn ban đêm · Esc xong',
      savedNight: 'Đã lưu giao diện ban đêm · Tab chọn ban ngày · Esc xong',
      dayTheme: 'Giao diện ban ngày',
      nightTheme: 'Giao diện ban đêm',
      active: ' (đang dùng)',
      style: 'Chọn kiểu hiển thị hợp với terminal của bạn',
      single: 'Một giao diện',
      sync: 'Theo hệ thống',
      help: 'Một / Ngày / Đêm · ↑/↓ xem trước · Enter chọn · Esc hủy',
      compactHelp: 'chọn · Esc hủy',
    },
  );
  const ui = useUiTheme();
  const router = useOverlay();
  const task = useDialogTask();
  const size = useDialogSize(props);
  const terminal = useTerminalSize();
  const allocatedRows = useDialogRows();
  const fullScreen = useDialogFullScreen();
  const dialogRows = () => allocatedRows() ?? terminal().rows;
  const appearance = () => theme.appearance;
  const systemDark = engine.previewModeFor('auto') === 'dark';
  const onboarding = !!props.onOnboardingSelect;
  const [tab, setTab] = createSignal<ThemeTab>(
    onboarding ? 'single' : initialTab(appearance().syncWithSystem, systemDark),
  );
  const slotTheme = (which: ThemeTab) =>
    engine.normalizeThemeId(
      which === 'day' ? appearance().lightTheme : which === 'night' ? appearance().darkTheme : appearance().theme,
    );
  const [highlighted, setHighlighted] = createSignal(slotTheme(tab()));
  const selectTab = (next: ThemeTab) => {
    task.setMessage('');
    setTab(next);
    setHighlighted(slotTheme(next));
  };
  const moveTab = (step: 1 | -1) => {
    selectTab(stepTab(tab(), step));
  };
  createKeybindings(
    {
      Tabs: {
        'tabs:next': () => {
          moveTab(1);
        },
        'tabs:previous': () => {
          moveTab(-1);
        },
      },
    },
    {isActive: !onboarding},
  );
  const tabBinding = useBindingLabel('Tabs', 'tabs:next');
  const tabKey = () => firstChordLabel(tabBinding());
  const layout = () => themeLayout(size.width, dialogRows());
  const compact = () => layout() === 'compact';
  const tight = () => compact() && !onboarding;
  const width = () => Math.max(1, size.width - 4);
  const side = () => layout() === 'side' && !onboarding;
  const listWidth = () => (side() ? sideListWidth(width()) : width());
  const previewWidth = () => (side() ? Math.max(1, width() - listWidth() - 2) : width());
  const themes = createMemo(() =>
    engine
      .listThemes('all')
      .filter(
        item =>
          tab() === 'single' ||
          (item.id !== 'auto' && engine.previewModeFor(item.id) === slotMode(tab() as 'day' | 'night')),
      ),
  );
  const items = createMemo(() => {
    const values = themes().map(item => ({
      id: item.id,
      label: item.id === 'auto' || item.id === 'dark' || item.id === 'light' ? copy()[item.id] : item.name,
      current: item.id === slotTheme(tab()),
    }));
    return onboarding || tight() || tab() !== 'single'
      ? values
      : [
          {
            id: SYNTAX_OPTION,
            label: `${copy().codeColors} ${appearance().syntaxHighlighting ? copy().on : copy().off}`,
            labelTone: appearance().syntaxHighlighting ? ('success' as const) : ('dim' as const),
          },
          ...values,
        ];
  });
  const sessionOverrideWarning = createMemo(() => {
    if (onboarding) return '';
    if (props.scope === 'project') return copy().settingsScope;
    if (typeof client.appearanceSource !== 'function') return '';
    const shadowed = THEME_APPEARANCE_KEYS.some(key => client.appearanceSource(key) === 'workspace');
    return shadowed ? copy().shadowWarning : '';
  });
  const bannerNotice = createMemo(() => {
    if (props.onboardingNotice) return props.onboardingNotice;
    const clientNotices = typeof client.appearanceNotices === 'function' ? client.appearanceNotices().join(' ') : '';
    return [sessionOverrideWarning(), clientNotices].filter(Boolean).join(' · ');
  });
  const displayMessage = () => [task.message(), bannerNotice()].filter(Boolean).join(' · ');
  const visibleRows = () =>
    Math.min(
      size.visibleRows,
      onboarding
        ? compact()
          ? 4
          : 10
        : compact()
          ? 2
          : side()
            ? fullScreen()
              ? Math.max(10, dialogRows() - 10)
              : 10
            : fullScreen()
              ? Math.max(5, Math.floor((dialogRows() - 12) / 2))
              : 5,
    );
  const previewLines = () =>
    tight()
      ? Math.max(
          1,
          Math.min(
            4,
            dialogRows() - (5 + (tab() === 'single' ? 0 : 2) + visibleRows() + Number(Boolean(displayMessage()))),
          ),
        )
      : undefined;
  const capability = engine.colorCapability;
  const title = () =>
    tight()
      ? `${copy().title} · ${copy().codeColors} ${appearance().syntaxHighlighting ? copy().on : copy().off} · ${capability === 'none' ? copy().noColor : capability === 'truecolor' ? 'Truecolor' : copy().colors(capability)}`
      : copy().title;
  const toggleCodeColors = (announce = false) =>
    void task.run(async signal => {
      const next = !appearance().syntaxHighlighting;
      await engine.updateAppearance({syntaxHighlighting: next}, props.scope);
      if (!signal.aborted) {
        const notices = client.appearanceNotices().join(' ');
        task.setMessage(notices || (announce ? `${copy().codeColors}: ${next ? copy().on : copy().off}` : ''));
      }
    });
  const select = (item: {id: string}) =>
    void task.run(async signal => {
      if (item.id === SYNTAX_OPTION) {
        await engine.updateAppearance({syntaxHighlighting: !appearance().syntaxHighlighting}, props.scope);
        if (!signal.aborted) task.setMessage(client.appearanceNotices().join(' '));
        return;
      }
      const currentTab = tab();
      if (currentTab === 'single') await engine.setTheme(item.id, props.scope);
      else
        await engine.setSync(
          {enabled: true, [currentTab === 'day' ? 'lightTheme' : 'darkTheme']: item.id},
          props.scope,
        );
      if (!signal.aborted) {
        const notices = client.appearanceNotices();
        if (props.onOnboardingSelect) {
          props.onOnboardingSelect();
          return;
        }
        if (currentTab !== 'single') {
          const confirmation = currentTab === 'day' ? copy().savedDay : copy().savedNight;
          task.setMessage(notices.length ? `${notices.join(' ')} · ${confirmation}` : confirmation);
          return;
        }
        if (notices.length) task.setMessage(notices.join(' '));
        else router.close();
      }
    });
  const onHighlight = (item: {id: string}) => {
    if (item.id !== SYNTAX_OPTION) setHighlighted(item.id);
  };
  const onTextKey = (ch: string) => {
    if (task.busy()) return false;
    if (onboarding) {
      if (ch.toLowerCase() === 's') {
        props.onOnboardingSelect?.();
        return true;
      }
      return false;
    }
    if (ch.toLowerCase() !== 'c') return false;
    toggleCodeColors(true);
    return true;
  };
  const slotLabel = (which: 'day' | 'night') =>
    `${tab() === which ? '❯' : ' '} ${which === 'day' ? copy().dayTheme : copy().nightTheme}: ${engine.getTheme(slotTheme(which))?.name ?? slotTheme(which)}${(which === 'night') === systemDark ? copy().active : ''}`;

  return {
    color,
    ui,
    copy,
    task,
    size,
    onboarding,
    systemDark,
    dialogRows,
    tab,
    slotTheme,
    highlighted,
    tabKey,
    compact,
    tight,
    width,
    side,
    listWidth,
    previewWidth,
    items,
    displayMessage,
    visibleRows,
    previewLines,
    title,
    select,
    selectTab,
    onHighlight,
    onTextKey,
    slotLabel,
  };
}
