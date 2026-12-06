/** @jsxImportSource @opentui/solid */
import {formatResumeVerificationNotice, type SessionRecord, type SessionSummary} from '@cosmew/contracts';
import {callClient, isRemoteClient} from '../../hooks/client-call';
import {sessionVerificationLine} from '../../../core/features/verification/logic';
import {createEffect, createMemo, createSignal, For, Match, onCleanup, Show, Switch} from 'solid-js';
import {useClient, useStatus} from '../../contexts/client';
import {createKeybindings} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTheme} from '../../contexts/theme';
import {Box, ListPicker, Panel, safeText, Text, TextLine, truncateText} from '../../ui';
import {
  Dialog,
  PickerDialog,
  TextEntry,
  useDialogRefresh,
  useDialogSize,
  useDialogTask,
  type DialogProps,
} from '../../ui/picker-dialog';

export interface SessionsDialogProps extends DialogProps {
  onChanged?: () => void;
  onNotice?: (text: string) => void;
}

type SessionDialogMode = 'actions' | 'delete' | 'rename';

function normalizeSessionTitle(raw: string): string {
  return raw.replace(/[\x00-\x1f\x7f\s]+/g, ' ').trim();
}

function validateSessionTitle(raw: string): string | undefined {
  const normalized = normalizeSessionTitle(raw);
  if (!normalized) return 'Session title cannot be empty.';
  if (Array.from(normalized).length > 200) return 'Session title must be 200 characters or fewer.';
  return undefined;
}

function extractRecentPreviewLines(
  session: SessionSummary,
  record: SessionRecord | undefined,
  maxWidth: number,
): string[] {
  const lines: string[] = [];
  if (record?.messages?.length) {
    for (const msg of record.messages) {
      if (msg.role !== 'user' && msg.role !== 'assistant') continue;
      const flat = safeText(msg.content).replace(/\s+/g, ' ').trim();
      if (!flat) continue;
      const speaker = msg.role === 'user' ? 'You' : 'Cosmew';
      lines.push(`${speaker}: ${flat}`);
    }
  }
  const recent = lines.slice(-2);
  if (recent.length) {
    return recent.map(line => truncateText(line, maxWidth));
  }
  const fallback = (session as SessionSummary & {firstPrompt?: string}).firstPrompt || session.preview;
  const normalized = safeText(fallback ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return [truncateText(normalized || 'No messages yet', maxWidth)];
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
  const terminal = useTerminalSize();
  const {revision, refresh} = useDialogRefresh();
  const task = useDialogTask();
  const size = useDialogSize(props);
  const theme = useTheme();
  const [selected, setSelected] = createSignal<string | null>(null);
  const [mode, setMode] = createSignal<SessionDialogMode>('actions');
  const [highlightedId, setHighlightedId] = createSignal<string | null>(null);
  const [query, setQuery] = createSignal('');
  const [previewRecord, setPreviewRecord] = createSignal<SessionRecord | undefined>(undefined);
  const sessionCache = new Map<string, {revision: number; record: SessionRecord | undefined}>();
  let mounted = true;

  onCleanup(() => {
    mounted = false;
  });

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

  const filteredSessions = createMemo(() => {
    const q = query().toLocaleLowerCase();
    const list = sessions();
    if (!q) return list;
    return list.filter(s =>
      `${s.title || s.id} ${s.selection.modelId} · ${s.preview} ${s.id}`.toLocaleLowerCase().includes(q),
    );
  });

  const highlightedSession = createMemo(() => {
    const list = filteredSessions();
    if (!list.length) return undefined;
    const id = highlightedId();
    return (id ? list.find(s => s.id === id) : undefined) ?? list[0];
  });

  const showPreview = () => !target() && terminal().rows >= 20 && Boolean(highlightedSession());

  const loadSessionDetail = (id: string): Promise<SessionRecord | undefined> => {
    if (isRemoteClient(client)) {
      return callClient(client, 'getSession', id);
    }
    return Promise.resolve().then(() => client.getSession(id));
  };

  createEffect(() => {
    if (!showPreview()) return;
    const current = highlightedSession();
    if (!current) {
      setPreviewRecord(undefined);
      return;
    }
    const cached = sessionCache.get(current.id);
    if (cached && cached.revision === current.revision) {
      setPreviewRecord(cached.record);
      return;
    }
    setPreviewRecord(undefined);
    const targetId = current.id;
    const targetRevision = current.revision;
    let stale = false;
    onCleanup(() => {
      stale = true;
    });
    void loadSessionDetail(targetId)
      .then(record => {
        if (!mounted) return;
        sessionCache.set(targetId, {revision: targetRevision, record});
        if (!stale && highlightedSession()?.id === targetId) {
          setPreviewRecord(record);
        }
      })
      .catch(() => {
        if (!mounted) return;
        if (!stale && highlightedSession()?.id === targetId) {
          setPreviewRecord(undefined);
        }
      });
  });

  const listVisibleRows = () =>
    props.visibleRows ?? (showPreview() && terminal().rows < 28 ? Math.max(3, size.visibleRows - 3) : size.visibleRows);
  const footerText = () =>
    !sessions().length
      ? 'Ctrl+N start a chat · Esc close'
      : size.width < 64
        ? query()
          ? 'Enter resume · Esc clear\n↑/↓ move · Ctrl+N new session'
          : 'Enter resume · Esc close\n↑/↓ move · Ctrl+N new session'
        : `Ctrl+N to start a new session · ↑/↓ to navigate · Enter to resume · ${query() ? 'Esc to clear filter' : 'Esc to close'}`;
  const previewActive = () => Boolean(showPreview() && highlightedSession());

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
            visibleRows={listVisibleRows()}
            onQueryChange={setQuery}
            onHighlight={item => setHighlightedId(item.id)}
            hint={previewActive() ? false : footerText()}
            onSelect={item => {
              task.setMessage('');
              setMode('actions');
              setSelected(item.id);
            }}
          />
          <Show when={previewActive() ? highlightedSession() : undefined}>
            {s => {
              const lines = () =>
                extractRecentPreviewLines(
                  s(),
                  previewRecord()?.id === s().id ? previewRecord() : undefined,
                  Math.max(16, size.width - 8),
                );
              return (
                <Box flexDirection="column" minWidth={0} marginTop={1}>
                  <Text color={theme.color('foregroundMuted')} wrap="truncate-end">
                    {`  Preview · ${s().messageCount} message${s().messageCount === 1 ? '' : 's'}${s().id === status().activeSessionId ? ' · Active session' : ''}`}
                  </Text>
                  <For each={lines()}>
                    {line => (
                      <Text color={theme.color('foreground')} wrap="truncate-end">
                        {`    ${line}`}
                      </Text>
                    )}
                  </For>
                </Box>
              );
            }}
          </Show>
          <Show when={task.message()}>{msg => <TextLine color={theme.color('warning')}>{msg()}</TextLine>}</Show>
          <Show when={previewActive()}>
            <Box marginTop={1} flexShrink={0} minWidth={0}>
              <TextLine color={theme.color('foregroundMuted')} wrap="wrap">
                {footerText()}
              </TextLine>
            </Box>
          </Show>
          <NewSessionKey onNew={startNew} />
        </Panel>
      }
    >
      <Match when={target() && mode() === 'delete' ? target() : undefined}>
        {t => (
          <PickerDialog
            title="Delete session?"
            width={props.width}
            visibleRows={props.visibleRows}
            filterable={false}
            initialItem="cancel"
            rememberSelection={false}
            message={task.message()}
            items={[
              {id: 'cancel', label: 'Keep session'},
              {id: 'delete', label: `Delete ${t().title || t().id}`},
            ]}
            onCancel={() => {
              task.setMessage('');
              setMode('actions');
            }}
            onSelect={item => {
              if (item.id === 'cancel') {
                task.setMessage('');
                setMode('actions');
                return;
              }
              void task.run(async () => {
                if (!(await callClient(client, 'deleteSession', t().id))) {
                  task.setMessage('Session was not deleted.');
                  return;
                }
                sessionCache.delete(t().id);
                props.onChanged?.();
                setMode('actions');
                setSelected(null);
                refresh();
              });
            }}
          >
            <TextLine>{`${t().messageCount} message${t().messageCount === 1 ? '' : 's'} · ${t().selection.modelId}`}</TextLine>
            <Show when={t().id === status().activeSessionId}>
              <TextLine color={theme.color('warning')}>
                Active session — deleting clears the current chat view.
              </TextLine>
            </Show>
          </PickerDialog>
        )}
      </Match>
      <Match when={target() && mode() === 'rename' ? target() : undefined}>
        {t => (
          <Dialog title="Rename session" width={props.width} message={task.message()}>
            <Show when={t().id !== status().activeSessionId}>
              <TextLine color={theme.color('foregroundMuted')}>
                Renaming switches the active view to this session.
              </TextLine>
            </Show>
            <TextEntry
              label="Session title"
              initialValue={t().title || t().id}
              clearOnSubmit={false}
              maxLength={200}
              validate={validateSessionTitle}
              hint="Enter save · Esc back"
              isActive={!task.busy()}
              onCancel={() => {
                task.setMessage('');
                setMode('actions');
              }}
              onSubmit={value => {
                const trimmed = normalizeSessionTitle(value);
                void task.run(async signal => {
                  if (t().id !== status().activeSessionId) {
                    await callClient(client, 'resumeSession', t().id);
                  }
                  await callClient(client, 'renameCurrentSession', trimmed, signal);
                  if (signal.aborted) return;
                  sessionCache.delete(t().id);
                  setMode('actions');
                  setSelected(null);
                  refresh();
                  props.onChanged?.();
                  props.onNotice?.('Session renamed.');
                  task.setMessage('Session renamed.');
                });
              }}
            />
          </Dialog>
        )}
      </Match>
      <Match when={target()}>
        {t => (
          <PickerDialog
            title={t().title || t().id}
            width={props.width}
            visibleRows={props.visibleRows}
            filterable={false}
            initialItem="resume"
            rememberSelection={false}
            message={task.message()}
            items={[
              {id: 'resume', label: 'Resume session'},
              {id: 'delete', label: 'Delete session'},
              {id: 'fork', label: 'Fork session', description: 'Clone history into a new active session'},
              {
                id: 'rename',
                label: 'Rename session',
                description:
                  t().id === status().activeSessionId
                    ? 'Edit title of active session'
                    : 'Switches to this session and renames it',
              },
              {id: 'back', label: 'Back to sessions'},
            ]}
            onCancel={() => {
              task.setMessage('');
              setMode('actions');
              setSelected(null);
            }}
            onSelect={item => {
              if (item.id === 'delete') {
                task.setMessage('');
                setMode('delete');
              } else if (item.id === 'rename') {
                task.setMessage('');
                setMode('rename');
              } else if (item.id === 'fork') {
                void task.run(async () => {
                  await callClient(client, 'forkSession', t().id);
                  sessionCache.clear();
                  refresh();
                  done();
                  props.onNotice?.('Forked session.');
                });
              } else if (item.id === 'back') {
                task.setMessage('');
                setSelected(null);
              } else {
                void task.run(async () => {
                  await callClient(client, 'resumeSession', t().id);
                  done();
                  // After done(): resuming resets the shell's notices.
                  const notice = formatResumeVerificationNotice(client.verification());
                  if (notice) props.onNotice?.(notice);
                });
              }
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
