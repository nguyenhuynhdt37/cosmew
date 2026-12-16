import {createMemo, createSignal} from 'solid-js';
import type {WorkspaceDiffBase} from '@cosmew/sdk';
import {useInputEnabled} from '../../contexts/input-scope';
import {useKeybindings} from '../../contexts/keymap';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTranslateText} from '../../contexts/ui-language';
import {useDialogRows} from '../../ui/dialog/dialog-layout';
import type {ActionPill, FooterActionItem} from '../../ui/layout/action-bar';
import {copyDiffText} from './copy';
import {DIFF_LAYERS, resolveNextDiffBase, type DiffLayer, workspaceUnifiedDiff, wrapDiffNotice} from './logic';
import type {DiffControllerActions, DiffDialogProps} from './types';
import {useDiff} from './use-diff';
import {buildDiffDialogFooterItems} from './views/dialog-footer';

export function useDiffDialog(props: DiffDialogProps) {
  const tr = useTranslateText();
  const terminal = useTerminalSize();
  const parentRows = useDialogRows();
  const inputEnabled = useInputEnabled();
  const diff = useDiff(true, props.initialBase ?? 'uncommitted');
  const [expanded, setExpanded] = createSignal(false);
  const [layer, setLayer] = createSignal<DiffLayer>('all');
  const [requestedBase, setRequestedBase] = createSignal<WorkspaceDiffBase>(props.initialBase ?? 'uncommitted');
  const [baseNotice, setBaseNotice] = createSignal<string>();
  const [diffActions, setDiffActions] = createSignal<DiffControllerActions>();

  const dialogRows = () => parentRows() ?? (terminal().rows > 0 ? terminal().rows : 24);
  const dialogWidth = () => Math.max(1, Math.min(props.width, terminal().columns || props.width));
  const innerWidth = () => Math.max(1, dialogWidth() - 2);
  const effectiveBase = () => diff.report().base ?? requestedBase();
  const noticeLines = createMemo(() => wrapDiffNotice(baseNotice(), innerWidth()));
  const filteredFiles = createMemo(() =>
    diff.report().files.filter(item => layer() === 'all' || item.layer === layer()),
  );
  const hasSelectedFile = () => diffActions()?.hasFile() ?? filteredFiles().length > 0;

  const selectLayer = (next: DiffLayer) => {
    setLayer(next);
    diffActions()?.resetSelection();
  };
  const changeBase = (direction: 1 | -1 = 1) => {
    const resolution = resolveNextDiffBase({...diff.report(), base: effectiveBase()}, direction, true);
    setBaseNotice(resolution.notice);
    if (!resolution.base) return;
    setRequestedBase(resolution.base);
    diffActions()?.resetSelection();
    void diff.refresh(resolution.base);
  };
  const cycleLayer = (step = 1) => {
    selectLayer(DIFF_LAYERS[(DIFF_LAYERS.indexOf(layer()) + step + DIFF_LAYERS.length) % DIFF_LAYERS.length]!);
  };

  // Đăng ký handler bên ngoài của DiffDialog/DiffPanel trước khi render <Diff> để phím Escape đóng chi tiết chạy trước.
  useKeybindings({
    DiffDialog: {
      'diff:back': () => {
        props.onClose?.();
        return true;
      },
    },
    DiffPanel: {
      'app:cycleDiffBase': () => {
        changeBase(1);
      },
      'diff:changeBase': () => {
        changeBase(1);
      },
    },
  });

  const handleCopy = (text: string) => {
    void copyDiffText(
      text,
      props.onCopy,
      () => props.onNotice?.(tr('Copied diff to clipboard.', 'Đã sao chép thay đổi.')),
      () => props.onNotice?.(tr('Clipboard unavailable.', 'Không thể dùng bảng nhớ tạm.')),
    );
  };
  const handleCopyCurrent = () => {
    const actions = diffActions();
    if (actions) {
      actions.copyCurrent();
      return;
    }
    const first = filteredFiles()[0];
    if (first) handleCopy(`${first.path}\n${workspaceUnifiedDiff(first)}`);
  };
  const handleRefresh = () => {
    setBaseNotice(undefined);
    void diff.refresh();
  };
  const toggleExpanded = () => {
    if (!expanded() && !hasSelectedFile()) return;
    setExpanded(value => !value);
  };

  const layerPills = createMemo<ActionPill[]>(() =>
    DIFF_LAYERS.map(target => ({
      id: target,
      label: target,
      active: layer() === target,
      onTrigger: () => {
        selectLayer(target);
      },
    })),
  );

  const actionPills = createMemo<ActionPill[]>(() => [
    {id: 'copy', label: tr('Copy', 'Sao chép'), disabled: !hasSelectedFile(), onTrigger: handleCopyCurrent},
    {id: 'refresh', label: tr('Refresh', 'Làm mới'), onTrigger: handleRefresh},
    {
      id: 'toggle-full',
      label: expanded() ? tr('Files', 'Tệp') : tr('Full', 'Xem hết'),
      disabled: !expanded() && !hasSelectedFile(),
      onTrigger: toggleExpanded,
    },
  ]);

  const footerItems = createMemo<FooterActionItem[]>(() =>
    buildDiffDialogFooterItems({
      width: innerWidth(),
      expanded: expanded(),
      canCopy: hasSelectedFile(),
      tr,
      onCopy: handleCopyCurrent,
      onRefresh: handleRefresh,
      onChangeBase: () => changeBase(1),
      onOpenFull: () => {
        if (!hasSelectedFile()) return;
        setExpanded(true);
      },
      onBackToFiles: () => {
        setExpanded(false);
      },
      onClose: props.onClose,
    }),
  );

  return {
    tr,
    inputEnabled,
    diff,
    expanded,
    setExpanded,
    layer,
    setLayer,
    setDiffActions,
    dialogRows,
    dialogWidth,
    innerWidth,
    effectiveBase,
    noticeLines,
    changeBase,
    cycleLayer,
    handleCopy,
    handleRefresh,
    layerPills,
    actionPills,
    footerItems,
  };
}
