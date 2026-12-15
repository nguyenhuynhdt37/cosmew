/** @jsxImportSource @opentui/solid */
import {Match, Switch} from 'solid-js';
import type {SessionsDialogProps} from './types';
import {useSessions} from './use-sessions';
import {SessionActionsDialog, SessionDeleteDialog, SessionRenameDialog} from './views/session-dialogs';
import {SessionListView} from './views/session-list-view';

export function SessionsDialog(props: SessionsDialogProps) {
  const vm = useSessions(props);

  const cancelToActions = () => {
    vm.task.setMessage('');
    vm.setMode('actions');
  };

  return (
    <Switch
      fallback={
        <SessionListView
          width={vm.size.width}
          effectiveRows={vm.effectiveRows()}
          fullScreen={vm.fullScreen()}
          hasTarget={Boolean(vm.target())}
          busy={vm.task.busy()}
          message={vm.task.message() || undefined}
          sessionsCount={vm.sessions().length}
          activeSessionsCount={vm.activeSessions().length}
          runningCount={vm.running().length}
          tab={vm.tab()}
          studioTabs={vm.studioTabs()}
          overviewSegments={vm.overviewSegments()}
          rootItems={vm.rootItems()}
          rootFooterItems={vm.rootFooterItems()}
          inspectorActions={vm.inspectorActions()}
          focus={vm.focus}
          listVisibleRows={vm.listVisibleRows()}
          highlightedSession={vm.highlightedSession()}
          previewActive={vm.previewActive()}
          activeSessionId={vm.status().activeSessionId}
          waitingSessionId={vm.waitingSessionId()}
          now={vm.now()}
          language={vm.language()}
          translate={vm.translate}
          recordFor={vm.recordFor}
          resumable={vm.resumable}
          onClose={() => vm.router.close()}
          onSelectTab={vm.selectSessionTab}
          onQueryChange={vm.setQuery}
          onHighlight={vm.setHighlightedId}
          onSelectRootItem={vm.selectRootItem}
          onStartNew={vm.sessionActions.startNew}
          onOpenRename={vm.openRename}
          onFork={vm.sessionActions.forkSessionById}
          onOpenDelete={vm.openDelete}
        />
      }
    >
      <Match when={vm.target() && vm.mode() === 'delete' ? vm.target() : undefined}>
        {t => (
          <SessionDeleteDialog
            session={t()}
            record={vm.recordFor(t())}
            dialogWidth={props.width}
            dialogVisibleRows={props.visibleRows}
            sizeWidth={vm.size.width}
            sizeVisibleRows={vm.size.visibleRows}
            effectiveRows={vm.effectiveRows()}
            fullScreen={vm.fullScreen()}
            canSubflowSplit={vm.canSubflowSplit()}
            activeSessionId={vm.status().activeSessionId}
            waitingSessionId={vm.waitingSessionId()}
            now={vm.now()}
            language={vm.language()}
            translate={vm.translate}
            message={vm.task.message()}
            onBackToSessions={vm.backToSessions}
            onCancel={cancelToActions}
            onConfirmDelete={vm.sessionActions.deleteSessionById}
          />
        )}
      </Match>
      <Match when={vm.target() && vm.mode() === 'rename' ? vm.target() : undefined}>
        {t => (
          <SessionRenameDialog
            session={t()}
            record={vm.recordFor(t())}
            dialogWidth={props.width}
            dialogVisibleRows={props.visibleRows}
            sizeWidth={vm.size.width}
            sizeVisibleRows={vm.size.visibleRows}
            effectiveRows={vm.effectiveRows()}
            fullScreen={vm.fullScreen()}
            canSubflowSplit={vm.canSubflowSplit()}
            activeSessionId={vm.status().activeSessionId}
            waitingSessionId={vm.waitingSessionId()}
            now={vm.now()}
            language={vm.language()}
            translate={vm.translate}
            message={vm.task.message()}
            busy={vm.task.busy()}
            onBackToSessions={vm.backToSessions}
            onCancel={cancelToActions}
            onSubmitRename={vm.sessionActions.renameSessionById}
          />
        )}
      </Match>
      <Match when={vm.target()}>
        {t => (
          <SessionActionsDialog
            session={t()}
            record={vm.recordFor(t())}
            dialogWidth={props.width}
            dialogVisibleRows={props.visibleRows}
            sizeWidth={vm.size.width}
            sizeVisibleRows={vm.size.visibleRows}
            effectiveRows={vm.effectiveRows()}
            fullScreen={vm.fullScreen()}
            canSubflowSplit={vm.canSubflowSplit()}
            activeSessionId={vm.status().activeSessionId}
            waitingSessionId={vm.waitingSessionId()}
            now={vm.now()}
            language={vm.language()}
            translate={vm.translate}
            message={vm.task.message()}
            onBackToSessions={vm.backToSessions}
            onDeleteMode={() => {
              vm.task.setMessage('');
              vm.setMode('delete');
            }}
            onRenameMode={() => {
              vm.task.setMessage('');
              vm.setMode('rename');
            }}
            onFork={vm.sessionActions.forkSessionById}
            onResume={vm.sessionActions.resumeSessionById}
          />
        )}
      </Match>
    </Switch>
  );
}
