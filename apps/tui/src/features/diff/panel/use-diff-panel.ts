import {createMemo, createSignal, mergeProps} from 'solid-js';
import {useInputEnabled} from '../../../contexts/input-scope';
import {useBindingLabel} from '../../../contexts/keymap';
import {useTranslateText} from '../../../contexts/ui-language';
import {safeText} from '../../../ui/primitives/text-line';
import {copyDiffText} from '../copy';
import {
  DIFF_FILE_STATUS_LABELS,
  DIFF_PANEL_WIDTH,
  diffFileStatusStyles,
  resolveNextDiffBase,
  workspaceUnifiedDiff,
  workspaceViewRows,
  wrapDiffNotice,
} from '../logic';
import {useMouseTarget} from '../mouse';
import type {DiffSidePanelProps} from '../types';
import {useDiffFiles} from '../views/file-list';
import {buildPanelFooterRows, formatPanelPair} from './helpers';
import {usePanelKeys} from './use-panel-keys';

export function useDiffPanel(input: DiffSidePanelProps) {
  const tr = useTranslateText();
  const props = mergeProps({width: DIFF_PANEL_WIDTH, height: 30, isActive: true, focused: false}, input);
  const inner = () => Math.max(1, props.width - 2);
  const rows = () => Math.max(1, props.height);
  const [index, setIndex] = createSignal(0);
  const [offset, updateOffset] = createSignal(0);
  const setOffset = (value: number | ((previous: number) => number)): void => {
    updateOffset(value);
  };
  const [baseNotice, setBaseNotice] = createSignal<string>();
  const [expanded, updateExpanded] = createSignal(false);
  const setExpanded = (value: boolean | ((previous: boolean) => boolean)): void => {
    updateExpanded(value);
  };
  const {files, group, toggle} = useDiffFiles(() => props.report.files);
  const toggleGroup = () => {
    toggle();
    setIndex(0);
    setOffset(0);
  };
  const selected = () => Math.min(index(), Math.max(0, files().length - 1));
  const file = () => files()[selected()];
  const noticeLines = createMemo(() => wrapDiffNotice(baseNotice(), inner()));
  const noticeRows = () => noticeLines().length;
  const listRows = () => (expanded() ? 0 : Math.min(8, files().length, Math.max(1, rows() - 14 - noticeRows())));
  const diffRows = createMemo(() => (file() ? workspaceViewRows(file()!) : []));
  const [physicalRows, setPhysicalRows] = createSignal(0);
  const listControls = () => (files().length > listRows() && !expanded() ? 2 : 0);
  const bodyRows = () =>
    Math.max(1, rows() - listRows() - listControls() - (group().count && !expanded() ? 1 : 0) - 9 - noticeRows());
  const maxOffset = () => Math.max(0, physicalRows() - bodyRows());
  const move = (step: number) => {
    setIndex(value => Math.max(0, Math.min(files().length - 1, Math.min(value, files().length - 1) + step)));
    setOffset(0);
  };
  const changeBase = (direction: 1 | -1 = 1) => {
    const resolution = resolveNextDiffBase(props.report, direction, Boolean(props.onChangeBase));
    setBaseNotice(resolution.notice);
    if (!resolution.base) return;
    setIndex(0);
    setOffset(0);
    props.onChangeBase?.(resolution.base);
  };
  const copyCurrent = () => {
    const current = file();
    if (!current) return;
    const text = workspaceUnifiedDiff(current);
    if (!text) {
      props.onNotice?.(`No diff text to copy for ${current.path}`);
      return;
    }
    void copyDiffText(
      text,
      props.onCopy,
      () => props.onNotice?.(`Copied diff for ${current.path}`),
      () => props.onNotice?.(tr('Clipboard unavailable.', 'Không thể dùng bảng nhớ tạm.')),
    );
  };
  const toggleExpanded = (focusWhenOpening = false) => {
    if (!file() && !expanded()) return;
    const next = !expanded();
    setExpanded(next);
    setOffset(0);
    if (next && focusWhenOpening) props.onFocus?.();
  };
  const collapseToFiles = () => {
    setExpanded(false);
    setOffset(0);
  };

  usePanelKeys({
    isActive: () => props.isActive,
    focused: () => props.focused,
    expanded,
    fileCount: () => files().length,
    listRows,
    bodyRows,
    maxOffset,
    move,
    setOffset,
    setExpanded,
    changeBase,
    toggleGroup,
    copyCurrent,
    collapseToFiles,
    onBlurOrClose: () => (props.onBlur ?? props.onClose)?.(),
  });

  const inputEnabled = useInputEnabled(() => props.isActive);
  // Sự kiện con lăn chỉ cuộn bên trong bảng; nhấp chuột sẽ chuyển focus bàn phím vào đây.
  const mouse = useMouseTarget(
    event => {
      if ('direction' in event) setOffset(value => Math.max(0, Math.min(maxOffset(), value + event.direction * 3)));
      else props.onFocus?.();
    },
    () => props.isActive,
  );
  const focusKey = useBindingLabel('DiffPanel', 'diff:focus');
  const scrollUpKey = useBindingLabel('DiffPanel', 'diff:scrollUp');
  const scrollDownKey = useBindingLabel('DiffPanel', 'diff:scrollDown');
  const prevFileKey = useBindingLabel('DiffDialog', 'diff:previousFile');
  const nextFileKey = useBindingLabel('DiffDialog', 'diff:nextFile');
  const openKey = useBindingLabel('DiffDialog', 'diff:open');
  const backKey = useBindingLabel('DiffDialog', 'diff:back');
  const copyKey = useBindingLabel('DiffDialog', 'diff:copy');
  const sourceKey = useBindingLabel('DiffPanel', 'app:cycleDiffBase');
  const pageKey = useBindingLabel('DiffDialog', 'diff:pageDown');

  const footerRows = createMemo(() =>
    buildPanelFooterRows({
      width: inner(),
      focused: props.focused,
      expanded: expanded(),
      hasFile: Boolean(file()),
      keys: {
        focus: focusKey(),
        scrollUp: scrollUpKey(),
        scrollDown: scrollDownKey(),
        prevFile: prevFileKey(),
        nextFile: nextFileKey(),
        open: openKey(),
        back: backKey(),
        copy: copyKey(),
        source: sourceKey(),
        page: pageKey(),
      },
      tr,
      onFocus: props.onFocus,
      onBlur: props.onBlur,
      onChangeBase: () => changeBase(1),
      onCopy: copyCurrent,
      onToggleExpanded: () => toggleExpanded(false),
      onCollapseToFiles: collapseToFiles,
    }),
  );

  const fileStatus = () => (file() ? DIFF_FILE_STATUS_LABELS[file()!.status] : '');
  const fileStatusToken = () => (file() ? diffFileStatusStyles[file()!.status].token : 'foregroundMuted');
  const fileHeaderLeft = () => {
    const label = `${files().length ? selected() + 1 : 0}/${files().length} ${file()?.path ?? tr('Workspace diff', 'Thay đổi trong thư mục')}`;
    const right = fileStatus();
    if (!right) return safeText(label).replace(/\n/g, ' ');
    return formatPanelPair(label, right, inner()).slice(0, -right.length);
  };

  return {
    props,
    tr,
    inner,
    rows,
    files,
    group,
    selected,
    file,
    expanded,
    offset,
    listRows,
    diffRows,
    bodyRows,
    noticeLines,
    footerRows,
    fileStatus,
    fileStatusToken,
    fileHeaderLeft,
    inputEnabled,
    mouse,
    setIndex,
    setOffset,
    setPhysicalRows,
    toggleGroup,
    move,
    changeBase,
    toggleExpanded,
  };
}
