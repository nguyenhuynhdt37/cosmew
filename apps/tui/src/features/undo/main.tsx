/** @jsxImportSource @opentui/solid */
import {For, Show} from 'solid-js';
import {DialogBody, DialogFrame} from '../../ui/dialog/dialog-layout';
import {OptionList} from '../../ui/input/option-list';
import {ClickableFooterBar} from '../../ui/layout/action-bar';
import {TextLine, safeText} from '../../ui/primitives/text-line';
import type {UndoDialogProps} from './types';
import {useUndo} from './use-undo';

export type {UndoDialogProps} from './types';

export function UndoDialog(props: UndoDialogProps) {
  const vm = useUndo(props);

  return (
    <DialogFrame
      width={vm.size.width}
      accent={vm.ui.color('rule')}
      header={{title: vm.tr('Undo last message', 'Hoàn tác tin nhắn cuối')}}
      subject={
        <Show when={vm.preview()} keyed>
          {current => <TextLine bold>{vm.question(current)}</TextLine>}
        </Show>
      }
      body={
        <Show
          when={vm.preview()}
          keyed
          fallback={
            <TextLine color={vm.task.message() ? vm.color('warning') : vm.muted()}>
              {vm.task.busy()
                ? vm.tr('Checking the last message…', 'Đang kiểm tra tin nhắn cuối…')
                : vm.task.message() || vm.tr('Nothing to undo yet.', 'Chưa có gì để hoàn tác.')}
            </TextLine>
          }
        >
          {current => (
            <Show when={current.files.length}>
              <DialogBody maxRows={Math.max(3, vm.size.visibleRows + 2)} active={!vm.task.busy()}>
                <For each={current.files}>
                  {file => (
                    <TextLine color={vm.muted()} wrap="truncate-end">
                      {`  · ${safeText(file).replace(/\s+/g, ' ')}`}
                    </TextLine>
                  )}
                </For>
              </DialogBody>
            </Show>
          )}
        </Show>
      }
      options={
        <Show when={vm.preview()}>
          <>
            <OptionList
              items={vm.items()}
              cursor={vm.cursor()}
              onCursorChange={vm.setCursor}
              isActive={!vm.task.busy()}
              width={vm.innerWidth()}
            />
            <Show when={vm.task.busy()}>
              <TextLine color={vm.muted()}>{vm.tr('Undoing…', 'Đang hoàn tác…')}</TextLine>
            </Show>
            <Show when={vm.task.message()}>
              {msg => (
                <TextLine color={vm.color('warning')} wrap="truncate-end">
                  {msg()}
                </TextLine>
              )}
            </Show>
          </>
        </Show>
      }
      footer={<ClickableFooterBar isActive={!vm.task.busy()} wrap items={vm.footerItems()} />}
    />
  );
}
