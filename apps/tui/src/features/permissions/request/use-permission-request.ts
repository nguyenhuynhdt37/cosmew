import {createMemo, createSignal, onCleanup} from 'solid-js';
import type {PermissionResolutionScope} from '@cosmew/contracts';
import {callClient} from '../../../platform/client-call';
import {useClient as useFutrynClient, useClientState} from '../../../contexts/client';
import {createKeybindings as useKeybindings} from '../../../contexts/keymap';
import {useOverlay} from '../../../contexts/overlay';
import {useTerminalSize} from '../../../contexts/terminal-size';
import {useTranslateText, useUiLanguage} from '../../../contexts/ui-language';
import {useDialogRows} from '../../../ui/dialog/dialog-layout';
import type {FooterActionItem} from '../../../ui/layout/action-bar';
import {applyCursorEditKey, insertAtCursor, useInlinePaste} from '../../../ui/input/text-cursor';
import {useDialogSize, useDialogTask} from '../../../ui/dialog/picker-dialog';
import {isEscalation, permissionChoices, type PermissionChoiceId} from '../logic';
import type {PermissionRequestDialogProps} from '../types';
import {computeRequestPresentation} from './presentation';

const AMEND_MAX_LENGTH = 2048;

export function usePermissionRequest(props: PermissionRequestDialogProps) {
  const client = useFutrynClient();
  const {language} = useUiLanguage();
  const tr = useTranslateText();
  const clientState = useClientState();
  const router = useOverlay();
  const owner = router.active?.content;
  const close = () => {
    if (router.active?.content === owner) router.close();
  };
  const task = useDialogTask();
  const size = useDialogSize(props);
  const dialogRows = useDialogRows();
  const terminal = useTerminalSize();

  const compact = () => (dialogRows() ?? terminal().rows) < 18;
  const veryShort = () => (dialogRows() ?? terminal().rows) < 10;
  const terse = () => compact() && size.width < 60;
  const width = () => size.width - 2;

  const initialMode = client.permissionMode();
  const items = createMemo(() => permissionChoices(props.request, initialMode));
  const trust = () => props.request.capability === 'settings.trust';
  const canAmend = () => !trust() && Boolean(props.onDenied);

  const initialSafeFirst = isEscalation(props.request) || props.request.capability === 'settings.trust';
  const initialLiveCount = client.listPendingPermissions().length;
  const queueCount = createMemo(() => {
    clientState.revision();
    const live = client.listPendingPermissions().length;
    if (props.pendingCount === undefined) return live;
    return live !== initialLiveCount ? live : props.pendingCount;
  });

  const [cursor, setCursor] = createSignal(initialSafeFirst ? items().length - 1 : 0);
  const [amending, setAmending] = createSignal(false);
  const [amendText, setAmendText] = createSignal('');
  const [amendCursor, setAmendCursor] = createSignal(0);

  onCleanup(() => {
    const dismissOnUnmount = props.dismissOnUnmount ?? true;
    if (dismissOnUnmount && client.listPendingPermissions().some(r => r.approvalId === props.request.approvalId)) {
      void callClient(client, 'dismissPermissionDialog', props.request.approvalId).catch(() => {});
    }
  });

  const pauseAmend = () => {
    setAmending(false);
  };
  const clearAmend = () => {
    setAmending(false);
    setAmendText('');
    setAmendCursor(0);
  };
  const applyAmendEdit = (next?: {text: string; cursor: number}) => {
    if (!next) return;
    setAmendText(next.text);
    setAmendCursor(next.cursor);
  };

  const pasteAmendFromClipboard = useInlinePaste({
    active: () => !task.busy() && amending(),
    get readClipboard() {
      return props.readClipboard;
    },
    onText: raw =>
      applyAmendEdit(insertAtCursor({text: amendText(), cursor: amendCursor()}, raw, true, AMEND_MAX_LENGTH)),
  });

  const resolve = (decision: PermissionResolutionScope, reason = '') => {
    if (task.busy()) return;
    const req = props.request;
    const onDenied = props.onDenied;
    void task.run(async () => {
      await callClient(client, 'resolvePermission', req.approvalId, req.scopeHash, decision);
      if (decision === 'deny') clearAmend();
      if (decision === 'deny' && onDenied) {
        try {
          void Promise.resolve(onDenied(reason, req)).catch(() => {});
        } catch {
          /* Best-effort feedback callback after denial. */
        }
      }
      if (!client.listPendingPermissions().length) close();
    });
  };

  const choose = (id: PermissionChoiceId) => {
    if (task.busy()) return;
    if (id !== 'acceptEdits') return resolve(id);
    const req = props.request;
    void task.run(async () => {
      await callClient(client, 'resolvePermission', req.approvalId, req.scopeHash, 'once');
      await callClient(client, 'setPermissionMode', 'acceptEdits');
      if (!client.listPendingPermissions().length) close();
    });
  };

  const move = (delta: number) => {
    const list = items();
    setCursor(current => (current + delta + list.length) % list.length);
  };

  const revokeGrants = () => {
    if (task.busy()) return;
    void task.run(async () => {
      await callClient(client, 'revokeToolGrants');
    });
  };

  const grantCount = createMemo(() => {
    clientState.revision();
    return client.listToolGrants().length;
  });

  // Confirmation keys: Enter confirms the selection, ↑/↓ choose, Tab opens/closes the comment field, Shift+Tab takes the
  // "accept edits for the session" choice (or closes the comment field). Esc exits amending first while preserving draft.
  useKeybindings({
    Confirmation: {
      'confirm:no': () => {
        if (task.busy()) return;
        if (amending()) {
          pauseAmend();
          return;
        }
        resolve('deny');
      },
      'confirm:previous': () => (task.busy() ? undefined : amending() ? false : move(-1)),
      'confirm:next': () => (task.busy() ? undefined : amending() ? false : move(1)),
      'confirm:yes': () => {
        if (task.busy()) return;
        if (amending()) {
          resolve('deny', amendText());
          return;
        }
        choose(items()[cursor()]!.id);
      },
      'confirm:amend': () => {
        if (task.busy() || !canAmend()) return;
        if (amending()) pauseAmend();
        else setAmending(true);
      },
      'confirm:cycleMode': () => {
        if (task.busy()) return;
        if (amending()) return pauseAmend();
        const accept = items().find(item => item.id === 'acceptEdits');
        if (accept) choose(accept.id);
      },
    },
    Select: {
      'select:cancel': () => {
        if (task.busy()) return;
        if (amending()) {
          pauseAmend();
          return;
        }
        return false;
      },
      'select:accept': () => {
        if (task.busy()) return;
        if (amending()) {
          resolve('deny', amendText());
          return;
        }
        return false;
      },
    },
  });

  useKeybindings(
    {},
    {
      onKey: (input, key) => {
        if (key.eventType === 'release' || task.busy()) return;
        if (key.ctrl && input === 'x') {
          revokeGrants();
          return true;
        }
        if (amending()) {
          const result = applyCursorEditKey(
            {text: amendText(), cursor: amendCursor()},
            input,
            key,
            AMEND_MAX_LENGTH,
            pasteAmendFromClipboard,
          );
          if (result.next) applyAmendEdit(result.next);
          return result.handled ? true : undefined;
        }
        if (key.ctrl || key.meta || key.super || key.tab) return;
        const list = items();
        const at = list.findIndex(item => item.key === input);
        if (at >= 0) choose(list[at]!.id);
      },
    },
  );

  const amendFooterItems = createMemo<FooterActionItem[]>(() => [
    {id: 'submit', keys: 'Enter', label: tr('submit', 'gửi'), onTrigger: () => resolve('deny', amendText())},
    {id: 'back', keys: 'Esc', label: tr('back', 'quay lại'), onTrigger: pauseAmend},
  ]);

  const mainFooterItems = createMemo<FooterActionItem[]>(() => [
    {id: 'cancel', keys: 'Esc', label: tr('to cancel', 'hủy'), onTrigger: () => resolve('deny')},
    ...(canAmend()
      ? [
          {
            id: 'amend',
            keys: 'Tab',
            label: tr('to amend', 'gửi góp ý'),
            onTrigger: () => {
              if (!task.busy()) setAmending(true);
            },
          },
        ]
      : []),
  ]);

  const grantFooterItems = createMemo<FooterActionItem[]>(() => [
    {id: 'revoke', keys: 'Ctrl+X', label: tr('revoke grants', 'thu hồi quyền'), onTrigger: revokeGrants},
  ]);

  const presentation = createMemo(() =>
    computeRequestPresentation({
      request: props.request,
      toolName: props.toolName,
      workspace: client.workspace(),
      items: items(),
      language: language(),
      width: width(),
      compact: compact(),
      veryShort: veryShort(),
      terse: terse(),
      tr,
    }),
  );

  return {
    language,
    tr,
    task,
    size,
    compact,
    veryShort,
    terse,
    width,
    items,
    queueCount,
    cursor,
    setCursor,
    amending,
    amendText,
    amendCursor,
    grantCount,
    amendFooterItems,
    mainFooterItems,
    grantFooterItems,
    presentation,
  };
}
