import type {MouseEvent} from '@opentui/core';
import {createMemo, createSignal, mergeProps, onCleanup, onMount} from 'solid-js';
import {useInputEnabled} from '../../../contexts/input-scope';
import {useBindingLabel, useKeybindings, useKeymap} from '../../../contexts/keymap';
import {useTranslateText} from '../../../contexts/ui-language';
import {DIFF_LAYERS, type DiffLayer, workspaceUnifiedDiff, workspaceViewRows} from '../logic';
import {useMouseTarget} from '../mouse';
import type {DiffProps} from '../types';
import {isPrimaryClick} from '../views/diff-header';
import {useDiffFiles} from '../views/file-list';

export function useDiffView(input: DiffProps) {
  const tr = useTranslateText();
  const props = mergeProps({maxLines: 30, isActive: false, showHeader: true, showFooter: true}, input);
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
    props.onActions?.({copyCurrent, hasFile: () => Boolean(file()), resetSelection});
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
  // Phím DiffDialog: ↑/↓ và J/K chọn tệp, ←/→ đổi nguồn, Enter xem cả tệp, PgUp/PgDn/Space/B lật trang, G/g đầu/cuối.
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

  return {
    tr,
    props,
    layer,
    expanded,
    files,
    group,
    selected,
    file,
    diffRows,
    offset,
    setIndex,
    setOffset,
    setPhysicalRows,
    toggleGroup,
    goFile,
    goSource,
    toggleExpandedFromClick,
    mouse,
    fileKeys,
    sourceKeys,
    pageKeys,
    openKeys,
    backKeys,
    dialogWidth,
    isSideBySide,
    listWidth,
    diffWidth,
    rightBoxWidth,
    additions,
    deletions,
  };
}
