/** @jsxImportSource @opentui/solid */
import {Show, createMemo, createSignal, mergeProps, onCleanup, onMount} from 'solid-js';
import type {MouseEvent} from '@opentui/core';
import {useInputEnabled} from '../../../contexts/input-scope';
import {useBindingLabel, useKeybindings, useKeymap} from '../../../contexts/keymap';
import {useTheme} from '../../../contexts/theme';
import {useTranslateText} from '../../../contexts/ui-language';
import {Box, Text} from '../../../ui/primitives/primitives';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {DiffView} from '../../../ui/content/diff';
import {KeyHint} from '../../../ui/input/key-hint';
import {Rule} from '../../../ui/primitives/rule';
import {SectionHeader} from '../../../ui/layout/section-header';
import {TextLine} from '../../../ui/primitives/text-line';
import {DIFF_LAYERS, type DiffLayer, diffLanguage, workspaceUnifiedDiff, workspaceViewRows} from '../logic';
import {DiffFileList, useDiffFiles} from '../file-list';
import {MouseRow, useMouseTarget} from '../mouse';
import type {DiffProps} from '../types';
import {DiffFileHeader, isPrimaryClick} from './diff-header';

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
  useKeymap(
    {
      expand: () => {
        setExpanded(value => !value);
      },
    },
    {isActive: () => props.isActive},
  );
  // DiffDialog keys: ↑/↓ and J/K pick a file, ←/→ the source, Enter shows the whole file, PgUp/PgDn/Space/B page, G/g ends.
  useKeybindings(
    {
      DiffDialog: {
        'diff:toggleGenerated': () => {
          toggleGroup();
        },
        ...Object.fromEntries(
          DIFF_LAYERS.map(target => [
            `diff:${target}`,
            () => {
              setLayer(target);
            },
          ]),
        ),
        'diff:refresh': () => {
          props.onRefresh?.();
        },
        'diff:copy': () => {
          copyCurrent();
        },
        'diff:previousFile': () => {
          if (expanded()) setOffset(Math.max(0, start() - 1));
          else goFile(-1);
        },
        'diff:nextFile': () => {
          if (expanded()) setOffset(Math.min(maxStart(), start() + 1));
          else goFile(1);
        },
        'diff:previousSource': () => {
          goSource(-1);
        },
        'diff:nextSource': () => {
          goSource(1);
        },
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
        'diff:pageUp': () => {
          if (expanded()) setOffset(Math.max(0, start() - Math.max(1, Math.floor(props.maxLines / 2))));
          else goFile(-pageSize());
        },
        'diff:fullPageUp': () => {
          if (expanded()) setOffset(Math.max(0, start() - props.maxLines));
          else goFile(-pageSize());
        },
        'diff:pageDown': () => {
          if (expanded()) setOffset(Math.min(maxStart(), start() + Math.max(1, Math.floor(props.maxLines / 2))));
          else goFile(pageSize());
        },
        'diff:fullPageDown': () => {
          if (expanded()) setOffset(Math.min(maxStart(), start() + props.maxLines));
          else goFile(pageSize());
        },
        'diff:top': () => {
          if (expanded()) setOffset(0);
          else goFile(-files().length);
        },
        'diff:bottom': () => {
          if (expanded()) setOffset(maxStart());
          else goFile(files().length);
        },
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
