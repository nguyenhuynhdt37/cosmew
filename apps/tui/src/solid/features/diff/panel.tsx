/** @jsxImportSource @opentui/solid */
import {useTranslateText} from '../../contexts/ui-language';
import type {MouseEvent} from '@opentui/core';
import {createMemo, createSignal, mergeProps} from 'solid-js';
import {Box, Text} from '../../ui/primitives';
import type {WorkspaceDiffReport, WorkspaceDiffBase} from '@cosmew/sdk';
import {useBindingLabel, useKeybindings} from '../../contexts/keymap';
import {useInputEnabled} from '../../contexts/input-scope';
import {useMouseTarget} from './mouse';
import {ClickableFooterBar, DiffView, SectionHeader, TextLine, type FooterActionItem} from '../../ui';
import {graphemes, safeText, stringCells} from '../../ui/text-line';
import {DiffFileList, useDiffFiles} from './file-list';
import {
  diffFileStatusStyles,
  diffLanguage,
  resolveNextDiffBase,
  workspaceUnifiedDiff,
  workspaceViewRows,
  wrapDiffNotice,
} from '../../../core/features/diff/logic';
import {copyDiffText, type DiffCopyHandler} from './copy';
import {useUiTheme} from '../../ui/ui-theme';
import {useTheme} from '../../contexts/theme';

export {
  DIFF_PANEL_MIN_COLUMNS,
  DIFF_PANEL_WIDTH,
  DIFF_PANEL_RESIZE_MESSAGE,
  DIFF_BASE_UNSUPPORTED,
  DIFF_BASE_LABELS,
  DIFF_FILE_STATUS_LABELS,
  diffPanelLayout,
} from '../../../core/features/diff/logic';
import {DIFF_PANEL_WIDTH, DIFF_BASE_LABELS, DIFF_FILE_STATUS_LABELS} from '../../../core/features/diff/logic';

function isPrimaryClick(event: MouseEvent): boolean {
  return event.button === 0 && !event.modifiers?.shift && !event.modifiers?.alt && !event.modifiers?.ctrl;
}

export interface DiffSidePanelProps {
  report: WorkspaceDiffReport;
  width?: number;
  height?: number;
  isActive?: boolean;
  /** Dialog keys only when deliberately focused; modified panel keys work beside the composer. */
  focused?: boolean;
  onClose?: () => void;
  onFocus?: () => void;
  onBlur?: () => void;
  onNotice?: (message: string) => void;
  onChangeBase?: (base: WorkspaceDiffBase) => void;
  onCopy?: DiffCopyHandler;
}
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
  useKeybindings(
    {
      DiffPanel: {
        'app:cycleDiffBase': () => changeBase(),
        'diff:changeBase': () => changeBase(),
        'diff:scrollUp': stroke => {
          if (!props.focused && (stroke.alt || (!stroke.ctrl && !stroke.super))) return false;
          move(-1);
        },
        'diff:scrollDown': stroke => {
          if (!props.focused && (stroke.alt || (!stroke.ctrl && !stroke.super))) return false;
          move(1);
        },
      },
    },
    {isActive: () => props.isActive},
  );
  useKeybindings(
    {
      DiffDialog: {
        'diff:toggleGenerated': toggleGroup,
        'diff:copy': copyCurrent,
        'diff:previousFile': () => (expanded() ? setOffset(value => Math.max(0, value - 1)) : move(-1)),
        'diff:nextFile': () => (expanded() ? setOffset(value => Math.min(maxOffset(), value + 1)) : move(1)),
        'diff:previousSource': () => changeBase(-1),
        'diff:nextSource': () => changeBase(),
        'diff:open': () => {
          setExpanded(value => !value);
          setOffset(0);
        },
        'diff:back': () => {
          if (expanded()) {
            collapseToFiles();
            return true;
          }
          (props.onBlur ?? props.onClose)?.();
          return true;
        },
        'diff:pageUp': () =>
          expanded()
            ? setOffset(value => Math.max(0, value - Math.max(1, Math.floor(bodyRows() / 2))))
            : move(-listRows()),
        'diff:fullPageUp': () => (expanded() ? setOffset(value => Math.max(0, value - bodyRows())) : move(-listRows())),
        'diff:pageDown': () =>
          expanded()
            ? setOffset(value => Math.min(maxOffset(), value + Math.max(1, Math.floor(bodyRows() / 2))))
            : move(listRows()),
        'diff:fullPageDown': () =>
          expanded() ? setOffset(value => Math.min(maxOffset(), value + bodyRows())) : move(listRows()),
        'diff:top': () => (expanded() ? setOffset(0) : move(-files().length)),
        'diff:bottom': () => (expanded() ? setOffset(maxOffset()) : move(files().length)),
      },
    },
    {isActive: () => props.isActive && props.focused},
  );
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
  const footerRows = createMemo((): [FooterActionItem[], FooterActionItem[]] => {
    const width = inner();
    const hasFile = Boolean(file());
    if (!props.focused) {
      const line1: FooterActionItem[] = [
        {id: 'focus', keys: focusKey(), label: 'focus', onTrigger: props.onFocus},
        {id: 'source', keys: sourceKey(), label: tr('source', 'nguồn'), onTrigger: () => changeBase(1)},
      ];
      const line2: FooterActionItem[] = [
        {
          id: 'files',
          keys: `${scrollUpKey().split('/')[0]}/${scrollDownKey().split('/')[0]}`,
          label: tr('files', 'tệp'),
        },
      ];
      if (width >= 26) {
        line2.push({id: 'copy', label: tr('copy', 'sao chép'), disabled: !hasFile, onTrigger: copyCurrent});
      }
      return [line1, line2];
    }
    const arrows = `${prevFileKey().split('/')[0]}/${nextFileKey().split('/')[0]}`;
    if (expanded()) {
      const line1: FooterActionItem[] =
        width >= 36
          ? [
              {id: 'scroll', keys: `${arrows}/${pageKey().toLowerCase()}`, label: tr('scroll', 'cuộn')},
              {id: 'copy', keys: copyKey(), label: tr('copy', 'sao chép'), disabled: !hasFile, onTrigger: copyCurrent},
              {id: 'files', keys: backKey(), label: tr('files', 'tệp'), onTrigger: collapseToFiles},
            ]
          : width >= 28
            ? [
                {id: 'scroll', keys: arrows, label: tr('scroll', 'cuộn')},
                {
                  id: 'copy',
                  keys: copyKey(),
                  label: tr('copy', 'sao chép'),
                  disabled: !hasFile,
                  onTrigger: copyCurrent,
                },
                {id: 'files', keys: backKey(), label: tr('files', 'tệp'), onTrigger: collapseToFiles},
              ]
            : [
                {id: 'scroll', label: arrows},
                {id: 'copy', label: copyKey(), disabled: !hasFile, onTrigger: copyCurrent},
                {id: 'files', keys: backKey(), label: tr('files', 'tệp'), onTrigger: collapseToFiles},
              ];
      const line2: FooterActionItem[] =
        width >= 28
          ? [
              {id: 'source', keys: sourceKey(), label: tr('source', 'nguồn'), onTrigger: () => changeBase(1)},
              {id: 'prompt', keys: focusKey(), label: 'prompt', onTrigger: props.onBlur},
            ]
          : [{id: 'prompt', keys: focusKey(), label: 'prompt', onTrigger: props.onBlur}];
      return [line1, line2];
    }
    const line1: FooterActionItem[] =
      width >= 31
        ? [
            {id: 'files', keys: arrows, label: tr('files', 'tệp')},
            {
              id: 'open',
              keys: openKey(),
              label: tr('open', 'mở'),
              disabled: !hasFile,
              onTrigger: () => toggleExpanded(false),
            },
            {id: 'copy', keys: copyKey(), label: tr('copy', 'sao chép'), disabled: !hasFile, onTrigger: copyCurrent},
          ]
        : width >= 22
          ? [
              {id: 'files', keys: arrows, label: tr('files', 'tệp')},
              {id: 'open', label: openKey(), disabled: !hasFile, onTrigger: () => toggleExpanded(false)},
              {id: 'copy', keys: copyKey(), label: tr('copy', 'sao chép'), disabled: !hasFile, onTrigger: copyCurrent},
            ]
          : [
              {id: 'files', label: arrows},
              {id: 'open', label: openKey(), disabled: !hasFile, onTrigger: () => toggleExpanded(false)},
              {id: 'copy', label: copyKey(), disabled: !hasFile, onTrigger: copyCurrent},
            ];
    const line2: FooterActionItem[] =
      width >= 28
        ? [
            {id: 'source', keys: sourceKey(), label: tr('source', 'nguồn'), onTrigger: () => changeBase(1)},
            {id: 'prompt', keys: focusKey(), label: 'prompt', onTrigger: props.onBlur},
          ]
        : width >= 21
          ? [
              {id: 'source', label: sourceKey(), onTrigger: () => changeBase(1)},
              {id: 'prompt', keys: focusKey(), label: 'prompt', onTrigger: props.onBlur},
            ]
          : [{id: 'prompt', keys: focusKey(), label: 'prompt', onTrigger: props.onBlur}];
    return [line1, line2];
  });
  const pair = (left: string, right: string) => {
    const clean = safeText(left).replace(/\n/g, ' ');
    const available = Math.max(0, inner() - stringCells(right) - 1);
    if (stringCells(clean) <= available)
      return clean + ' '.repeat(inner() - stringCells(clean) - stringCells(right)) + right;
    let clipped = '';
    let remaining = Math.max(0, available - 1);
    for (const {segment} of graphemes.segment(clean)) {
      remaining -= stringCells(segment);
      if (remaining < 0) break;
      clipped += segment;
    }
    if (available > 0) clipped += '…';
    return clipped + ' '.repeat(Math.max(1, inner() - stringCells(clipped) - stringCells(right))) + right;
  };
  const fileStatus = () => (file() ? DIFF_FILE_STATUS_LABELS[file()!.status] : '');
  const fileStatusToken = () => (file() ? diffFileStatusStyles[file()!.status].token : 'foregroundMuted');
  const fileHeaderLeft = () => {
    const label = `${files().length ? selected() + 1 : 0}/${files().length} ${file()?.path ?? tr('Workspace diff', 'Thay đổi trong thư mục')}`;
    const right = fileStatus();
    if (!right) return safeText(label).replace(/\n/g, ' ');
    return pair(label, right).slice(0, -right.length);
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
            {pair(
              `${props.report.files.length} ${props.report.files.length === 1 ? 'file' : 'files'} changed +${props.report.totalAdditions} -${props.report.totalDeletions}`,
              `source: ${DIFF_BASE_LABELS[props.report.base ?? 'session']} ▾`,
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
