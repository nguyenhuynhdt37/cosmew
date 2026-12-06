/** @jsxImportSource @opentui/solid */
import {isRemoteClient} from '../../hooks/client-call';
import {createEffect, createMemo, createSignal, mergeProps, onCleanup, onMount, untrack, type Accessor} from 'solid-js';
import {Box, Text} from '../../ui/primitives';
import type {ToolResult, WorkspaceDiffReport, WorkspaceDiffBase} from '@cosmew/sdk';
import {useBindingLabel, useKeybindings, useKeymap} from '../../contexts/keymap';
import {useClient, useEvents} from '../../contexts/client';
import {useTerminalSize} from '../../contexts/terminal-size';
import {MouseRow, useMouseTarget} from './mouse';
import {useUiTheme} from '../../ui/ui-theme';
import {useTheme} from '../../contexts/theme';
import {
  DialogFrame,
  DiffView,
  KeyHint,
  LiveDialog,
  Rule,
  SectionHeader,
  TextLine,
  useDialogBodyRows,
  useDialogRows,
} from '../../ui';
import {DiffFileList, useDiffFiles} from './file-list';
import {
  DIFF_BASE_LABELS,
  DIFF_FILE_STATUS_LABELS,
  DIFF_LAYERS,
  type DiffLayer,
  changeReceipt,
  computeDiffDialogBodyLayout,
  diffFileStatusStyles,
  diffLanguage,
  resolveNextDiffBase,
  workspaceUnifiedDiff,
  workspaceViewRows,
  wrapDiffNotice,
} from '../../../core/features/diff/logic';
import {copyDiffText, type DiffCopyHandler} from './copy';
import {Truncate} from './truncate';
export * from '../../../core/features/diff/logic';
export * from './panel';
export interface ToolDiffProps {
  result?: ToolResult;
  expanded?: boolean;
  width?: number;
  /** Rows of a changed file before `… +N lines` (a created file previews 10, like the reference). */
  maxLines?: number;
}
/** Rows of a created file shown in the transcript before `… +N lines` (reference: `Wrote 60 lines` + 10 rows). */
export const NEW_FILE_PREVIEW_ROWS = 10;
export const UPDATE_PREVIEW_ROWS = 40;
/** The body under `⎿  Added 1 line, removed 1 line`: numbered rows with add/remove backgrounds. */
export function ToolDiff(input: ToolDiffProps) {
  const props = mergeProps({expanded: false}, input);
  const {color} = useTheme();
  const ui = useUiTheme();
  const receipt = createMemo(() => changeReceipt(props.result));
  const rowWidth = () => Math.max(8, props.width ?? 80);
  return (
    <Box flexDirection="column" width={props.width} minWidth={0}>
      {receipt().partial ? <Text color={color('error')}>Partially applied</Text> : null}
      {receipt().details.map(detail => (
        <TextLine width={props.width}>{detail}</TextLine>
      ))}
      {receipt().changes.map(change => (
        <Box flexDirection="column">
          {receipt().changes.length > 1 ? (
            <TextLine width={props.width} color={ui.color('path')}>{`${change.path} · ${change.action}`}</TextLine>
          ) : null}
          {change.action === 'delete' ? null : (
            <DiffView
              diff={change.diff}
              width={rowWidth()}
              language={diffLanguage(change.path)}
              variant={change.action === 'add' ? 'new' : 'update'}
              windowRows={props.expanded}
              tailLines={props.maxLines === undefined ? 0 : Math.floor(props.maxLines / 2)}
              maxLines={
                props.expanded
                  ? undefined
                  : (props.maxLines ?? (change.action === 'add' ? NEW_FILE_PREVIEW_ROWS : UPDATE_PREVIEW_ROWS))
              }
            />
          )}
        </Box>
      ))}
      {receipt().diagnostics.map(diagnostic => (
        <TextLine color={color('error')} width={props.width}>
          {diagnostic}
        </TextLine>
      ))}
      {!receipt().changes.length ? (
        <Truncate
          text={props.result?.content ?? 'Proposed change · awaiting result'}
          maxLines={4}
          expanded={props.expanded}
          width={props.width}
        />
      ) : null}
    </Box>
  );
}
export function useDiff(open: boolean | Accessor<boolean> = false, initialBase: WorkspaceDiffBase = 'uncommitted') {
  const client = useClient();
  let base: WorkspaceDiffBase = initialBase;
  let toolsEnabled = client.toolsEnabled();
  let generation = 0;
  let pending = false;
  let session = client.activeSession()?.id;
  let remoteReport: WorkspaceDiffReport | undefined;
  const read = (): WorkspaceDiffReport => {
    try {
      if (!isRemoteClient(client)) return client.getWorkspaceDiff({base: base});
      if (remoteReport) return remoteReport;
      throw new Error('Loading diff…');
    } catch {
      return {
        workspace: '',
        gitAvailable: false,
        state: 'error',
        message: 'Workspace diff unavailable',
        files: [],
        totalAdditions: 0,
        totalDeletions: 0,
      };
    }
  };
  const [report, setReport] = createSignal(read());
  const [error, setError] = createSignal<string>();
  const refresh = async (nextBase: WorkspaceDiffBase = base) => {
    base = nextBase;
    const request = ++generation;
    const sessionId = client.activeSession()?.id;
    pending = true;
    // Keep the inspected source/capabilities until its replacement is ready.
    setReport(previous => (previous.files.length ? previous : {...previous, message: 'Loading diff…'}));
    try {
      const next = await client.refreshWorkspaceDiff({base: nextBase});
      if (request !== generation || client.activeSession()?.id !== sessionId) return;
      remoteReport = next;
      setReport(next);
      setError(undefined);
    } catch (cause) {
      if (request !== generation || client.activeSession()?.id !== sessionId) return;
      const message = cause instanceof Error ? cause.message : 'Workspace diff refresh failed';
      setError(message);
      setReport({...read(), state: 'error', message, files: [], totalAdditions: 0, totalDeletions: 0});
    } finally {
      if (request === generation) pending = false;
    }
  };
  const reconcile = () => {
    const current = client.activeSession()?.id;
    const enabled = client.toolsEnabled();
    const consentChanged = toolsEnabled !== enabled;
    const changed = session !== current || consentChanged;
    if (session !== current) base = initialBase;
    session = current;
    toolsEnabled = enabled;
    // A consent transition invalidates even a refresh that already captured a denied SDK report.
    if (changed) {
      remoteReport = undefined;
      generation++;
      pending = false;
    }
    if (!pending) setReport(read());
    if (changed) {
      setError(undefined);
      // A hidden pane must not compete with an in-flight /review refresh on session changes.
      // Consent changes still refresh to replace a cached denial.
      if (enabled && ((typeof open === 'function' ? open() : open) || consentChanged)) void refresh();
    }
  };
  useEvents({reactive: reconcile});
  onMount(reconcile);
  onCleanup(() => {
    generation++;
  });
  createEffect(() => {
    if (typeof open === 'function' ? open() : open) untrack(() => void refresh());
  });
  return {report, error, refresh};
}
export interface DiffProps {
  report: WorkspaceDiffReport;
  width?: number;
  maxLines?: number;
  listRows?: number;
  isActive?: boolean;
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  layer?: DiffLayer;
  onLayerChange?: (layer: DiffLayer) => void;
  showHeader?: boolean;
  showFooter?: boolean;
  onRefresh?: () => void;
  onCopy?: (text: string) => void;
}
/** Workspace /diff view; host owns clipboard and overlay lifecycle. */
export function Diff(input: DiffProps) {
  const props = mergeProps({maxLines: 30, isActive: false, showHeader: true, showFooter: true}, input);
  const {color} = useTheme();
  const [localLayer, setLocalLayer] = createSignal<DiffLayer>('all');
  const layer = () => props.layer ?? localLayer();
  const [index, setIndex] = createSignal(0);
  const [offset, updateOffset] = createSignal(0);
  const setOffset = (value: number | ((previous: number) => number)): void => {
    updateOffset(value);
  };
  const setLayer = (next: DiffLayer) => {
    if (props.layer === undefined) setLocalLayer(next);
    props.onLayerChange?.(next);
    setIndex(0);
    setOffset(0);
  };
  const [localExpanded, updateExpanded] = createSignal(false);
  const expanded = () => props.expanded ?? localExpanded();
  const setExpanded = (value: boolean | ((previous: boolean) => boolean)): void => {
    const next = typeof value === 'function' ? value(expanded()) : value;
    if (props.expanded === undefined) updateExpanded(next);
    props.onExpandedChange?.(next);
  };
  const layered = createMemo(() => props.report.files.filter(item => layer() === 'all' || item.layer === layer()));
  const {files, group, toggle} = useDiffFiles(layered);
  const toggleGroup = () => {
    toggle();
    setIndex(0);
    setOffset(0);
  };
  const selected = () => Math.min(index(), Math.max(0, files().length - 1));
  const file = () => files()[selected()];
  const diffRows = createMemo(() => (file() ? workspaceViewRows(file()!) : []));
  const [physicalRows, setPhysicalRows] = createSignal(0);
  const start = () => Math.min(offset(), Math.max(0, physicalRows() - props.maxLines));
  const maxStart = () => Math.max(0, physicalRows() - props.maxLines);
  const pageSize = () => props.listRows ?? 8;
  const goFile = (step: number) => {
    setIndex(value => Math.max(0, Math.min(files().length - 1, Math.min(value, files().length - 1) + step)));
    setOffset(0);
  };
  const goSource = (step: number) => {
    setLayer(DIFF_LAYERS[(DIFF_LAYERS.indexOf(layer()) + step + DIFF_LAYERS.length) % DIFF_LAYERS.length]!);
  };
  useKeymap({expand: () => setExpanded(value => !value)}, {isActive: () => props.isActive});
  // DiffDialog keys: ↑/↓ and J/K pick a file, ←/→ the source, Enter shows the whole file, PgUp/PgDn/Space/B page, G/g ends.
  useKeybindings(
    {
      DiffDialog: {
        'diff:toggleGenerated': toggleGroup,
        ...Object.fromEntries(
          DIFF_LAYERS.map(target => [
            `diff:${target}`,
            () => {
              setLayer(target);
            },
          ]),
        ),
        'diff:refresh': () => props.onRefresh?.(),
        'diff:copy': () => {
          if (file()) props.onCopy?.(`${file()!.path}\n${workspaceUnifiedDiff(file()!)}`);
        },
        'diff:previousFile': () => (expanded() ? setOffset(Math.max(0, start() - 1)) : goFile(-1)),
        'diff:nextFile': () => (expanded() ? setOffset(Math.min(maxStart(), start() + 1)) : goFile(1)),
        'diff:previousSource': () => goSource(-1),
        'diff:nextSource': () => goSource(1),
        'diff:open': () => {
          setExpanded(value => !value);
          setOffset(0);
        },
        'diff:back': () => {
          if (!expanded()) return false;
          setExpanded(false);
          setOffset(0);
          return true;
        },
        'diff:pageUp': () =>
          expanded()
            ? setOffset(Math.max(0, start() - Math.max(1, Math.floor(props.maxLines / 2))))
            : goFile(-pageSize()),
        'diff:fullPageUp': () => (expanded() ? setOffset(Math.max(0, start() - props.maxLines)) : goFile(-pageSize())),
        'diff:pageDown': () =>
          expanded()
            ? setOffset(Math.min(maxStart(), start() + Math.max(1, Math.floor(props.maxLines / 2))))
            : goFile(pageSize()),
        'diff:fullPageDown': () =>
          expanded() ? setOffset(Math.min(maxStart(), start() + props.maxLines)) : goFile(pageSize()),
        'diff:top': () => (expanded() ? setOffset(0) : goFile(-files().length)),
        'diff:bottom': () => (expanded() ? setOffset(maxStart()) : goFile(files().length)),
      },
    },
    {isActive: () => props.isActive},
  );
  const mouse = useMouseTarget(
    event => {
      if ('direction' in event) setOffset(value => Math.max(0, Math.min(maxStart(), value + event.direction * 3)));
    },
    () => props.isActive,
  );
  const fileKeys = useBindingLabel('DiffDialog', 'diff:nextFile');
  const sourceKeys = useBindingLabel('DiffDialog', 'diff:nextSource');
  const pageKeys = useBindingLabel('DiffDialog', 'diff:pageDown');
  const openKeys = useBindingLabel('DiffDialog', 'diff:open');
  const backKeys = useBindingLabel('DiffDialog', 'diff:back');
  const dialogWidth = () => props.width ?? 80;
  const additions = () => files().reduce((n, item) => n + item.additions, 0);
  const deletions = () => files().reduce((n, item) => n + item.deletions, 0);
  return (
    <Box width={props.width} minWidth={0} flexDirection="column">
      {props.showHeader ? (
        <MouseRow isActive={props.isActive} onHighlight={() => goSource(1)}>
          <Box width={dialogWidth()} flexDirection="column" minWidth={0}>
            <SectionHeader
              title={`/diff · ${layer()}`}
              extra={
                <Text color={color('foregroundMuted')} wrap="truncate-end">
                  {` ${files().length} files `}
                  <Text color={color('diffAdded')}>{`+${additions()}`}</Text>{' '}
                  <Text color={color('diffRemoved')}>{`-${deletions()}`}</Text>
                  {props.report.truncated ? ' · bounded' : ''}
                </Text>
              }
            />
          </Box>
        </MouseRow>
      ) : null}
      {!expanded() ? (
        <DiffFileList
          group={{...group(), onToggle: toggleGroup}}
          files={files()}
          selected={selected()}
          rows={props.listRows}
          width={dialogWidth()}
          isActive={props.isActive}
          onMove={goFile}
          onSelect={at => {
            setIndex(at);
            setOffset(0);
          }}
        />
      ) : null}
      {file() ? (
        <>
          <Rule width={dialogWidth()} />
          <Text wrap="truncate-end">
            <Text bold>{`${selected() + 1}/${files().length} ${file()!.path}`}</Text>
            {file()!.oldPath ? <Text color={color('foregroundMuted')}>{` ← ${file()!.oldPath}`}</Text> : null}
            <Text color={color(diffFileStatusStyles[file()!.status].token)}>
              {` · ${DIFF_FILE_STATUS_LABELS[file()!.status]}`}
            </Text>
            {file()!.layer ? <Text color={color('foregroundMuted')}>{` · ${file()!.layer}`}</Text> : null}
            {file()!.binary ? <Text color={color('foregroundMuted')}> · binary</Text> : null}
            {file()!.truncated ? <Text color={color('foregroundMuted')}> · bounded</Text> : null}
          </Text>
          <Box ref={mouse} flexDirection="column">
            <DiffView
              lines={diffRows()}
              width={dialogWidth()}
              offset={offset()}
              viewportRows={props.maxLines}
              onRowCount={setPhysicalRows}
              showHunks
              language={diffLanguage(file()!.path)}
            />
            {!file()!.lines.length ? <Text>Empty or binary diff</Text> : null}
          </Box>
        </>
      ) : (
        <TextLine width={props.width}>
          {props.report.message ??
            (props.report.gitAvailable
              ? 'No changes in this view'
              : `Workspace diff unavailable (${props.report.state ?? 'unknown'})`)}
        </TextLine>
      )}
      {props.showFooter ? (
        <Box width={props.width} overflow="hidden" flexShrink={0}>
          <KeyHint
            keys={fileKeys()}
            label={`${expanded() ? 'scroll' : 'files'} · ${sourceKeys()} source · ${openKeys()} open · ${backKeys()} back · ${pageKeys()} scroll`}
          />
        </Box>
      ) : null}
    </Box>
  );
}

export interface DiffDialogProps {
  width: number;
  onClose?: () => void;
  onNotice?: (text: string) => void;
  initialBase?: WorkspaceDiffBase;
  onCopy?: DiffCopyHandler;
}

function DiffDialogBody(props: {
  report: WorkspaceDiffReport;
  width: number;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  layer: DiffLayer;
  onLayerChange: (layer: DiffLayer) => void;
  onRefresh: () => void;
  onCopy: (text: string) => void;
}) {
  const available = useDialogBodyRows();
  const filteredCount = () =>
    props.report.files.filter(item => props.layer === 'all' || item.layer === props.layer).length;
  const hasGenerated = () =>
    props.report.files.some(
      item => (props.layer === 'all' || item.layer === props.layer) && item.path.startsWith('tests/generated/'),
    );
  const layout = () =>
    computeDiffDialogBodyLayout({
      availableRows: available(),
      fileCount: filteredCount(),
      hasFile: filteredCount() > 0,
      hasGeneratedGroup: hasGenerated(),
      expanded: props.expanded,
    });
  return (
    <Box flexDirection="column" width={props.width} maxHeight={available()} overflow="hidden" flexShrink={0}>
      <Diff
        report={props.report}
        width={props.width}
        maxLines={layout().maxLines}
        listRows={layout().listRows}
        isActive
        expanded={props.expanded}
        onExpandedChange={props.onExpandedChange}
        layer={props.layer}
        onLayerChange={props.onLayerChange}
        showHeader={false}
        showFooter={false}
        onRefresh={props.onRefresh}
        onCopy={props.onCopy}
      />
    </Box>
  );
}

/** Full-width workspace diff dialog for narrow terminals (< 110 columns). */
export function DiffDialog(props: DiffDialogProps) {
  const terminal = useTerminalSize();
  const parentRows = useDialogRows();
  const {color} = useTheme();
  const ui = useUiTheme();
  const diff = useDiff(true, props.initialBase ?? 'uncommitted');
  const [expanded, setExpanded] = createSignal(false);
  const [layer, setLayer] = createSignal<DiffLayer>('all');
  const [requestedBase, setRequestedBase] = createSignal<WorkspaceDiffBase>(props.initialBase ?? 'uncommitted');
  const [baseNotice, setBaseNotice] = createSignal<string>();

  const dialogRows = () => parentRows() ?? (terminal().rows > 0 ? terminal().rows : 24);
  const dialogWidth = () => Math.max(1, Math.min(props.width, terminal().columns || props.width));
  const innerWidth = () => Math.max(1, dialogWidth() - 2);
  const effectiveBase = () => diff.report().base ?? requestedBase();
  const noticeLines = createMemo(() => wrapDiffNotice(baseNotice(), innerWidth()));

  const changeBase = (direction: 1 | -1 = 1) => {
    const resolution = resolveNextDiffBase({...diff.report(), base: effectiveBase()}, direction, true);
    setBaseNotice(resolution.notice);
    if (!resolution.base) return;
    setRequestedBase(resolution.base);
    void diff.refresh(resolution.base);
  };
  const cycleLayer = (step = 1) => {
    setLayer(DIFF_LAYERS[(DIFF_LAYERS.indexOf(layer()) + step + DIFF_LAYERS.length) % DIFF_LAYERS.length]!);
  };

  // Register outer DiffDialog/DiffPanel handlers before rendering <Diff> so expanded detail Escape runs first.
  useKeybindings({
    DiffDialog: {
      'diff:back': () => {
        props.onClose?.();
        return true;
      },
    },
    DiffPanel: {
      'app:cycleDiffBase': () => changeBase(1),
      'diff:changeBase': () => changeBase(1),
    },
  });

  const handleCopy = (text: string) => {
    void copyDiffText(
      text,
      props.onCopy,
      () => props.onNotice?.('Copied diff to clipboard.'),
      () => props.onNotice?.('Clipboard unavailable.'),
    );
  };

  const footerHint = () => {
    const width = innerWidth();
    if (expanded()) {
      if (width >= 54) return '↑/↓/pgdn scroll · c copy · r refresh · ctrl+x b · esc files';
      if (width >= 40) return '↑/↓/pgdn scroll · c copy · r · esc files';
      return '↑/↓/pgdn scroll · c copy · esc files';
    }
    if (width >= 72) return '↑/↓ files · enter open · c copy · r refresh · ctrl+x b source · esc close';
    if (width >= 50) return '↑/↓ files · enter open · c copy · ctrl+x b · esc';
    return '↑/↓ · enter · c copy · ctrl+x b · esc';
  };

  return (
    <LiveDialog rows={dialogRows()}>
      <DialogFrame
        width={dialogWidth()}
        header={{title: 'Diff'}}
        headerExtra={
          <Box columnGap={1} flexShrink={0}>
            <Text color={color('foregroundMuted')} wrap="truncate-end">
              {`${diff.report().files.length} ${diff.report().files.length === 1 ? 'file' : 'files'} `}
              <Text color={color('diffAdded')}>{`+${diff.report().totalAdditions}`}</Text>{' '}
              <Text color={color('diffRemoved')}>{`-${diff.report().totalDeletions}`}</Text>
              {diff.report().truncated ? ' · bounded' : ''}
            </Text>
            {props.onClose ? (
              <MouseRow onHighlight={props.onClose}>
                <Text color={ui.color('dim')}>✕</Text>
              </MouseRow>
            ) : null}
          </Box>
        }
        subject={
          <>
            <Box width={innerWidth()} justifyContent="space-between" flexShrink={0}>
              <MouseRow onHighlight={() => cycleLayer(1)}>
                <Text color={color('foregroundMuted')} wrap="truncate-end">
                  {`layer: ${layer()}`}
                </Text>
              </MouseRow>
              <MouseRow onHighlight={() => changeBase(1)}>
                <Text color={color('foregroundMuted')} wrap="truncate-end">
                  {`source: ${DIFF_BASE_LABELS[effectiveBase()]} ▾`}
                </Text>
              </MouseRow>
            </Box>
            {noticeLines().map(line => (
              <Text wrap="truncate-end" color={color('warning')}>
                {line}
              </Text>
            ))}
          </>
        }
        body={
          <DiffDialogBody
            report={diff.report()}
            width={innerWidth()}
            expanded={expanded()}
            onExpandedChange={setExpanded}
            layer={layer()}
            onLayerChange={setLayer}
            onRefresh={() => {
              setBaseNotice(undefined);
              void diff.refresh();
            }}
            onCopy={handleCopy}
          />
        }
        footer={
          <Box width={innerWidth()} height={1} overflow="hidden" flexShrink={0}>
            <KeyHint keys="" label={footerHint()} />
          </Box>
        }
      />
    </LiveDialog>
  );
}
