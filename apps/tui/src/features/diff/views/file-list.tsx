/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, mergeProps, type Accessor} from 'solid-js';
import type {WorkspaceDiffFile} from '@cosmew/sdk';
import {useBindingLabel} from '../../../contexts/keymap';
import {useTheme} from '../../../contexts/theme';
import {Box, Text} from '../../../ui/primitives/primitives';
import {stringCells} from '../../../ui/primitives/text-line';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {clipDiffPath as clipPath, diffFileStatusStyles as statusStyles} from '../logic';
import {MouseRow, useMouseTarget} from '../mouse';

export function DiffFileRow(props: {
  file: WorkspaceDiffFile;
  width: number;
  selected?: boolean;
  addWidth?: number;
  delWidth?: number;
}) {
  const theme = useTheme();
  const ui = useUiTheme();
  const style = () => statusStyles[props.file.status];
  const added = () => `+${props.file.additions}`.padStart(props.addWidth ?? 0);
  const removed = () => `-${props.file.deletions}`.padStart(props.delWidth ?? 0);
  const countsWidth = () => stringCells(added()) + 1 + stringCells(removed());
  const path = () => clipPath(props.file.path, Math.max(1, props.width - 5 - countsWidth()));
  const slash = () => path().lastIndexOf('/') + 1;
  const padding = () => ' '.repeat(Math.max(1, props.width - 4 - stringCells(path()) - countsWidth()));
  const inverseRow = () => props.selected && (!theme.colors || theme.engine.colorCapability === '16');
  return (
    <Text
      wrap="truncate-end"
      backgroundColor={props.selected && !inverseRow() ? ui.diffSelection() : undefined}
      inverse={inverseRow()}
    >
      <Text
        color={props.selected ? theme.color('info') : undefined}
        bold={props.selected}
        inverse={props.selected && !inverseRow()}
      >
        {props.selected ? '❯ ' : '  '}
      </Text>
      <Text color={theme.color(style().token)} dimColor={style().token === 'info'}>
        {style().marker}{' '}
      </Text>
      <Text color={theme.color('foregroundSubtle')}>{path().slice(0, slash())}</Text>
      <Text color={theme.color('foreground')} bold={props.selected}>
        {path().slice(slash())}
      </Text>
      {padding()}
      <Text color={theme.color('diffAdded')}>{added()}</Text>{' '}
      <Text color={theme.color('diffRemoved')}>{removed()}</Text>
    </Text>
  );
}

export function DiffFileList(input: {
  group?: {count: number; hidden: boolean; onToggle: () => void};
  files: WorkspaceDiffFile[];
  selected: number;
  rows?: number;
  width: number;
  isActive: boolean;
  onSelect: (index: number) => void;
  onMove: (step: number) => void;
}) {
  const props = mergeProps({rows: 8}, input);
  const theme = useTheme();
  const up = useBindingLabel('DiffDialog', 'diff:previousFile');
  const down = useBindingLabel('DiffDialog', 'diff:nextFile');
  const pageUp = useBindingLabel('DiffDialog', 'diff:pageUp');
  const pageDown = useBindingLabel('DiffDialog', 'diff:pageDown');
  // Memo keeps the hysteresis of the React row window without publishing a second render.
  const start = createMemo<number>((previous: number) => {
    const margin = Math.min(2, Math.floor((props.rows - 1) / 2));
    return Math.max(
      0,
      Math.min(
        props.files.length - props.rows,
        props.selected - margin,
        Math.max(previous, props.selected - props.rows + margin + 1),
      ),
    );
  }, 0);
  const below = () => Math.max(0, props.files.length - start() - props.rows);
  const countWidths = createMemo(() => {
    let add = 2;
    let del = 2;
    for (const file of props.files) {
      add = Math.max(add, `+${file.additions}`.length);
      del = Math.max(del, `-${file.deletions}`.length);
    }
    return {add, del};
  });
  const ref = useMouseTarget(
    event => {
      if ('direction' in event) props.onMove(event.direction * 3);
    },
    () => props.isActive,
  );
  return (
    <Box ref={ref} flexDirection="column" flexShrink={0} width={props.width}>
      {props.files.length > props.rows ? (
        <Text color={theme.color('foregroundSubtle')} wrap="truncate-end">
          {start() ? `↑ ${start()} more above · ` : ''}
          {up()} · {pageUp()}
        </Text>
      ) : null}
      {props.files.slice(start(), start() + props.rows).map((file, at) => (
        <MouseRow isActive={props.isActive} onHighlight={() => props.onSelect(start() + at)}>
          <DiffFileRow
            file={file}
            width={props.width}
            selected={start() + at === props.selected}
            addWidth={countWidths().add}
            delWidth={countWidths().del}
          />
        </MouseRow>
      ))}
      {props.group?.count ? (
        <DiffFileGroup
          count={props.group.count}
          hidden={props.group.hidden}
          onToggle={props.group.onToggle}
          isActive={props.isActive}
        />
      ) : null}
      {props.files.length > props.rows ? (
        <Text color={theme.color('foregroundSubtle')} wrap="truncate-end">
          {below() ? `↓ ${below()} more below · ` : ''}
          {down()} · {pageDown()}
        </Text>
      ) : null}
    </Box>
  );
}

export function DiffFileGroup(props: {count: number; hidden: boolean; onToggle: () => void; isActive?: boolean}) {
  const theme = useTheme();
  const toggle = useBindingLabel('DiffDialog', 'diff:toggleGenerated');
  return (
    <MouseRow isActive={props.isActive} onHighlight={props.onToggle}>
      <Text color={theme.color('foregroundSubtle')} italic wrap="truncate-end">
        {props.hidden ? '▸' : '▾'} {props.count} tests/generated ({props.hidden ? 'show' : 'hide'}) · {toggle()}
      </Text>
    </MouseRow>
  );
}

export function useDiffFiles(all: Accessor<WorkspaceDiffFile[]>) {
  const [hidden, setHidden] = createSignal(false);
  const count = createMemo(() => all().filter(file => file.path.startsWith('tests/generated/')).length);
  const files = createMemo(() => (hidden() ? all().filter(file => !file.path.startsWith('tests/generated/')) : all()));
  return {files, group: () => ({count: count(), hidden: hidden()}), toggle: () => setHidden(value => !value)};
}
