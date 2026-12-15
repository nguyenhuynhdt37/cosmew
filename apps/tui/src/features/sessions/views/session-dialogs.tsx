/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import {useTheme} from '../../../contexts/theme';
import {Box} from '../../../ui/primitives/primitives';
import {BreadcrumbBar} from '../../../ui/layout/action-bar';
import {ListPicker} from '../../../ui/input/list-picker';
import {TextLine} from '../../../ui/primitives/text-line';
import {Dialog, PickerDialog, TextEntry} from '../../../ui/dialog/picker-dialog';
import {messageCount, validateSessionTitle} from '../presentation';
import {SessionSubflowSplit, type SessionSubflowCommonProps} from './session-subflow-split';

export function SessionDeleteDialog(
  props: SessionSubflowCommonProps & {
    onCancel: () => void;
    onConfirmDelete: (id: string) => void;
  },
) {
  const theme = useTheme();
  const deleteItems = () => [
    {id: 'cancel', label: props.translate('Keep session', 'Giữ phiên')},
    {id: 'delete', label: `Delete ${props.session.title || props.session.id}`},
  ];
  const handleSelect = (item: {id: string}) => {
    if (item.id === 'cancel') props.onCancel();
    else props.onConfirmDelete(props.session.id);
  };

  return (
    <Show
      when={props.canSubflowSplit}
      fallback={
        <PickerDialog
          title={props.translate('Delete session?', 'Xóa phiên này?')}
          width={props.dialogWidth}
          visibleRows={props.dialogVisibleRows}
          filterable={false}
          initialItem="cancel"
          rememberSelection={false}
          message={props.message}
          items={deleteItems()}
          onCancel={props.onCancel}
          onSelect={handleSelect}
        >
          <Show when={props.effectiveRows >= 10}>
            <BreadcrumbBar
              compact
              backLabel={props.translate('Sessions', 'Các phiên')}
              current={props.sizeWidth >= 48 ? props.session.title || props.session.id : undefined}
              onBack={props.onBackToSessions}
            />
          </Show>
          <TextLine>{`${messageCount(props.session.messageCount, props.translate)} · ${props.session.selection.modelId}`}</TextLine>
          <Show when={props.session.id === props.activeSessionId}>
            <TextLine color={theme.color('warning')}>
              {props.translate(
                'Active session — deleting clears the current chat view.',
                'Xóa phiên đang mở sẽ làm trống màn hình chat.',
              )}
            </TextLine>
          </Show>
        </PickerDialog>
      }
    >
      <SessionSubflowSplit
        title={props.translate('Delete session?', 'Xóa phiên này?')}
        common={props}
        footerItems={[
          {id: 'nav', keys: '↑/↓', label: props.translate('move', 'di chuyển')},
          {id: 'select', keys: 'Enter', label: props.translate('confirm', 'xác nhận')},
          {id: 'back', keys: 'Esc', label: props.translate('back', 'quay lại'), onTrigger: props.onCancel},
        ]}
        onClose={props.onCancel}
        master={() => (
          <Box flexDirection="column" minWidth={0}>
            <TextLine>{`${messageCount(props.session.messageCount, props.translate)} · ${props.session.selection.modelId}`}</TextLine>
            <Show when={props.session.id === props.activeSessionId}>
              <TextLine color={theme.color('warning')}>
                {props.translate(
                  'Active session — deleting clears the current chat view.',
                  'Xóa phiên đang mở sẽ làm trống màn hình chat.',
                )}
              </TextLine>
            </Show>
            <ListPicker
              items={deleteItems()}
              filterable={false}
              initialCursor={0}
              visibleRows={Math.min(props.sizeVisibleRows, 4)}
              hint={false}
              onCancel={props.onCancel}
              onSelect={handleSelect}
            />
          </Box>
        )}
      />
    </Show>
  );
}

export function SessionRenameDialog(
  props: SessionSubflowCommonProps & {
    busy: boolean;
    onCancel: () => void;
    onSubmitRename: (id: string, value: string) => void;
  },
) {
  const theme = useTheme();
  return (
    <Show
      when={props.canSubflowSplit}
      fallback={
        <Dialog
          title={props.translate('Rename session', 'Đổi tên phiên')}
          width={props.dialogWidth}
          onClose={props.onCancel}
          message={props.message}
        >
          <Show when={props.effectiveRows >= 10}>
            <BreadcrumbBar
              compact
              backLabel={props.translate('Sessions', 'Các phiên')}
              current={props.sizeWidth >= 48 ? props.session.title || props.session.id : undefined}
              onBack={props.onBackToSessions}
            />
          </Show>
          <Show when={props.session.id !== props.activeSessionId}>
            <TextLine color={theme.color('foregroundMuted')}>
              {props.translate(
                'Renaming switches the active view to this session.',
                'Khi đổi tên, màn hình sẽ chuyển sang phiên này.',
              )}
            </TextLine>
          </Show>
          <TextEntry
            label={props.translate('Session title', 'Tên phiên')}
            initialValue={props.session.title || props.session.id}
            clearOnSubmit={false}
            maxLength={200}
            validate={value => validateSessionTitle(props.translate, value)}
            hint={props.translate('Enter save · Esc back', 'Enter lưu · Esc quay lại')}
            isActive={!props.busy}
            onCancel={props.onCancel}
            onSubmit={value => props.onSubmitRename(props.session.id, value)}
          />
        </Dialog>
      }
    >
      <SessionSubflowSplit
        title={props.translate('Rename session', 'Đổi tên phiên')}
        common={props}
        footerItems={[
          {id: 'save', keys: 'Enter', label: props.translate('save', 'lưu')},
          {id: 'back', keys: 'Esc', label: props.translate('back', 'quay lại'), onTrigger: props.onCancel},
        ]}
        onClose={props.onCancel}
        master={masterWidth => (
          <Box flexDirection="column" minWidth={0}>
            <Show when={props.session.id !== props.activeSessionId}>
              <TextLine color={theme.color('foregroundMuted')}>
                {props.translate(
                  'Renaming switches the active view to this session.',
                  'Khi đổi tên, màn hình sẽ chuyển sang phiên này.',
                )}
              </TextLine>
            </Show>
            <TextEntry
              label={props.translate('Session title', 'Tên phiên')}
              width={masterWidth}
              initialValue={props.session.title || props.session.id}
              clearOnSubmit={false}
              maxLength={200}
              validate={value => validateSessionTitle(props.translate, value)}
              hint={props.translate('Enter save · Esc back', 'Enter lưu · Esc quay lại')}
              isActive={!props.busy}
              onCancel={props.onCancel}
              onSubmit={value => props.onSubmitRename(props.session.id, value)}
            />
          </Box>
        )}
      />
    </Show>
  );
}

export function SessionActionsDialog(
  props: SessionSubflowCommonProps & {
    onDeleteMode: () => void;
    onRenameMode: () => void;
    onFork: (id: string) => void;
    onResume: (id: string) => void;
  },
) {
  const actionItems = (includeDescriptions: boolean) => [
    {id: 'resume', label: props.translate('Resume session', 'Mở lại phiên')},
    {id: 'delete', label: props.translate('Delete session', 'Xóa phiên')},
    {
      id: 'fork',
      label: props.translate('Fork session', 'Tách nhánh phiên'),
      description: includeDescriptions
        ? props.translate('Clone history into a new active session', 'Sao chép lịch sử sang phiên mới rồi mở phiên đó')
        : undefined,
    },
    {
      id: 'rename',
      label: props.translate('Rename session', 'Đổi tên phiên'),
      description: includeDescriptions
        ? props.session.id === props.activeSessionId
          ? props.translate('Edit title of active session', 'Sửa tên phiên đang mở')
          : props.translate('Switches to this session and renames it', 'Chuyển sang phiên này để đổi tên')
        : undefined,
    },
    {id: 'back', label: props.translate('Back to sessions', 'Về danh sách phiên')},
  ];
  const handleSelect = (item: {id: string}) => {
    if (item.id === 'delete') props.onDeleteMode();
    else if (item.id === 'rename') props.onRenameMode();
    else if (item.id === 'fork') props.onFork(props.session.id);
    else if (item.id === 'back') props.onBackToSessions();
    else props.onResume(props.session.id);
  };

  return (
    <Show
      when={props.canSubflowSplit}
      fallback={
        <PickerDialog
          title={props.session.title || props.session.id}
          width={props.dialogWidth}
          visibleRows={props.dialogVisibleRows}
          filterable={false}
          initialItem="resume"
          rememberSelection={false}
          message={props.message}
          items={actionItems(true)}
          onCancel={props.onBackToSessions}
          onSelect={handleSelect}
        >
          <Show when={props.effectiveRows >= 10}>
            <BreadcrumbBar
              compact
              backLabel={props.translate('Sessions', 'Các phiên')}
              onBack={props.onBackToSessions}
            />
          </Show>
          <TextLine>{props.session.preview}</TextLine>
        </PickerDialog>
      }
    >
      <SessionSubflowSplit
        title={props.session.title || props.session.id}
        common={props}
        footerItems={[
          {id: 'nav', keys: '↑/↓', label: props.translate('move', 'di chuyển')},
          {id: 'select', keys: 'Enter', label: props.translate('select', 'chọn')},
          {id: 'back', keys: 'Esc', label: props.translate('back', 'quay lại'), onTrigger: props.onBackToSessions},
        ]}
        onClose={props.onBackToSessions}
        showRenameHint
        master={() => (
          <ListPicker
            items={actionItems(false)}
            filterable={false}
            initialCursor={0}
            visibleRows={Math.min(props.sizeVisibleRows, 6)}
            hint={false}
            onCancel={props.onBackToSessions}
            onSelect={handleSelect}
          />
        )}
      />
    </Show>
  );
}
