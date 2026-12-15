/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import {DialogFrame, LiveDialog} from '../../ui/dialog/dialog-layout';
import {KeyHint} from '../../ui/input/key-hint';
import {ListPicker} from '../../ui/input/list-picker';
import {TextLine} from '../../ui/primitives/text-line';
import {LANGUAGE_OPTIONS, type LanguageDialogProps} from './types';
import {useLanguageDialog} from './use-language-dialog';

export {LANGUAGE_NAMES, type LanguageDialogProps} from './types';

export function LanguageDialog(props: LanguageDialogProps) {
  const vm = useLanguageDialog(props);

  return (
    <LiveDialog rows={vm.dialogRows()}>
      <DialogFrame
        width={props.width}
        header={{
          title: vm.title(),
          subtitle: props.onboardingStep,
        }}
        showClose={Boolean(props.onClose)}
        onClose={vm.close}
        body={
          <ListPicker
            items={vm.items()}
            filterable={false}
            showSearch={false}
            visibleRows={LANGUAGE_OPTIONS.length}
            initialCursor={vm.initialCursor()}
            hint={false}
            onSelect={option => void vm.choose(option.id)}
            onCancel={props.onClose ? vm.close : undefined}
          />
        }
        footer={
          <>
            <Show when={vm.saving() || vm.failed()}>
              <TextLine color={vm.statusColor()}>{vm.statusMessage()}</TextLine>
            </Show>
            <KeyHint keys="Enter" label={vm.footerLabel()} />
          </>
        }
      />
    </LiveDialog>
  );
}
