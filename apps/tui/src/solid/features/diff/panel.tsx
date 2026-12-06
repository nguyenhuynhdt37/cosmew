/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, mergeProps} from 'solid-js';
import {Box, Text} from '../../ui/primitives';
import type {WorkspaceDiffReport, WorkspaceDiffBase} from '@cosmew/sdk';
import {useKeybindings} from '../../contexts/keymap';
import {useBindingLabel} from '../../contexts/keymap';
import {useMouseTarget} from './mouse';
import {MouseRow} from './mouse';
import {DiffView, KeyHint, SectionHeader, TextLine} from '../../ui';
import {graphemes, safeText, stringCells} from '../../ui/text-line';
import {DiffFileList, useDiffFiles} from './file-list';
import {diffFileStatusStyles, diffLanguage, workspaceViewRows} from '../../../core/features/diff/logic';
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
import {
  DIFF_PANEL_WIDTH,
  DIFF_BASE_UNSUPPORTED,
  DIFF_BASE_LABELS,
  DIFF_FILE_STATUS_LABELS,
} from '../../../core/features/diff/logic';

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
}
/** Read-only current workspace pane. It never presents staged/unstaged layers as comparison bases. */
export function DiffSidePanel(input: DiffSidePanelProps) {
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
  const listRows = () => (expanded() ? 0 : Math.min(8, files().length, Math.max(1, rows() - 14)));
  const diffRows = createMemo(() => (file() ? workspaceViewRows(file()!) : []));
  const [physicalRows, setPhysicalRows] = createSignal(0);
  const listControls = () => (files().length > listRows() && !expanded() ? 2 : 0);
  const bodyRows = () =>
    Math.max(
      1,
      rows() - listRows() - listControls() - (group().count && !expanded() ? 1 : 0) - 9 - (baseNotice() ? 1 : 0),
    );
  const maxOffset = () => Math.max(0, physicalRows() - bodyRows());
  const move = (step: number) => {
    setIndex(value => Math.max(0, Math.min(files().length - 1, Math.min(value, files().length - 1) + step)));
    setOffset(0);
  };
  const changeBase = (direction = 1) => {
    if (!props.report.capabilities || !props.onChangeBase) {
      setBaseNotice(props.report.message ?? DIFF_BASE_UNSUPPORTED);
      return;
    }
    const bases: WorkspaceDiffBase[] = ['session', 'uncommitted', 'branch'];
    const start = bases.indexOf(props.report.base ?? 'session');
    const skipped: string[] = [];
    for (let step = 1; step <= bases.length; step++) {
      const next = bases[(start + direction * step + bases.length) % bases.length]!;
      const capability = props.report.capabilities[next];
      if (capability.available) {
        setIndex(0);
        setOffset(0);
        const message = skipped.length ? skipped.join('; ') : undefined;
        setBaseNotice(message);
        props.onChangeBase(next);
        return;
      }
      skipped.push(`${DIFF_BASE_LABELS[next]} unavailable: ${capability.reason ?? 'Unsupported'}`);
    }
    const reasons = [...new Set(bases.map(base => props.report.capabilities![base].reason ?? 'Unsupported'))];
    const message = reasons.length === 1 ? reasons[0]! : skipped.join('; ');
    setBaseNotice(message);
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
            setExpanded(false);
            setOffset(0);
          } else (props.onBlur ?? props.onClose)?.();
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
  const mouse = useMouseTarget(
    event => {
      if ('direction' in event) {
        props.onFocus?.();
        setOffset(value => Math.max(0, Math.min(maxOffset(), value + event.direction * 3)));
      } else props.onFocus?.();
    },
    () => props.isActive,
  );
  const focusKey = useBindingLabel('DiffPanel', 'diff:focus');
  const scrollUpKey = useBindingLabel('DiffPanel', 'diff:scrollUp');
  const scrollDownKey = useBindingLabel('DiffPanel', 'diff:scrollDown');
  const fileKey = useBindingLabel('DiffDialog', 'diff:nextFile');
  const openKey = useBindingLabel('DiffDialog', 'diff:open');
  const backKey = useBindingLabel('DiffDialog', 'diff:back');
  const blurKey = useBindingLabel('DiffPanel', 'diff:blur');
  const sourceKey = useBindingLabel('DiffPanel', 'app:cycleDiffBase');
  const pageKey = useBindingLabel('DiffDialog', 'diff:pageDown');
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
    const label = `${files().length ? selected() + 1 : 0}/${files().length} ${file()?.path ?? 'Workspace diff'}`;
    const right = fileStatus();
    if (!right) return safeText(label).replace(/\n/g, ' ');
    return pair(label, right).slice(0, -right.length);
  };
  return (
    <Box width={props.width} height={rows()} flexShrink={0} backgroundColor={ui.color('panel')} overflow="hidden">
      <Box width={1} flexDirection="column" flexShrink={0}>
        <Text>{Array(rows()).fill('│').join('\n')}</Text>
      </Box>
      <Box width={inner()} flexDirection="column" flexShrink={0}>
        <SectionHeader
          title={props.focused ? 'Diff · Focused' : 'Diff'}
          extra={
            <MouseRow isActive={props.isActive} onHighlight={props.onClose}>
              <Text color={ui.color('dim')}>✕</Text>
            </MouseRow>
          }
        />
        <MouseRow isActive={props.isActive} onHighlight={() => changeBase()}>
          <TextLine width={inner()} wrap="truncate-end">
            {pair(
              `${props.report.files.length} ${props.report.files.length === 1 ? 'file' : 'files'} changed +${props.report.totalAdditions} -${props.report.totalDeletions}`,
              `source: ${DIFF_BASE_LABELS[props.report.base ?? 'session']} ▾`,
            )}
          </TextLine>
        </MouseRow>
        <Text> </Text>
        {!expanded() ? (
          <DiffFileList
            group={{...group(), onToggle: toggleGroup}}
            files={files()}
            selected={selected()}
            rows={listRows()}
            width={inner()}
            isActive={props.isActive}
            onMove={step => {
              move(step);
              props.onFocus?.();
            }}
            onSelect={at => {
              setIndex(at);
              setOffset(0);
              props.onFocus?.();
            }}
          />
        ) : null}
        <Text> </Text>
        <Text color={ui.color('dim')}>{'─'.repeat(inner())}</Text>
        <Text wrap="truncate-end">
          <Text bold>{fileHeaderLeft()}</Text>
          {fileStatus() ? <Text color={color(fileStatusToken())}>{fileStatus()}</Text> : null}
        </Text>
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
                {props.report.message ?? (props.report.gitAvailable ? 'No changes' : 'Workspace diff unavailable')}
              </TextLine>
            )}
            {file()?.truncated || props.report.truncated ? (
              <TextLine width={inner()}>Diff truncated by workspace snapshot</TextLine>
            ) : null}
          </Box>
        </Box>
        {baseNotice() ? (
          <TextLine width={inner()} color={ui.color('dim')}>
            {baseNotice()!}
          </TextLine>
        ) : null}
        <Box width={inner()} overflow="hidden" flexShrink={0}>
          {props.focused ? (
            <KeyHint
              keys={fileKey()}
              label={`${expanded() ? 'scroll' : 'files'} · ${openKey()} ${expanded() ? 'list' : 'open'} · ${expanded() ? backKey() : blurKey()} ${expanded() ? 'back' : 'prompt'}`}
            />
          ) : (
            <KeyHint keys={focusKey()} label={`focus · ${sourceKey()} source`} />
          )}
        </Box>
        <Box width={inner()} overflow="hidden" flexShrink={0}>
          {props.focused ? (
            <KeyHint keys={sourceKey()} label={`source · ${pageKey()} scroll`} />
          ) : (
            <KeyHint keys={`${scrollUpKey().split('/')[0]}/${scrollDownKey().split('/')[0]}`} label="files" />
          )}
        </Box>
      </Box>
    </Box>
  );
}
