/** @jsxImportSource @opentui/solid */
import {isRemoteClient} from '../../hooks/client-call';
import {createEffect, createMemo, createSignal, mergeProps, onCleanup, onMount, untrack, type Accessor} from 'solid-js';
import {Box, Text} from '../../ui/primitives';
import type {ToolResult, WorkspaceDiffReport, WorkspaceDiffBase} from '@cosmew/sdk';
import {useKeybindings, useKeymap} from '../../contexts/keymap';
import {useClient, useEvents} from '../../contexts/client';
import {useMouseTarget} from './mouse';
import {MouseRow} from './mouse';
import {useBindingLabel} from '../../contexts/keymap';
import {useUiTheme} from '../../ui/ui-theme';
import {useTheme} from '../../contexts/theme';
import {DiffView, KeyHint, Rule, SectionHeader, TextLine} from '../../ui';
import {DiffFileList, useDiffFiles} from './file-list';
import {
  DIFF_FILE_STATUS_LABELS,
  changeReceipt,
  diffFileStatusStyles,
  diffLanguage,
  workspaceUnifiedDiff,
  workspaceViewRows,
} from '../../../core/features/diff/logic';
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
export function useDiff(open: boolean | Accessor<boolean> = false) {
  const client = useClient();
  let base: WorkspaceDiffBase = 'uncommitted';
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
    if (session !== current) base = 'uncommitted';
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
  isActive?: boolean;
  onRefresh?: () => void;
  onCopy?: (text: string) => void;
}
/** Workspace /diff view; host owns clipboard and overlay lifecycle. */
export function Diff(input: DiffProps) {
  const props = mergeProps({maxLines: 30, isActive: false}, input);
  const {color} = useTheme();
  const [layer, setLayer] = createSignal<'all' | 'staged' | 'unstaged' | 'untracked'>('all');
  const [index, setIndex] = createSignal(0);
  const [offset, updateOffset] = createSignal(0);
  const setOffset = (value: number | ((previous: number) => number)): void => {
    updateOffset(value);
  };
  const [expanded, updateExpanded] = createSignal(false);
  const setExpanded = (value: boolean | ((previous: boolean) => boolean)): void => {
    updateExpanded(value);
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
  const LAYERS = ['all', 'staged', 'unstaged', 'untracked'] as const;
  const maxStart = () => Math.max(0, physicalRows() - props.maxLines);
  const goFile = (step: number) => {
    setIndex(value => Math.max(0, Math.min(files().length - 1, Math.min(value, files().length - 1) + step)));
    setOffset(0);
  };
  const goSource = (step: number) => {
    setLayer(LAYERS[(LAYERS.indexOf(layer()) + step + LAYERS.length) % LAYERS.length]!);
    setIndex(0);
    setOffset(0);
  };
  useKeymap({expand: () => setExpanded(value => !value)}, {isActive: () => props.isActive});
  // DiffDialog keys: ↑/↓ and J/K pick a file, ←/→ the source, Enter shows the whole file, PgUp/PgDn/Space/B page, G/g ends.
  useKeybindings(
    {
      DiffDialog: {
        'diff:toggleGenerated': toggleGroup,
        ...Object.fromEntries(
          (['all', 'staged', 'unstaged', 'untracked'] as const).map(target => [
            `diff:${target}`,
            () => {
              setLayer(target);
              setIndex(0);
              setOffset(0);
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
        'diff:open': () => setExpanded(value => !value),
        'diff:back': () => (expanded() ? setExpanded(false) : false),
        'diff:pageUp': () =>
          expanded() ? setOffset(Math.max(0, start() - Math.max(1, Math.floor(props.maxLines / 2)))) : goFile(-8),
        'diff:fullPageUp': () => (expanded() ? setOffset(Math.max(0, start() - props.maxLines)) : goFile(-8)),
        'diff:pageDown': () =>
          expanded()
            ? setOffset(Math.min(maxStart(), start() + Math.max(1, Math.floor(props.maxLines / 2))))
            : goFile(8),
        'diff:fullPageDown': () => (expanded() ? setOffset(Math.min(maxStart(), start() + props.maxLines)) : goFile(8)),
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
      {!expanded() ? (
        <DiffFileList
          group={{...group(), onToggle: toggleGroup}}
          files={files()}
          selected={selected()}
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
      <Box width={props.width} overflow="hidden" flexShrink={0}>
        <KeyHint
          keys={fileKeys()}
          label={`${expanded() ? 'scroll' : 'files'} · ${sourceKeys()} source · ${openKeys()} open · ${backKeys()} back · ${pageKeys()} scroll`}
        />
      </Box>
    </Box>
  );
}
