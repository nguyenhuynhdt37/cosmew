import {createMemo, createSignal} from 'solid-js';
import {useClient} from '../../contexts/client';
import {createKeybindings} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTheme} from '../../contexts/theme';
import {useTranslateText} from '../../contexts/ui-language';
import {applyCursorEditKey, insertAtCursor, useInlinePaste} from '../../ui/input/text-cursor';
import {canSplitMasterDetail, useMasterDetailFocus, type InspectorActionItem} from '../../ui/layout/master-detail';
import {safeText, wrapText} from '../../ui/primitives/text-line';
import {useDialogFullScreen, useDialogRows} from '../../ui/dialog/dialog-layout';
import {useUiTheme} from '../../ui/tokens/ui-theme';
import {useDialogRefresh, useDialogSize, useDialogTask} from '../../ui/dialog/picker-dialog';
import {rewindRows} from '../../shell/commands/result-lines';
import {SUMMARY_MAX_LENGTH, type RewindDialogProps, type RewindScopeOption} from './types';

export function useRewind(props: RewindDialogProps) {
  const tr = useTranslateText();
  const client = useClient();
  const router = useOverlay();
  const task = useDialogTask();
  const {revision} = useDialogRefresh();
  const theme = useTheme();
  const ui = useUiTheme();
  const size = useDialogSize(props);
  const terminal = useTerminalSize();
  const availableRows = useDialogRows();
  const fullScreen = useDialogFullScreen();

  const checkpoints = createMemo(() => {
    revision();
    return client.checkpoints();
  });
  const rows = createMemo(() => rewindRows(checkpoints()));
  const [cursor, setCursor] = createSignal(rows().length);
  const [confirm, setConfirm] = createSignal(false);
  const [scopeCursor, setScopeCursor] = createSignal(0);
  const [summaryFocus, setSummaryFocus] = createSignal(false);
  const [instructions, setInstructions] = createSignal('');
  const [instructionsCursor, setInstructionsCursor] = createSignal(0);

  const max = () => rows().length;
  const at = () => Math.min(cursor(), max());
  const checkpoint = () => checkpoints()[at()];
  const currentRow = () => rows()[at()];

  const scopes = createMemo<RewindScopeOption[]>(() => {
    const cp = checkpoint();
    return [
      {
        scope: 'both',
        label: `${tr('Restore code and conversation', 'Khôi phục mã và cuộc trò chuyện')}${cp?.restorable ? '' : tr(' (unavailable: no code restore)', ' (không thể khôi phục mã)')}`,
        disabled: !cp?.restorable,
      },
      {scope: 'conversation', label: tr('Restore conversation only', 'Chỉ khôi phục cuộc trò chuyện')},
      {
        scope: 'code',
        label: `${tr('Restore code only', 'Chỉ khôi phục mã')}${cp?.restorable ? '' : tr(' (unavailable: no code restore)', ' (không thể khôi phục mã)')}`,
        disabled: !cp?.restorable,
      },
      {scope: 'summarize', label: tr('Summarize from here', 'Tóm tắt từ điểm này')},
      {scope: 'cancel', label: tr('Never mind', 'Hủy')},
    ];
  });

  const cancelDialog = () => {
    if (props.onCancel) props.onCancel();
    else router.close();
  };

  const activateScope = (index = scopeCursor()) => {
    if (task.busy()) return;
    const cp = checkpoint();
    if (!cp) return;
    const choice = scopes()[index];
    if (!choice) return;
    if (choice.disabled) {
      task.setMessage('Code restore is unavailable for this checkpoint.');
      return;
    }
    const scope = choice.scope;
    if (scope === 'cancel') {
      cancelDialog();
      return;
    }
    if (scope === 'summarize' && !summaryFocus()) {
      setSummaryFocus(true);
      task.setMessage('');
      return;
    }
    void task.run(async signal => {
      const result = await client.rewind(
        {checkpointId: cp.id, scope, ...(scope === 'summarize' ? {instructions: instructions()} : {})},
        signal,
      );
      if (!result.restored) {
        task.setMessage(result.message ?? `Restore failed${result.code ? `: ${result.code}` : '.'}`);
        return;
      }
      router.close();
    });
  };

  const activate = () => {
    if (task.busy()) return;
    const cp = checkpoint();
    if (!cp) {
      task.setMessage('Nothing to rewind to.');
      return;
    }
    if (!confirm()) {
      setScopeCursor(cp.restorable ? 0 : 1);
      setInstructions('');
      setInstructionsCursor(0);
      setConfirm(true);
      return;
    }
    activateScope();
  };

  const effectiveRows = () => availableRows() ?? terminal().rows ?? 24;
  const canMainSplit = () =>
    !confirm() && !summaryFocus() && canSplitMasterDetail(Math.max(20, size.width - 4), effectiveRows(), 88, 18);
  const canConfirmSplit = () =>
    confirm() && canSplitMasterDetail(Math.max(20, size.width - 4), effectiveRows(), 88, 18);
  const backToCheckpoints = () => {
    if (task.busy()) return;
    setSummaryFocus(false);
    setConfirm(false);
    task.setMessage('');
  };

  const inspectorActions = createMemo<InspectorActionItem[]>(() =>
    checkpoint()
      ? [
          {
            id: 'review',
            label: tr('Review restore options…', 'Xem tùy chọn khôi phục…'),
            tone: 'accent',
            hint: 'Enter',
            onTrigger: activate,
          },
        ]
      : [],
  );

  const focus = useMasterDetailFocus({
    enabled: canMainSplit,
    actions: inspectorActions,
  });

  createKeybindings(
    {
      MessageSelector: {
        'rewind:previous': () => {
          if (summaryFocus()) return;
          if (confirm()) setScopeCursor(n => Math.max(0, n - 1));
          else setCursor(Math.max(0, at() - 1));
        },
        'rewind:next': () => {
          if (summaryFocus()) return;
          if (confirm()) setScopeCursor(n => Math.min(scopes().length - 1, n + 1));
          else setCursor(Math.min(max(), at() + 1));
        },
        'rewind:first': () => {
          if (summaryFocus()) return;
          if (confirm()) setScopeCursor(0);
          else setCursor(0);
        },
        'rewind:last': () => {
          if (summaryFocus()) return;
          if (confirm()) setScopeCursor(scopes().length - 1);
          else setCursor(max());
        },
        'rewind:accept': () => {
          activate();
        },
        'rewind:cancel': () => {
          if (task.busy()) router.close();
          else if (summaryFocus()) setSummaryFocus(false);
          else if (confirm()) {
            setConfirm(false);
            task.setMessage('');
          } else cancelDialog();
        },
      },
    },
    {isActive: () => !focus.detailFocused()},
  );

  const applyInstructionsEdit = (next?: {text: string; cursor: number}) => {
    if (!next) return;
    setInstructions(next.text);
    setInstructionsCursor(next.cursor);
  };
  const pasteInstructionsFromClipboard = useInlinePaste({
    active: () => summaryFocus() && !task.busy(),
    readClipboard: props.readClipboard,
    onText: raw =>
      applyInstructionsEdit(
        insertAtCursor({text: instructions(), cursor: instructionsCursor()}, raw, true, SUMMARY_MAX_LENGTH),
      ),
  });

  createKeybindings(
    {},
    {
      onKey: (input, key) => {
        if (task.busy() || key.eventType === 'release') return;
        if (summaryFocus()) {
          const result = applyCursorEditKey(
            {text: instructions(), cursor: instructionsCursor()},
            input,
            key,
            SUMMARY_MAX_LENGTH,
            pasteInstructionsFromClipboard,
          );
          if (result.next) applyInstructionsEdit(result.next);
          return result.handled ? true : undefined;
        }
        if (confirm() && !key.ctrl && !key.meta && !key.super && /^[1-5]$/.test(input)) {
          const index = Number(input) - 1;
          setScopeCursor(index);
          activateScope(index);
          return true;
        }
      },
    },
  );

  const muted = () => theme.color('foregroundMuted');
  const compactConfirm = () => effectiveRows() < 18;
  const room = () =>
    Math.max(
      1,
      Math.min(
        fullScreen() ? Math.max(6, Math.floor((effectiveRows() - 6) / 2)) : Math.floor(size.visibleRows / 2),
        Math.floor((effectiveRows() - 6) / 2),
      ),
    );
  const first = () => Math.max(0, Math.min(at() - room() + 1, max() - room()));
  const visibleRows = createMemo(() => rows().slice(first(), first() + room()));

  const checkpointRows = () =>
    wrapText(safeText(checkpoint()?.text || checkpoint()?.prompt || ''), size.width - 2).map(line => line.trimEnd());

  const scopeItems = (optionWidth: number) =>
    scopes().map(item => ({
      id: item.scope,
      label:
        optionWidth < 56 && item.disabled
          ? item.scope === 'both'
            ? 'Code & chat (unavailable)'
            : tr('Code only (unavailable)', 'Chỉ mã (không khả dụng)')
          : item.label,
      muted: item.disabled,
    }));

  return {
    tr,
    task,
    theme,
    ui,
    size,
    rows,
    setCursor,
    confirm,
    scopeCursor,
    setScopeCursor,
    summaryFocus,
    instructions,
    instructionsCursor,
    max,
    at,
    checkpoint,
    currentRow,
    effectiveRows,
    canMainSplit,
    canConfirmSplit,
    backToCheckpoints,
    inspectorActions,
    focus,
    muted,
    compactConfirm,
    first,
    visibleRows,
    checkpointRows,
    scopeItems,
  };
}

export type RewindController = ReturnType<typeof useRewind>;
