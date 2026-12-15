/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, Show} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {useOverlay} from '../../contexts/overlay';
import {createKeybindings} from '../../contexts/keymap';
import {useTheme} from '../../contexts/theme';
import {Box} from '../primitives/primitives';
import {DialogFrame} from './dialog-layout';
import {Panel} from '../layout/panel';
import {TextLine, safeText} from '../primitives/text-line';
import {KeyHint} from '../input/key-hint';
import {ListPicker, type PickerItem} from '../input/list-picker';
import {PanelTabs, type PanelTabsProps} from '../layout/panel-tabs';
import {useDialogSize, useTextEntryController, type DialogProps, type TextEntryProps} from './picker-dialog-helpers';

export {describeDialogError} from './picker-errors';
export {
  maskSecretValue,
  sanitizePastedEntry,
  useDialogRefresh,
  useDialogSize,
  useDialogTask,
  type DialogProps,
} from './picker-dialog-helpers';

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

export function TextEntry(props: TextEntryProps) {
  const theme = useTheme();
  const {state, validationError, stacked, rendered} = useTextEntryController(props);
  return (
    <>
      <Show when={stacked()} fallback={<TextLine>{`${props.label}: ${rendered()}`}</TextLine>}>
        <TextLine color={theme.color('foregroundMuted')}>{props.label}</TextLine>
        <TextLine>{`❯ ${rendered()}${!state().text && props.placeholder ? `  ${safeText(props.placeholder)}` : ''}`}</TextLine>
        <Show when={props.examples}>
          {examples => <TextLine color={theme.color('foregroundMuted')}>{examples()}</TextLine>}
        </Show>
      </Show>
      <Show when={validationError()}>{err => <TextLine color={theme.color('error')}>{err()}</TextLine>}</Show>
      {props.hint ? <KeyHint keys="" label={props.hint} /> : <KeyHint keys="Enter Esc" label="save · close" />}
    </>
  );
}

export function Detail(props: {text: string; visibleRows?: number; onBack?: () => void}) {
  const lines = createMemo(() => safeText(props.text.slice(0, 262144)).split('\n'));
  const [offset, setOffset] = createSignal(0);
  const limit = () => Math.max(1, props.visibleRows ?? 10);
  const max = () => Math.max(0, lines().length - limit());
  const start = () => Math.min(offset(), max());
  const page = () => Math.max(1, limit() - 1);
  const scrollTo = (next: number) => {
    setOffset(Math.max(0, Math.min(max(), next)));
  };
  createKeybindings({
    Select: {
      'select:accept': () => {
        props.onBack?.();
      },
      'select:previous': stroke => {
        if (stroke.key === 'j' || stroke.key === 'k') return false;
        scrollTo(start() - 1);
      },
      'select:next': stroke => {
        if (stroke.key === 'j' || stroke.key === 'k') return false;
        scrollTo(start() + 1);
      },
      'select:pageUp': () => {
        scrollTo(start() - page());
      },
      'select:pageDown': () => {
        scrollTo(start() + page());
      },
      'select:first': () => {
        scrollTo(0);
      },
      'select:last': () => {
        scrollTo(max());
      },
    },
  });
  return (
    <>
      <Box
        flexDirection="column"
        minWidth={0}
        onMouseScroll={event => {
          const scroll = event.scroll;
          if (scroll) setOffset(value => Math.max(0, Math.min(max(), value + (scroll.direction === 'up' ? -1 : 1))));
        }}
      >
        <TextLine>
          {lines()
            .slice(start(), start() + limit())
            .join('\n')}
        </TextLine>
      </Box>
      <TextLine>{`${start() + 1}–${Math.min(lines().length, start() + limit())}/${lines().length}${props.text.length > 262144 ? ' · truncated' : ''}`}</TextLine>
      <Show when={max() > 0 || props.onBack}>
        <KeyHint
          keys=""
          label={
            max() > 0
              ? props.onBack
                ? '↑/↓ · PgUp/PgDn · Home/End · Enter back'
                : '↑/↓ · PgUp/PgDn · Home/End'
              : 'Enter back'
          }
        />
      </Show>
    </>
  );
}

/** Input stays with the feature so tabs cannot steal text-entry or approval keys. */
export function DialogTabs(props: PanelTabsProps) {
  return <PanelTabs {...props} />;
}
