/** @jsxImportSource @opentui/solid */
import {formatResumeVerificationNotice} from '@cosmew/contracts';
import {callClient} from '../../hooks/client-call';
import {sessionVerificationLine} from '../../../core/features/verification/logic';
import {createMemo, createSignal, Match, Show, Switch} from 'solid-js';
import {useClient, useStatus} from '../../contexts/client';
import {createKeybindings} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useTheme} from '../../contexts/theme';
import {ListPicker, Panel, TextLine} from '../../ui';
import {PickerDialog, useDialogRefresh, useDialogSize, useDialogTask, type DialogProps} from '../../ui/picker-dialog';

export interface SessionsDialogProps extends DialogProps {
  onChanged?: () => void;
  onNotice?: (text: string) => void;
}

function NewSessionKey(props: {onNew: () => void}) {
  createKeybindings({
    Select: {
      'select:next': stroke => {
        if (stroke.ctrl && stroke.key === 'n') {
          props.onNew();
          return true;
        }
        return false;
      },
    },
  });
  return null;
}

export function SessionsDialog(props: SessionsDialogProps) {
  const client = useClient();
  const status = useStatus();
  const router = useOverlay();
  const {revision, refresh} = useDialogRefresh();
  const task = useDialogTask();
  const size = useDialogSize(props);
  const theme = useTheme();
  const [selected, setSelected] = createSignal<string | null>(null);
  const [deleting, setDeleting] = createSignal(false);

  const done = () => {
    props.onChanged?.();
    router.close();
  };

  const startNew = () => {
    void task.run(async () => {
      await callClient(client, 'createSession');
      done();
    });
  };

  const sessions = createMemo(() => {
    revision();
    return client.listSessions();
  });
  const target = createMemo(() => sessions().find(s => s.id === selected()));
  const project = () => status().workspace.split('/').filter(Boolean).at(-1) ?? 'project';

  return (
    <Switch
      fallback={
        <Panel title="Resume session" width={size.width}>
          <ListPicker
            items={sessions().map(s => ({
              id: s.id,
              label: s.title || s.id,
              current: s.id === status().activeSessionId,
              description: `${s.selection.modelId} · ${s.preview}`,
              keywords: s.id,
            }))}
            heading={project()}
            placeholder="Filter sessions…"
            showSearch
            empty="No saved chats to resume yet."
            visibleRows={size.visibleRows}
            hint={
              !sessions().length
                ? 'Ctrl+N start a chat · Esc close'
                : size.width < 64
                  ? 'Enter resume · Esc close\n↑/↓ move · Ctrl+N new session'
                  : 'Ctrl+N to start a new session · ↑/↓ to navigate · Enter to resume · Esc to close'
            }
            onSelect={item => setSelected(item.id)}
          />
          <Show when={task.message()}>{msg => <TextLine color={theme.color('warning')}>{msg()}</TextLine>}</Show>
          <NewSessionKey onNew={startNew} />
        </Panel>
      }
    >
      <Match when={target() && deleting() ? target() : undefined}>
        {t => (
          <PickerDialog
            title="Delete session?"
            width={props.width}
            visibleRows={props.visibleRows}
            filterable={false}
            message={task.message()}
            items={[
              {id: 'cancel', label: 'Keep session'},
              {id: 'delete', label: `Delete ${t().title || t().id}`},
            ]}
            onCancel={() => {
              task.setMessage('');
              setDeleting(false);
            }}
            onSelect={item =>
              void task.run(async () => {
                if (item.id === 'delete') {
                  if (!(await callClient(client, 'deleteSession', t().id))) {
                    task.setMessage('Session was not deleted.');
                    return;
                  }
                  props.onChanged?.();
                }
                setSelected(null);
                setDeleting(false);
                refresh();
              })
            }
          />
        )}
      </Match>
      <Match when={target()}>
        {t => (
          <PickerDialog
            title={t().title || t().id}
            width={props.width}
            visibleRows={props.visibleRows}
            filterable={false}
            message={task.message()}
            items={[
              {id: 'resume', label: 'Resume session'},
              {id: 'delete', label: 'Delete session'},
              {id: 'back', label: 'Back to sessions'},
            ]}
            onCancel={() => {
              task.setMessage('');
              setSelected(null);
            }}
            onSelect={item => {
              if (item.id === 'delete') setDeleting(true);
              else if (item.id === 'back') setSelected(null);
              else
                void task.run(async () => {
                  await callClient(client, 'resumeSession', t().id);
                  done();
                  // After done(): resuming resets the shell's notices.
                  const notice = formatResumeVerificationNotice(client.verification());
                  if (notice) props.onNotice?.(notice);
                });
            }}
          >
            <TextLine>{t().preview}</TextLine>
            <Show when={sessionVerificationLine(t().verification)}>{line => <TextLine>{line()}</TextLine>}</Show>
          </PickerDialog>
        )}
      </Match>
    </Switch>
  );
}
