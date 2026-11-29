/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, Show} from 'solid-js';
import {useClient} from '../../contexts/client';
import {createKeybindings, useBindingLabel} from '../../contexts/keymap';
import {useTerminalSize} from '../../contexts/terminal-size';
import {ThemePreviewScope, useTheme} from '../../contexts/theme';
import {useOverlay} from '../../contexts/overlay';
import {Box, Text, DiffView, ListPicker, Panel, Rule, TextLine, useUiTheme, useDialogRows} from '../../ui';
import {useDialogSize, useDialogTask, type DialogProps} from '../picker';
import {firstChordLabel, initialTab, sideListWidth, slotMode, stepTab, themeLayout, type ThemeTab} from './logic';
import {SAMPLE_DIFF, ThemePreview} from './preview';

const SYNTAX_OPTION = 'syntax-highlighting';

/** Browsing themes changes only the nested preview scope. Enter alone commits to ThemeEngine. */
export function ThemesDialog(props: DialogProps & {scope?: 'global' | 'project'; onOnboardingSelect?: () => void}) {
  const theme = useTheme();
  const {engine, color} = theme;
  const client = useClient();
  const ui = useUiTheme();
  const router = useOverlay();
  const task = useDialogTask();
  const size = useDialogSize(props);
  const terminal = useTerminalSize();
  const allocatedRows = useDialogRows();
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
  const moveTab = (step: 1 | -1) => {
    const next = stepTab(tab(), step);
    setTab(next);
    setHighlighted(slotTheme(next));
  };
  createKeybindings(
    {Tabs: {'tabs:next': () => moveTab(1), 'tabs:previous': () => moveTab(-1)}},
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
    const values = themes().map(item => ({id: item.id, label: item.name, current: item.id === slotTheme(tab())}));
    return onboarding || tab() !== 'single'
      ? values
      : [
          {
            id: SYNTAX_OPTION,
            label: `Code colors ${appearance().syntaxHighlighting ? 'On' : 'Off'}`,
            labelTone: appearance().syntaxHighlighting ? ('success' as const) : ('dim' as const),
          },
          ...values,
        ];
  });
  const visibleRows = () =>
    Math.min(
      size.visibleRows,
      onboarding ? items().length : compact() ? (dialogRows() <= 10 ? 1 : 2) : side() ? 10 : 5,
    );
  const previewLines = () =>
    tight()
      ? dialogRows() -
        (1 +
          1 +
          1 +
          (tab() === 'single' ? 0 : 2) +
          Math.min(visibleRows(), items().length) +
          2 +
          1 +
          1 +
          (task.message() ? 1 : 0))
      : undefined;
  const select = (item: {id: string}) =>
    void task.run(async signal => {
      if (item.id === SYNTAX_OPTION) {
        await engine.updateAppearance({syntaxHighlighting: !appearance().syntaxHighlighting}, props.scope);
        if (!signal.aborted) task.setMessage(client.appearanceNotices().join(' '));
        return;
      }
      if (tab() === 'single') await engine.setTheme(item.id, props.scope);
      else await engine.setSync({enabled: true, [tab() === 'day' ? 'lightTheme' : 'darkTheme']: item.id}, props.scope);
      if (!signal.aborted) {
        const notices = client.appearanceNotices();
        if (props.onOnboardingSelect) props.onOnboardingSelect();
        else if (notices.length) task.setMessage(notices.join(' '));
        else router.close();
      }
    });
  const picker = () => (
    <Show when={tab()} keyed>
      {activeTab => (
        <ListPicker
          items={items()}
          showSearch={false}
          visibleRows={visibleRows()}
          initialCursor={Math.max(
            0,
            items().findIndex(item => item.id === slotTheme(activeTab)),
          )}
          onHighlight={item => {
            if (item.id !== SYNTAX_OPTION) setHighlighted(item.id);
          }}
          hint={false}
          onSelect={select}
        />
      )}
    </Show>
  );
  const preview = () => (
    <ThemePreviewScope themeId={highlighted()}>
      {onboarding ? (
        <DiffView diff={SAMPLE_DIFF} width={Math.max(8, width())} language="javascript" />
      ) : (
        <ThemePreview width={previewWidth()} compact={compact()} maxLines={previewLines()} />
      )}
    </ThemePreviewScope>
  );
  const slotRow = (which: 'day' | 'night') => (
    <Text wrap="truncate-end" color={tab() === which ? ui.color('selected') : color('foregroundMuted')}>
      {`${tab() === which ? '❯' : ' '} ${which === 'day' ? 'Day' : 'Night'} theme: ${engine.getTheme(slotTheme(which))?.name ?? slotTheme(which)}${(which === 'night') === systemDark ? ' (active)' : ''}`}
    </Text>
  );
  return (
    <Panel width={size.width}>
      <Text bold color={ui.color('rule')}>
        {onboarding ? "Let's get started." : 'Theme'}
      </Text>
      <Show when={!tight()}>
        <Box height={1} />
        <TextLine bold>Choose the text style that looks best with your terminal</TextLine>
        <Box height={1} />
      </Show>
      <Show when={!onboarding}>
        <Text wrap="truncate-end">
          <Text color={tab() === 'single' ? ui.color('selected') : color('foregroundMuted')}>
            {tab() === 'single' ? '◉' : '○'} Single theme
          </Text>
          {'  '}
          <Text color={tab() === 'single' ? color('foregroundMuted') : ui.color('selected')}>
            {tab() === 'single' ? '○' : '◉'} Sync with system
          </Text>
        </Text>
        <Show when={tab() !== 'single'}>
          {slotRow('day')}
          {slotRow('night')}
        </Show>
        <Show when={!tight()}>
          <Box height={1} />
        </Show>
      </Show>
      <Show
        when={side()}
        fallback={
          <>
            {picker()}
            <Show when={!tight()}>
              <Box height={1} />
            </Show>
            <Show when={!tight() || dialogRows() > 10}>
              <Rule glyph="╌" color={color('foregroundMuted')} width={width()} />
            </Show>
            {preview()}
            <Show when={onboarding}>
              <Rule glyph="╌" color={color('foregroundMuted')} width={width()} />
              <TextLine
                color={color('foregroundMuted')}
              >{` Syntax highlighting: ${appearance().syntaxHighlighting ? 'on' : 'off'}`}</TextLine>
            </Show>
          </>
        }
      >
        <Box flexDirection="row" width={width()}>
          <Box flexDirection="column" width={listWidth()} flexShrink={0}>
            {picker()}
          </Box>
          <Box width={2} flexShrink={0} />
          {preview()}
        </Box>
      </Show>
      <Show when={task.message()}>
        <TextLine color={color('warning')}>{task.message()}</TextLine>
      </Show>
      <Show when={!tight()}>
        <Box height={1} />
      </Show>
      <TextLine color={color('foregroundMuted')} wrap={tight() ? 'truncate-end' : undefined}>
        {onboarding
          ? 'To change this later, run /theme'
          : tight()
            ? `${tabKey() ? `${tabKey()} · ` : ''}↑/↓ · Enter · Esc`
            : `${tabKey() ? `${tabKey()} Single / Day / Night · ` : ''}↑/↓ preview · Enter select · Esc cancel`}
      </TextLine>
      <Show when={onboarding}>
        <TextLine color={color('foregroundMuted')}>Enter to select</TextLine>
      </Show>
    </Panel>
  );
}
