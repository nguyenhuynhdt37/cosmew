/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {useOverlay} from '../../contexts/overlay';
import {useTheme} from '../../contexts/theme';
import {DialogFrame} from './dialog-layout';
import {Panel} from '../layout/panel';
import {TextLine} from '../primitives/text-line';
import {ListPicker, type PickerItem} from '../input/list-picker';
import {PanelTabs, type PanelTabsProps} from '../layout/panel-tabs';
import {useDialogSize, type DialogProps} from './picker-dialog-helpers';

export {Detail} from './detail-view';
export {describeDialogError} from './picker-errors';
export {
  maskSecretValue,
  sanitizePastedEntry,
  useDialogRefresh,
  useDialogSize,
  useDialogTask,
  type DialogProps,
} from './picker-dialog-helpers';
export {TextEntry} from './text-entry';

export interface DialogViewProps extends DialogProps {
  title: string;
  children: JSX.Element;
  message?: string;
  tone?: 'info' | 'accent';
  ruleStyle?: 'panel' | 'dialog';
  step?: string;
  headerExtra?: JSX.Element;
  onClose?: () => void;
  showClose?: boolean;
  footerDivider?: boolean;
  footer?: JSX.Element;
}

export function Dialog(props: DialogViewProps) {
  const size = useDialogSize(props);
  const theme = useTheme();
  const content = () => (
    <>
      {props.children}
      <Show when={props.message}>
        <TextLine color={theme.color('warning')}>{props.message ?? ''}</TextLine>
      </Show>
    </>
  );
  return (
    <Show
      when={props.step}
      fallback={
        <Panel
          title={props.title}
          width={size.width}
          focused
          tone={props.tone}
          ruleStyle={props.ruleStyle}
          headerExtra={props.headerExtra}
          onClose={props.onClose}
          showClose={props.showClose}
          footerDivider={props.footerDivider}
          footer={props.footer}
        >
          {content()}
        </Panel>
      }
    >
      {step => (
        <DialogFrame
          width={size.width}
          header={{title: props.title, subtitle: step()}}
          headerExtra={props.headerExtra}
          onClose={props.onClose}
          showClose={props.showClose}
          footerDivider={props.footerDivider}
          options={content()}
          footer={props.footer}
        />
      )}
    </Show>
  );
}

export type PickerDialogProps<T extends PickerItem = PickerItem> = DialogProps & {
  title: string;
  step?: string;
  footer?: JSX.Element;
  hint?: string | false;
  filterable?: boolean;
  showSearch?: boolean;
  keepDescriptions?: boolean;
  rememberSelection?: boolean;
  onTextKey?: (input: string, query: string, item: T | undefined) => boolean;
  onQueryChange?: (query: string) => void;
  initialItem?: string;
  placeholder?: string;
  empty?: string;
  numbered?: boolean;
  cursor?: number;
  onCursorChange?: (index: number) => void;
  onHighlight?: (item: T) => void;
  items: readonly T[];
  onSelect(item: T): void;
  onCancel?: () => void;
  message?: string;
  children?: JSX.Element;
};

export function PickerDialog<T extends PickerItem>(props: PickerDialogProps<T>) {
  const size = useDialogSize(props);
  const router = useOverlay();
  const remember = () =>
    props.rememberSelection !== false &&
    props.initialItem !== 'cancel' &&
    (props.rememberSelection === true || props.items[0]?.id !== 'cancel');
  return (
    <Dialog
      title={props.title}
      width={size.width}
      visibleRows={size.visibleRows}
      message={props.message}
      step={props.step}
      footer={props.footer}
    >
      {props.children}
      <Show when={props.title} keyed>
        {_title => (
          <ListPicker
            items={props.items}
            onSelect={props.onSelect}
            onCancel={props.onCancel}
            hint={props.hint}
            filterable={props.filterable}
            showSearch={props.showSearch}
            keepDescriptions={props.keepDescriptions}
            onTextKey={props.onTextKey}
            onQueryChange={props.onQueryChange}
            placeholder={props.placeholder}
            empty={props.empty}
            numbered={props.numbered}
            cursor={props.cursor}
            onCursorChange={props.onCursorChange}
            initialCursor={Math.max(
              0,
              props.items.findIndex(
                item =>
                  item.id === (props.initialItem ?? (remember() ? router.selections.get(props.title) : undefined)),
              ),
            )}
            onHighlight={item => {
              if (remember()) router.selections.set(props.title, item.id);
              props.onHighlight?.(item);
            }}
            visibleRows={size.visibleRows}
          />
        )}
      </Show>
    </Dialog>
  );
}

/** Quyền nhận nhập liệu vẫn ở lại tính năng để các tab không cướp phím gõ văn bản hay phím duyệt. */
export function DialogTabs(props: PanelTabsProps) {
  return <PanelTabs {...props} />;
}
