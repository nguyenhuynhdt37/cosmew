import type {SessionRecord, SessionSummary} from '@cosmew/contracts';
import type {CosmewClient} from '@cosmew/sdk';
import {callClient, isRemoteClient} from '../../platform/client-call';
import type {FooterActionItem} from '../../ui/layout/action-bar';
import type {InspectorActionItem} from '../../ui/layout/master-detail';
import {normalizeSessionTitle} from './presentation';
import type {SessionDialogMode, SessionsDialogProps, TranslateFn} from './types';

interface SessionTaskHandle {
  setMessage: (msg: string) => void;
  run: (fn: (signal: AbortSignal) => Promise<void> | void) => Promise<void>;
}

export function loadSessionDetail(client: CosmewClient, id: string): Promise<SessionRecord | undefined> {
  if (isRemoteClient(client)) {
    return callClient(client, 'getSession', id);
  }
  return Promise.resolve().then(() => client.getSession(id));
}

export function createSessionActions(params: {
  props: SessionsDialogProps;
  client: CosmewClient;
  task: SessionTaskHandle;
  translate: TranslateFn;
  activeSessionId: () => string | null | undefined;
  sessionCache: Map<string, {revision: number; record: SessionRecord | undefined}>;
  refresh: () => void;
  closeDialog: () => void;
  setMode: (mode: SessionDialogMode) => void;
  setSelected: (id: string | null) => void;
}) {
  const {props, client, task, translate, sessionCache} = params;

  const done = () => {
    props.onChanged?.();
    params.closeDialog();
  };

  const startNew = () => {
    void task.run(async () => {
      await callClient(client, 'createSession');
      done();
    });
  };

  const resumeSessionById = (id: string) =>
    void task.run(async () => {
      await callClient(client, 'resumeSession', id);
      done();
    });

  const forkSessionById = (id: string) =>
    void task.run(async () => {
      await callClient(client, 'forkSession', id);
      sessionCache.clear();
      params.refresh();
      done();
      props.onNotice?.(translate('Forked session.', 'Đã tách nhánh phiên.'));
    });

  const deleteSessionById = (id: string) =>
    void task.run(async () => {
      if (!(await callClient(client, 'deleteSession', id))) {
        task.setMessage(translate('Session was not deleted.', 'Chưa xóa được phiên.'));
        return;
      }
      sessionCache.delete(id);
      props.onChanged?.();
      params.setMode('actions');
      params.setSelected(null);
      params.refresh();
    });

  const renameSessionById = (id: string, rawValue: string) => {
    const trimmed = normalizeSessionTitle(rawValue);
    void task.run(async signal => {
      if (id !== params.activeSessionId()) {
        await callClient(client, 'resumeSession', id);
      }
      await callClient(client, 'renameCurrentSession', trimmed, signal);
      if (signal.aborted) return;
      sessionCache.delete(id);
      params.setMode('actions');
      params.setSelected(null);
      params.refresh();
      props.onChanged?.();
      props.onNotice?.(translate('Session renamed.', 'Đã đổi tên phiên.'));
      task.setMessage(translate('Session renamed.', 'Đã đổi tên phiên.'));
    });
  };

  return {
    startNew,
    resumeSessionById,
    forkSessionById,
    deleteSessionById,
    renameSessionById,
  };
}

export function buildSessionInspectorActions(params: {
  session: SessionSummary | undefined;
  resumable: (s: SessionSummary) => boolean;
  notResumableNotice: (s: SessionSummary) => string;
  translate: TranslateFn;
  onStartNew: () => void;
  onSetMessage: (msg: string) => void;
  onResume: (id: string) => void;
  onFork: (id: string) => void;
  onOpenRename: (id: string) => void;
  onOpenDelete: (id: string) => void;
}): InspectorActionItem[] {
  const {session: s, translate} = params;
  if (!s) {
    return [
      {
        id: 'new',
        label: translate('Start new session', 'Bắt đầu phiên mới'),
        tone: 'accent',
        hint: 'Ctrl+N',
        onTrigger: params.onStartNew,
      },
    ];
  }
  if (!params.resumable(s)) {
    return [
      {
        id: 'notice',
        label:
          s.scope === 'unknown'
            ? translate('Cannot resume legacy chat', 'Không thể mở lại phiên cũ')
            : translate('Open from its project to resume', 'Mở từ thư mục dự án để tiếp tục'),
        hint: 'Enter',
        onTrigger: () => params.onSetMessage(params.notResumableNotice(s)),
      },
      {
        id: 'new',
        label: translate('Start new session', 'Bắt đầu phiên mới'),
        hint: 'Ctrl+N',
        onTrigger: params.onStartNew,
      },
    ];
  }
  return [
    {
      id: 'resume',
      label: translate('Resume session', 'Mở lại phiên'),
      tone: 'accent',
      hint: 'Enter',
      onTrigger: () => params.onResume(s.id),
    },
    {
      id: 'fork',
      label: translate('Fork session', 'Tách nhánh phiên'),
      hint: 'Ctrl+F',
      onTrigger: () => params.onFork(s.id),
    },
    {
      id: 'rename',
      label: translate('Rename session…', 'Đổi tên phiên…'),
      hint: 'Ctrl+R',
      onTrigger: () => params.onOpenRename(s.id),
    },
    {
      id: 'delete',
      label: translate('Delete session…', 'Xóa phiên…'),
      tone: 'error',
      hint: 'Ctrl+D',
      onTrigger: () => params.onOpenDelete(s.id),
    },
    {
      id: 'new',
      label: translate('Start new session', 'Bắt đầu phiên mới'),
      hint: 'Ctrl+N',
      onTrigger: params.onStartNew,
    },
  ];
}

export function buildSessionRootFooterItems(params: {
  hasSessions: boolean;
  canMainSplit: boolean;
  detailFocused: boolean;
  hasQuery: boolean;
  width: number;
  translate: TranslateFn;
  onStartNew: () => void;
  onClose: () => void;
  onFocusMaster: () => void;
  onFocusDetail: () => void;
  onToggleTab: () => void;
}): FooterActionItem[] {
  const {translate} = params;
  if (!params.hasSessions) {
    return [
      {
        id: 'new',
        keys: 'Ctrl+N',
        label: translate('start a chat', 'bắt đầu chat'),
        tone: 'accent',
        onTrigger: params.onStartNew,
      },
      {id: 'close', keys: 'Esc', label: translate('close', 'đóng'), onTrigger: params.onClose},
    ];
  }
  if (params.canMainSplit && params.detailFocused) {
    return [
      {id: 'nav', keys: '↑/↓', label: translate('action', 'thao tác')},
      {id: 'apply', keys: 'Enter', label: translate('apply', 'áp dụng')},
      {
        id: 'back',
        keys: '←/Esc',
        label: translate('back to list', 'về danh sách'),
        onTrigger: params.onFocusMaster,
      },
    ];
  }
  const closeItem: FooterActionItem = params.hasQuery
    ? {id: 'clear', keys: 'Esc', label: translate('clear', 'xóa bộ lọc')}
    : {id: 'close', keys: 'Esc', label: translate('close', 'đóng'), onTrigger: params.onClose};
  if (params.width < 64) {
    return [
      {id: 'new', keys: 'Ctrl+N', label: translate('new', 'mới'), tone: 'accent', onTrigger: params.onStartNew},
      {id: 'select', keys: 'Enter', label: translate('open', 'mở')},
      closeItem,
    ];
  }
  if (params.canMainSplit) {
    return [
      {id: 'new', keys: 'Ctrl+N', label: translate('new', 'mới'), tone: 'accent', onTrigger: params.onStartNew},
      {id: 'nav', keys: '↑/↓', label: translate('move', 'di chuyển')},
      {id: 'actions', keys: '→', label: translate('actions', 'thao tác'), onTrigger: params.onFocusDetail},
      {id: 'select', keys: 'Enter', label: translate('select', 'chọn')},
      {id: 'tabs', keys: 'Tab', label: translate('tabs', 'thẻ'), onTrigger: params.onToggleTab},
      closeItem,
    ];
  }
  return [
    {id: 'new', keys: 'Ctrl+N', label: translate('new', 'mới'), tone: 'accent', onTrigger: params.onStartNew},
    {id: 'nav', keys: '↑/↓', label: translate('move', 'di chuyển')},
    {id: 'select', keys: 'Enter', label: translate('select', 'chọn')},
    {id: 'tabs', keys: 'Tab', label: translate('tabs', 'thẻ'), onTrigger: params.onToggleTab},
    closeItem,
  ];
}
