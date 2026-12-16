/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import {ThemePreviewScope} from '../../contexts/theme';
import {Box, Text} from '../../ui/primitives/primitives';
import {DiffView} from '../../ui/content/diff';
import {DialogBody, DialogFrame, LiveDialog} from '../../ui/dialog/dialog-layout';
import {KeyHint} from '../../ui/input/key-hint';
import {ListPicker} from '../../ui/input/list-picker';
import {Panel} from '../../ui/layout/panel';
import {Rule} from '../../ui/primitives/rule';
import {TextLine} from '../../ui/primitives/text-line';
import {SAMPLE_DIFF, ThemePreview} from './preview';
import type {ThemesDialogProps} from './types';
import {useThemes} from './use-themes';

/** Duyệt theme chỉ thay đổi phạm vi xem trước lồng bên trong. Chỉ Enter mới ghi nhận vào ThemeEngine. */
export function ThemesDialog(props: ThemesDialogProps) {
  const vm = useThemes(props);

  const picker = () => (
    <Show when={vm.tab()} keyed>
      {activeTab => (
        <ListPicker
          items={vm.items()}
          showSearch={false}
          visibleRows={vm.visibleRows()}
          initialCursor={Math.max(
            0,
            vm.items().findIndex(item => item.id === vm.slotTheme(activeTab)),
          )}
          onHighlight={vm.onHighlight}
          onTextKey={vm.onTextKey}
          hint={false}
          onCancel={props.onOnboardingBack}
          onSelect={vm.select}
        />
      )}
    </Show>
  );

  const preview = () => (
    <ThemePreviewScope themeId={vm.highlighted()}>
      {vm.onboarding ? (
        <DiffView
          diff={SAMPLE_DIFF}
          width={Math.max(8, vm.width())}
          language="javascript"
          offset={vm.compact() ? 1 : 0}
          viewportRows={vm.compact() ? 2 : undefined}
        />
      ) : (
        <ThemePreview width={vm.previewWidth()} compact={vm.compact()} maxLines={vm.previewLines()} />
      )}
    </ThemePreviewScope>
  );

  const slotRow = (which: 'day' | 'night') => (
    <Box
      onMouseDown={() => {
        if (!vm.onboarding && !vm.task.busy()) vm.selectTab(which);
      }}
    >
      <Text wrap="truncate-end" color={vm.tab() === which ? vm.ui.color('selected') : vm.color('foregroundMuted')}>
        {vm.slotLabel(which)}
      </Text>
    </Box>
  );

  if (vm.onboarding)
    return (
      <LiveDialog rows={vm.dialogRows()}>
        <DialogFrame
          width={vm.size.width}
          header={{title: vm.copy().choose, subtitle: props.onboardingStep}}
          subject={
            <>
              <TextLine>{vm.copy().preview}</TextLine>
              {picker()}
            </>
          }
          body={<DialogBody active={false}>{preview()}</DialogBody>}
          footer={
            <>
              <Show when={vm.displayMessage()}>
                <TextLine color={vm.color('warning')}>{vm.displayMessage()}</TextLine>
              </Show>
              <KeyHint keys="" label={vm.copy().later} />
              <KeyHint
                keys="Enter"
                label={
                  props.onOnboardingBack
                    ? vm.compact()
                      ? vm.copy().onboardingBackCompact
                      : vm.copy().onboardingBack
                    : vm.copy().onboardingSelect
                }
                essential
              />
            </>
          }
        />
      </LiveDialog>
    );

  return (
    <LiveDialog rows={vm.dialogRows()}>
      <Panel width={vm.size.width} title={vm.title()}>
        <Show when={!vm.compact()}>
          <Box height={1} />
          <TextLine bold>{vm.copy().style}</TextLine>
          <Box height={1} />
        </Show>
        <Box flexDirection="row">
          <Box
            onMouseDown={() => {
              if (!vm.task.busy()) vm.selectTab('single');
            }}
          >
            <Text color={vm.tab() === 'single' ? vm.ui.color('selected') : vm.color('foregroundMuted')}>
              {vm.tab() === 'single' ? '◉' : '○'} {vm.copy().single}
            </Text>
          </Box>
          <Text>{'  '}</Text>
          <Box
            onMouseDown={() => {
              if (!vm.task.busy()) vm.selectTab(vm.systemDark ? 'night' : 'day');
            }}
          >
            <Text color={vm.tab() === 'single' ? vm.color('foregroundMuted') : vm.ui.color('selected')}>
              {vm.tab() === 'single' ? '○' : '◉'} {vm.copy().sync}
            </Text>
          </Box>
        </Box>
        <Show when={vm.tab() !== 'single'}>
          {slotRow('day')}
          {slotRow('night')}
        </Show>
        <Show when={!vm.tight()}>
          <Box height={1} />
        </Show>
        <Show
          when={vm.side()}
          fallback={
            <>
              {picker()}
              <Show when={!vm.compact()}>
                <Box height={1} />
              </Show>
              <Show when={!vm.compact()}>
                <Rule glyph="╌" color={vm.color('foregroundMuted')} width={vm.width()} />
              </Show>
              {preview()}
            </>
          }
        >
          <Box flexDirection="row" width={vm.width()}>
            <Box flexDirection="column" width={vm.listWidth()} flexShrink={0}>
              {picker()}
            </Box>
            <Box width={2} flexShrink={0} />
            {preview()}
          </Box>
        </Show>
        <Show when={vm.displayMessage()}>
          <TextLine color={vm.color('warning')}>{vm.displayMessage()}</TextLine>
        </Show>
        <Show when={!vm.tight()}>
          <Box height={1} />
        </Show>
        <Show when={vm.tight()} fallback={<KeyHint keys={vm.tabKey()} label={vm.copy().help} />}>
          <KeyHint keys="Enter" label={`${vm.copy().compactHelp}${vm.tabKey() ? ` · ${vm.tabKey()} ↑/↓` : ''}`} />
        </Show>
      </Panel>
    </LiveDialog>
  );
}
