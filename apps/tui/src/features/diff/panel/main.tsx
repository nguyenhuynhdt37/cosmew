/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, mergeProps} from 'solid-js';
import {useInputEnabled} from '../../../contexts/input-scope';
import {useBindingLabel} from '../../../contexts/keymap';
import {useTheme} from '../../../contexts/theme';
import {useTranslateText} from '../../../contexts/ui-language';
import {Box, Text} from '../../../ui/primitives/primitives';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {ClickableFooterBar} from '../../../ui/layout/action-bar';
import {DiffView} from '../../../ui/content/diff';
import {SectionHeader} from '../../../ui/layout/section-header';
import {TextLine} from '../../../ui/primitives/text-line';
import {safeText} from '../../../ui/primitives/text-line';
import {
  DIFF_BASE_LABELS,
  DIFF_FILE_STATUS_LABELS,
  DIFF_PANEL_WIDTH,
  diffFileStatusStyles,
  diffLanguage,
  resolveNextDiffBase,
  workspaceUnifiedDiff,
  workspaceViewRows,
  wrapDiffNotice,
} from '../logic';
import {copyDiffText} from '../copy';
import {DiffFileList, useDiffFiles} from '../file-list';
import {useMouseTarget} from '../mouse';
import type {DiffSidePanelProps} from '../types';
import {isPrimaryClick} from '../views/diff-header';
import {buildPanelFooterRows, formatPanelPair} from './helpers';
import {usePanelKeys} from './use-panel-keys';

/** Read-only current workspace pane. It never presents staged/unstaged layers as comparison bases. */
export function DiffSidePanel(input: DiffSidePanelProps) {
  const tr = useTranslateText();
  const props = mergeProps({width: DIFF_PANEL_WIDTH, height: 30, isActive: true, focused: false}, input);
  const {color} = useTheme();
  const ui = useUiTheme();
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
  // Wheel events only scroll within the panel; mouse clicks move keyboard focus here.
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

  return (
    <Box
      width={props.width}
      height={rows()}
      flexShrink={0}
      backgroundColor={ui.color('panel')}
      overflow="hidden"
      onMouseDown={event => {
        if (inputEnabled() && isPrimaryClick(event)) props.onFocus?.();
      }}
    >
      <Box width={1} flexDirection="column" flexShrink={0}>
        <Text>{Array(rows()).fill('│').join('\n')}</Text>
      </Box>
      <Box width={inner()} flexDirection="column" flexShrink={0}>
        <SectionHeader
          title={props.focused ? tr('Diff · Focused', 'Thay đổi · đang chọn') : tr('Diff', 'Thay đổi')}
          extra={
            <Box
              flexShrink={0}
              onMouseDown={event => {
                if (!isPrimaryClick(event)) return;
                if (!props.onClose) return;
                event.stopPropagation();
                if (inputEnabled()) props.onClose();
              }}
            >
              <Text color={ui.color('dim')}>✕</Text>
            </Box>
          }
        />
        <Box
          flexShrink={0}
          onMouseDown={event => {
            if (!isPrimaryClick(event)) return;
            event.stopPropagation();
            if (inputEnabled()) changeBase(1);
          }}
        >
          <TextLine width={inner()} wrap="truncate-end">
            {formatPanelPair(
              `${props.report.files.length} ${props.report.files.length === 1 ? 'file' : 'files'} changed +${props.report.totalAdditions} -${props.report.totalDeletions}`,
              `source: ${DIFF_BASE_LABELS[props.report.base ?? 'session']} ▾`,
              inner(),
            )}
          </TextLine>
        </Box>
        <Text> </Text>
        {!expanded() ? (
          <DiffFileList
            group={{...group(), onToggle: toggleGroup}}
            files={files()}
            selected={selected()}
            rows={listRows()}
            width={inner()}
            isActive={props.isActive}
            onMove={move}
            onSelect={at => {
              setIndex(at);
              setOffset(0);
              props.onFocus?.();
            }}
          />
        ) : null}
        <Text> </Text>
        <Text color={ui.color('dim')}>{'─'.repeat(inner())}</Text>
        <Box
          flexShrink={0}
          width={inner()}
          onMouseDown={event => {
            if (!isPrimaryClick(event)) return;
            event.stopPropagation();
            if (inputEnabled()) toggleExpanded(true);
          }}
        >
          <Text wrap="truncate-end">
            <Text bold>{fileHeaderLeft()}</Text>
            {fileStatus() ? <Text color={color(fileStatusToken())}>{fileStatus()}</Text> : null}
          </Text>
        </Box>
        <Text color={ui.color('dim')}>{'─'.repeat(inner())}</Text>
        <Box
          flexDirection="column"
          flexGrow={1}
          flexBasis={0}
          flexShrink={1}
          minHeight={0}
          overflow="hidden"
          ref={mouse}
        >
          <Box flexDirection="column" flexShrink={0}>
            {file() ? (
              file()!.binary ? (
                <TextLine width={inner()}>Binary diff unavailable</TextLine>
              ) : file()!.lines.length ? (
                <DiffView
                  lines={diffRows()}
                  width={inner()}
                  offset={offset()}
                  viewportRows={bodyRows()}
                  onRowCount={setPhysicalRows}
                  showHunks
                  language={diffLanguage(file()!.path)}
                />
              ) : (
                <TextLine width={inner()}>Empty diff</TextLine>
              )
            ) : (
              <TextLine width={inner()}>
                {props.report.message ??
                  (props.report.gitAvailable
                    ? tr('No changes', 'Không có thay đổi')
                    : tr('Workspace diff unavailable', 'Không thể xem thay đổi trong thư mục'))}
              </TextLine>
            )}
            {file()?.truncated || props.report.truncated ? (
              <TextLine width={inner()}>Diff truncated by workspace snapshot</TextLine>
            ) : null}
          </Box>
        </Box>
        {noticeLines().length ? (
          <Box width={inner()} flexDirection="column" flexShrink={0}>
            {noticeLines().map(line => (
              <Text wrap="truncate-end" color={ui.color('dim')}>
                {line}
              </Text>
            ))}
          </Box>
        ) : null}
        <Box width={inner()} height={1} overflow="hidden" flexShrink={0}>
          <ClickableFooterBar items={footerRows()[0]} isActive={props.isActive} />
        </Box>
        <Box width={inner()} height={1} overflow="hidden" flexShrink={0}>
          <ClickableFooterBar items={footerRows()[1]} isActive={props.isActive} />
        </Box>
      </Box>
    </Box>
  );
}
