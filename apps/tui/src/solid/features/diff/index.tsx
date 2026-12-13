/** @jsxImportSource @opentui/solid */
import {useTranslateText} from '../../contexts/ui-language';
import type {MouseEvent} from '@opentui/core';
import {isRemoteClient} from '../../hooks/client-call';
import {
  Show,
  createEffect,
  createMemo,
  createSignal,
  mergeProps,
  onCleanup,
  onMount,
  untrack,
  type Accessor,
} from 'solid-js';
import {Box, Text} from '../../ui/primitives';
import type {ToolResult, WorkspaceDiffBase, WorkspaceDiffFile, WorkspaceDiffReport} from '@cosmew/sdk';
import {useInputEnabled} from '../../contexts/input-scope';
import {useBindingLabel, useKeybindings, useKeymap} from '../../contexts/keymap';
import {useClient, useEvents} from '../../contexts/client';
import {useTerminalSize} from '../../contexts/terminal-size';
import {MouseRow, useMouseTarget} from './mouse';
import {useUiTheme} from '../../ui/ui-theme';
import {useTheme} from '../../contexts/theme';
import {
  ClickableFooterBar,
  DialogFrame,
  DiffView,
  KeyHint,
  LiveDialog,
  PillBar,
  Rule,
  SectionHeader,
  TextLine,
  useDialogBodyRows,
  useDialogRows,
  type ActionPill,
  type FooterActionItem,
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
  const tr = useTranslateText();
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
          text={props.result?.content ?? tr('Proposed change · awaiting result', 'Thay đổi đề xuất · đang chờ kết quả')}
          maxLines={4}
          expanded={props.expanded}
          width={props.width}
        />
      ) : null}
    </Box>
  );
}
export function useDiff(open: boolean | Accessor<boolean> = false, initialBase: WorkspaceDiffBase = 'uncommitted') {
  const tr = useTranslateText();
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
      throw new Error(tr('Loading diff…', 'Đang tải thay đổi…'));
    } catch {
      return {
        workspace: '',
        gitAvailable: false,
        state: 'error',
        message: tr('Workspace diff unavailable', 'Không thể xem thay đổi trong thư mục'),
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
    setReport(previous =>
      previous.files.length ? previous : {...previous, message: tr('Loading diff…', 'Đang tải thay đổi…')},
    );
    try {
      const next = await client.refreshWorkspaceDiff({base: nextBase});
      if (request !== generation || client.activeSession()?.id !== sessionId) return;
      remoteReport = next;
      setReport(next);
      setError(undefined);
    } catch (cause) {
      if (request !== generation || client.activeSession()?.id !== sessionId) return;
      const message =
        cause instanceof Error ? cause.message : tr('Workspace diff refresh failed', 'Không làm mới được thay đổi');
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
function isPrimaryClick(event: MouseEvent): boolean {
  return event.button === 0 && !event.modifiers?.shift && !event.modifiers?.alt && !event.modifiers?.ctrl;
}

interface DiffControllerActions {
  copyCurrent: () => void;
  hasFile: Accessor<boolean>;
  resetSelection: () => void;
}

function DiffFileHeader(props: {
  file: WorkspaceDiffFile;
  selectedIndex: number;
  totalFiles: number;
  onToggle?: (event: MouseEvent) => void;
}) {
  const {color} = useTheme();
  return (
    <Box flexShrink={0} minWidth={0} onMouseDown={props.onToggle}>
      <Text wrap="truncate-end">
        <Text bold>{`${props.selectedIndex + 1}/${props.totalFiles} ${props.file.path}`}</Text>
        {props.file.oldPath ? <Text color={color('foregroundMuted')}>{` ← ${props.file.oldPath}`}</Text> : null}
        <Text color={color(diffFileStatusStyles[props.file.status].token)}>
          {` · ${DIFF_FILE_STATUS_LABELS[props.file.status]}`}
        </Text>
        {props.file.layer ? <Text color={color('foregroundMuted')}>{` · ${props.file.layer}`}</Text> : null}
        {props.file.binary ? <Text color={color('foregroundMuted')}> · binary</Text> : null}
        {props.file.truncated ? <Text color={color('foregroundMuted')}> · bounded</Text> : null}
      </Text>
    </Box>
  );
}

export interface DiffProps {
  report: WorkspaceDiffReport;
  width?: number;
  maxLines?: number;
  listRows?: number;
  sideBySide?: boolean;
  isActive?: boolean;
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  layer?: DiffLayer;
  onLayerChange?: (layer: DiffLayer) => void;
  showHeader?: boolean;
  showFooter?: boolean;
  onRefresh?: () => void;
  onCopy?: (text: string) => void;
  onActions?: (actions: DiffControllerActions | undefined) => void;
}
/** Workspace /diff view; host owns clipboard and overlay lifecycle. */
export function Diff(input: DiffProps) {
  const tr = useTranslateText();
  const props = mergeProps({maxLines: 30, isActive: false, showHeader: true, showFooter: true}, input);
  const {color} = useTheme();
  const ui = useUiTheme();
  const inputEnabled = useInputEnabled(() => props.isActive);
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
  const copyCurrent = () => {
    const current = file();
    if (current) props.onCopy?.(`${current.path}\n${workspaceUnifiedDiff(current)}`);
  };
  const resetSelection = () => {
    setIndex(0);
    setOffset(0);
  };
  onMount(() => {
    props.onActions?.({
      copyCurrent,
      hasFile: () => Boolean(file()),
      resetSelection,
    });
  });
  onCleanup(() => {
    props.onActions?.(undefined);
  });
  const toggleExpandedFromClick = (event: MouseEvent) => {
    if (!isPrimaryClick(event)) return;
    event.stopPropagation();
    if (!inputEnabled()) return;
    if (!file() && !expanded()) return;
    setExpanded(value => !value);
    setOffset(0);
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
        'diff:copy': copyCurrent,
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
  const isSideBySide = () => Boolean(props.sideBySide) && !expanded() && files().length > 0 && dialogWidth() >= 64;
  const listWidth = () => Math.max(30, Math.min(44, Math.floor(dialogWidth() * 0.36)));
  const diffWidth = () => Math.max(24, dialogWidth() - listWidth() - 3);
  const rightBoxWidth = () => Math.max(26, dialogWidth() - listWidth() - 1);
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
                  {` ${files().length} ${tr('files', 'tệp')} `}
                  <Text color={color('diffAdded')}>{`+${additions()}`}</Text>{' '}
                  <Text color={color('diffRemoved')}>{`-${deletions()}`}</Text>
                  {props.report.truncated ? tr(' · bounded', ' · đã giới hạn') : ''}
                </Text>
              }
            />
          </Box>
        </MouseRow>
      ) : null}
      <Show
        when={isSideBySide()}
        fallback={
          <>
            <Show when={!expanded()}>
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
            </Show>
            <Show
              when={file()}
              fallback={
                <TextLine width={props.width}>
                  {props.report.message ??
                    (props.report.gitAvailable
                      ? tr('No changes in this view', 'Không có thay đổi trong mục này')
                      : `${tr('Workspace diff unavailable', 'Không thể xem thay đổi trong thư mục')} (${props.report.state ?? 'unknown'})`)}
                </TextLine>
              }
            >
              {current => (
                <>
                  <Rule width={dialogWidth()} />
                  <DiffFileHeader
                    file={current()}
                    selectedIndex={selected()}
                    totalFiles={files().length}
                    onToggle={toggleExpandedFromClick}
                  />
                  <Box ref={mouse} flexDirection="column">
                    <DiffView
                      lines={diffRows()}
                      width={dialogWidth()}
                      offset={offset()}
                      viewportRows={props.maxLines}
                      onRowCount={setPhysicalRows}
                      showHunks
                      language={diffLanguage(current().path)}
                    />
                    <Show when={!current().lines.length}>
                      <Text>{tr('Empty or binary diff', 'Diff rỗng hoặc là tệp nhị phân')}</Text>
                    </Show>
                  </Box>
                </>
              )}
            </Show>
          </>
        }
      >
        <Box flexDirection="row" columnGap={1} width={dialogWidth()} minWidth={0}>
          <Box flexDirection="column" width={listWidth()} minWidth={0} flexShrink={0}>
            <DiffFileList
              group={{...group(), onToggle: toggleGroup}}
              files={files()}
              selected={selected()}
              rows={props.listRows}
              width={listWidth()}
              isActive={props.isActive}
              onMove={goFile}
              onSelect={at => {
                setIndex(at);
                setOffset(0);
              }}
            />
          </Box>
          <Box
            flexDirection="column"
            width={rightBoxWidth()}
            minWidth={0}
            flexShrink={0}
            paddingLeft={1}
            borderLeft
            borderTop={false}
            borderBottom={false}
            borderRight={false}
            borderStyle="single"
            borderColor={ui.color('dim')}
          >
            <Show when={file()}>
              {current => (
                <>
                  <DiffFileHeader
                    file={current()}
                    selectedIndex={selected()}
                    totalFiles={files().length}
                    onToggle={toggleExpandedFromClick}
                  />
                  <Rule width={diffWidth()} />
                  <Box ref={mouse} flexDirection="column" width={diffWidth()} minWidth={0}>
                    <DiffView
                      lines={diffRows()}
                      width={diffWidth()}
                      offset={offset()}
                      viewportRows={props.maxLines}
                      onRowCount={setPhysicalRows}
                      showHunks
                      language={diffLanguage(current().path)}
                    />
                    <Show when={!current().lines.length}>
                      <Text>{tr('Empty or binary diff', 'Diff rỗng hoặc là tệp nhị phân')}</Text>
                    </Show>
                  </Box>
                </>
              )}
            </Show>
          </Box>
        </Box>
      </Show>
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
  dialogWidth: number;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  layer: DiffLayer;
  onLayerChange: (layer: DiffLayer) => void;
  onRefresh: () => void;
  onCopy: (text: string) => void;
  onActions: (actions: DiffControllerActions | undefined) => void;
}) {
  const available = useDialogBodyRows();
  const filteredCount = () =>
    props.report.files.filter(item => props.layer === 'all' || item.layer === props.layer).length;
  const hasGenerated = () =>
    props.report.files.some(
      item => (props.layer === 'all' || item.layer === props.layer) && item.path.startsWith('tests/generated/'),
    );
  const sideBySide = () => props.dialogWidth >= 96 && !props.expanded && available() >= 12 && filteredCount() > 0;
  const layout = () => {
    if (sideBySide()) {
      const generatedRows = hasGenerated() ? 1 : 0;
      return {
        listRows: Math.max(1, available() - 2 - generatedRows),
        maxLines: Math.max(1, available() - 2),
      };
    }
    return computeDiffDialogBodyLayout({
      availableRows: available(),
      fileCount: filteredCount(),
      hasFile: filteredCount() > 0,
      hasGeneratedGroup: hasGenerated(),
      expanded: props.expanded,
    });
  };
  return (
    <Box flexDirection="column" width={props.width} maxHeight={available()} overflow="hidden" flexShrink={0}>
      <Diff
        report={props.report}
        width={props.width}
        maxLines={layout().maxLines}
        listRows={layout().listRows}
        sideBySide={sideBySide()}
        isActive
        expanded={props.expanded}
        onExpandedChange={props.onExpandedChange}
        layer={props.layer}
        onLayerChange={props.onLayerChange}
        showHeader={false}
        showFooter={false}
        onRefresh={props.onRefresh}
        onCopy={props.onCopy}
        onActions={props.onActions}
      />
    </Box>
  );
}

/** Full-width workspace diff dialog for narrow terminals (< 110 columns) and standalone wide views. */
export function DiffDialog(props: DiffDialogProps) {
  const tr = useTranslateText();
  const terminal = useTerminalSize();
  const parentRows = useDialogRows();
  const {color} = useTheme();
  const ui = useUiTheme();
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
    {
      id: 'copy',
      label: tr('Copy', 'Sao chép'),
      disabled: !hasSelectedFile(),
      onTrigger: handleCopyCurrent,
    },
    {
      id: 'refresh',
      label: tr('Refresh', 'Làm mới'),
      onTrigger: handleRefresh,
    },
    {
      id: 'toggle-full',
      label: expanded() ? tr('Files', 'Tệp') : tr('Full', 'Xem hết'),
      disabled: !expanded() && !hasSelectedFile(),
      onTrigger: toggleExpanded,
    },
  ]);

  const footerItems = createMemo<FooterActionItem[]>(() => {
    const width = innerWidth();
    const canCopy = hasSelectedFile();
    if (expanded()) {
      const backToFiles = () => {
        setExpanded(false);
      };
      if (width >= 54) {
        return [
          {id: 'scroll', keys: '↑/↓/pgdn', label: tr('scroll', 'cuộn')},
          {id: 'copy', keys: 'c', label: tr('copy', 'sao chép'), disabled: !canCopy, onTrigger: handleCopyCurrent},
          {id: 'refresh', keys: 'r', label: tr('refresh', 'làm mới'), onTrigger: handleRefresh},
          {id: 'source', label: 'ctrl+x b', onTrigger: () => changeBase(1)},
          {id: 'files', keys: 'esc', label: tr('files', 'tệp'), onTrigger: backToFiles},
        ];
      }
      if (width >= 40) {
        return [
          {id: 'scroll', keys: '↑/↓/pgdn', label: tr('scroll', 'cuộn')},
          {id: 'copy', keys: 'c', label: tr('copy', 'sao chép'), disabled: !canCopy, onTrigger: handleCopyCurrent},
          {id: 'refresh', label: 'r', onTrigger: handleRefresh},
          {id: 'files', keys: 'esc', label: tr('files', 'tệp'), onTrigger: backToFiles},
        ];
      }
      return [
        {id: 'scroll', keys: '↑/↓/pgdn', label: tr('scroll', 'cuộn')},
        {id: 'copy', keys: 'c', label: tr('copy', 'sao chép'), disabled: !canCopy, onTrigger: handleCopyCurrent},
        {id: 'files', keys: 'esc', label: tr('files', 'tệp'), onTrigger: backToFiles},
      ];
    }
    const openFull = () => {
      if (!hasSelectedFile()) return;
      setExpanded(true);
    };
    if (width >= 72) {
      return [
        {id: 'files', keys: '↑/↓', label: tr('files', 'tệp')},
        {id: 'open', keys: 'enter', label: tr('open', 'mở'), disabled: !canCopy, onTrigger: openFull},
        {id: 'copy', keys: 'c', label: tr('copy', 'sao chép'), disabled: !canCopy, onTrigger: handleCopyCurrent},
        {id: 'refresh', keys: 'r', label: tr('refresh', 'làm mới'), onTrigger: handleRefresh},
        {id: 'source', keys: 'ctrl+x b', label: tr('source', 'nguồn'), onTrigger: () => changeBase(1)},
        {id: 'close', keys: 'esc', label: tr('close', 'đóng'), onTrigger: props.onClose},
      ];
    }
    if (width >= 50) {
      return [
        {id: 'files', keys: '↑/↓', label: tr('files', 'tệp')},
        {id: 'open', keys: 'enter', label: tr('open', 'mở'), disabled: !canCopy, onTrigger: openFull},
        {id: 'copy', keys: 'c', label: tr('copy', 'sao chép'), disabled: !canCopy, onTrigger: handleCopyCurrent},
        {id: 'source', label: 'ctrl+x b', onTrigger: () => changeBase(1)},
        {id: 'close', label: 'esc', onTrigger: props.onClose},
      ];
    }
    return [
      {id: 'files', label: '↑/↓'},
      {id: 'open', label: 'enter', disabled: !canCopy, onTrigger: openFull},
      {id: 'copy', keys: 'c', label: tr('copy', 'sao chép'), disabled: !canCopy, onTrigger: handleCopyCurrent},
      {id: 'source', label: 'ctrl+x b', onTrigger: () => changeBase(1)},
      {id: 'close', label: 'esc', onTrigger: props.onClose},
    ];
  });

  return (
    <LiveDialog rows={dialogRows()}>
      <DialogFrame
        width={dialogWidth()}
        header={{title: tr('Diff', 'Thay đổi')}}
        headerExtra={
          <Box columnGap={1} flexShrink={0}>
            <Text color={color('foregroundMuted')} wrap="truncate-end">
              {`${diff.report().files.length} ${tr(diff.report().files.length === 1 ? 'file' : 'files', 'tệp')} `}
              <Text color={color('diffAdded')}>{`+${diff.report().totalAdditions}`}</Text>{' '}
              <Text color={color('diffRemoved')}>{`-${diff.report().totalDeletions}`}</Text>
              {diff.report().truncated ? tr(' · bounded', ' · đã giới hạn') : ''}
            </Text>
            <Show when={props.onClose}>
              <Box
                flexShrink={0}
                onMouseDown={event => {
                  if (!isPrimaryClick(event)) return;
                  event.stopPropagation();
                  if (inputEnabled()) props.onClose?.();
                }}
              >
                <Text color={ui.color('dim')}>✕</Text>
              </Box>
            </Show>
          </Box>
        }
        subject={
          <>
            <Box
              width={innerWidth()}
              height={1}
              overflow="hidden"
              justifyContent="space-between"
              columnGap={1}
              flexShrink={0}
              minWidth={0}
            >
              <Show
                when={innerWidth() >= 88}
                fallback={
                  <Box
                    flexShrink={0}
                    onMouseDown={event => {
                      if (!isPrimaryClick(event)) return;
                      event.stopPropagation();
                      if (inputEnabled()) cycleLayer(1);
                    }}
                  >
                    <Text color={color('foregroundMuted')} wrap="truncate-end">
                      {`layer: ${layer()}`}
                    </Text>
                  </Box>
                }
              >
                <Box flexDirection="row" flexShrink={0} minWidth={0}>
                  <Box
                    flexShrink={0}
                    onMouseDown={event => {
                      if (!isPrimaryClick(event)) return;
                      event.stopPropagation();
                      if (inputEnabled()) cycleLayer(1);
                    }}
                  >
                    <Text color={color('foregroundMuted')}>{`layer: ${layer()} · `}</Text>
                  </Box>
                  <PillBar compact wrap={false} items={layerPills()} />
                </Box>
              </Show>
              <Show when={innerWidth() >= 64}>
                <Box flexShrink={0}>
                  <PillBar wrap={false} items={actionPills()} />
                </Box>
              </Show>
              <Box
                flexShrink={0}
                onMouseDown={event => {
                  if (!isPrimaryClick(event)) return;
                  event.stopPropagation();
                  if (inputEnabled()) changeBase(1);
                }}
              >
                <Text color={color('foregroundMuted')} wrap="truncate-end">
                  {`source: ${DIFF_BASE_LABELS[effectiveBase()]} ▾`}
                </Text>
              </Box>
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
            dialogWidth={dialogWidth()}
            expanded={expanded()}
            onExpandedChange={setExpanded}
            layer={layer()}
            onLayerChange={setLayer}
            onRefresh={handleRefresh}
            onCopy={handleCopy}
            onActions={setDiffActions}
          />
        }
        footer={
          <Box width={innerWidth()} height={1} overflow="hidden" flexShrink={0}>
            <ClickableFooterBar items={footerItems()} />
          </Box>
        }
      />
    </LiveDialog>
  );
}
