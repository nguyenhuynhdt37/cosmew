/** @jsxImportSource @opentui/solid */
import {For, Show} from 'solid-js';
import {taskIcon, taskShellLabel} from '../../background-tasks/tasks';
import {editorName} from '../logic';
import {useBindingLabel} from '../../../contexts/keymap';
import {useTheme} from '../../../contexts/theme';
import {useTranslateText} from '../../../contexts/ui-language';
import {useTerminalSize} from '../../../contexts/terminal-size';
import {Box, Text} from '../../../ui/primitives/primitives';
import {KeyHint} from '../../../ui/input/key-hint';
import {safeText, truncateText} from '../../../ui/primitives/text-line';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import type {ComposerController} from '../use-composer';

export function ComposerSlotBar(props: {
  controller: ComposerController;
  outerWidth: number;
  compactExit: boolean;
  slot: string;
  multiline: number;
  multilineLabel: string;
}) {
  const ui = useUiTheme();
  const tr = useTranslateText();
  const editorKey = useBindingLabel('Chat', 'chat:externalEditor');
  return (
    <Show when={!props.compactExit && !props.controller.items.length && (props.slot || props.multiline > 1)}>
      <Box width={props.outerWidth} paddingX={2} justifyContent={props.slot ? 'flex-end' : 'flex-start'} minWidth={0}>
        <Show
          when={props.slot}
          fallback={
            <Text wrap="truncate-end" color={ui.color('dim')}>
              {props.multilineLabel}
              <Show when={editorKey() !== 'unbound' && props.outerWidth >= 56}>
                {' · '}
                <KeyHint keys={editorKey().split('/')[0]!} label={`${tr('edit in', 'sửa bằng')} ${editorName()}`} />
              </Show>
            </Text>
          }
        >
          <Show
            when={!props.controller.exitKey && props.controller.pasteDeletedHint && !props.controller.slotNotice}
            fallback={
              <Text wrap="truncate-end" color={ui.color('dim')}>
                {props.slot}
              </Text>
            }
          >
            <KeyHint keys="ctrl+y" label={tr('to paste deleted text', 'để dán đoạn đã xóa')} />
          </Show>
        </Show>
      </Box>
    </Show>
  );
}

export function ComposerImageAttachments(props: {
  controller: ComposerController;
  outerWidth: number;
  compactExit: boolean;
}) {
  const ui = useUiTheme();
  const tr = useTranslateText();
  return (
    <Show when={!props.compactExit && props.controller.images.length > 0}>
      <Box paddingLeft={2} gap={1} width={props.outerWidth} flexWrap="wrap">
        <For each={props.controller.images}>
          {(image, index) => (
            <Text inverse={props.controller.selectedImage === index()} color={ui.color('dim')}>
              {image.label}
            </Text>
          )}
        </For>
        <Text color={ui.color('dim')}>{tr('← select · delete remove', '← chọn · Delete để xóa')}</Text>
      </Box>
    </Show>
  );
}

export function ComposerTaskList(props: {controller: ComposerController; outerWidth: number; compactExit: boolean}) {
  const terminal = useTerminalSize();
  const manageKey = useBindingLabel('Chat', 'history:next');
  const theme = useTheme();
  const ui = useUiTheme();
  const tr = useTranslateText();
  const taskRows = () => ((terminal().rows ?? 24) < 24 ? 1 : 3);
  const taskStart = () =>
    Math.max(0, props.controller.tasks.findIndex(task => task.id === props.controller.selectedTask) - taskRows() + 1);
  return (
    <Show when={!props.compactExit && !props.controller.shortcuts && props.controller.tasks.length > 0}>
      <Box flexDirection="column" width={props.outerWidth} paddingLeft={2} minWidth={0}>
        <Text wrap="truncate-end" color={ui.color('dim')}>
          {tr(`Tasks · ${manageKey()} to manage`, `Tác vụ · ${manageKey()} để quản lý`)}
        </Text>
        <For each={props.controller.tasks.slice(taskStart(), taskStart() + taskRows())}>
          {(task, index) => (
            <Text
              wrap="truncate-end"
              inverse={task.id === props.controller.selectedTask}
              color={theme.color('foreground')}
            >
              {`${task.id === props.controller.selectedTask ? '❯' : '·'} ${taskIcon(task)} ${
                task.kind === 'shell'
                  ? taskShellLabel(task, taskStart() + index() + 1)
                  : truncateText(safeText(task.description).replace(/\s+/g, ' '), 54)
              }`}
            </Text>
          )}
        </For>
        <Show when={props.controller.tasks.length > taskRows()}>
          <Text wrap="truncate-end" dimColor>
            {tr(
              `${props.controller.tasks.length} tasks · ←/→ select after ↓`,
              `${props.controller.tasks.length} tác vụ · ↓ rồi ←/→ để chọn`,
            )}
          </Text>
        </Show>
      </Box>
    </Show>
  );
}
