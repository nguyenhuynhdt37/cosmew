/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createSignal, onCleanup} from 'solid-js';
import {useTheme} from '../../../contexts/theme';
import {Box, Text} from '../../../ui/primitives/primitives';
import {emphasizeDigits, safeText, stringCells, wrapRuns} from '../../../ui/primitives/text-line';
import {statusRoles} from '../../../ui/tokens/design';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {WindowedRows} from '../../../ui/primitives/windowed-rows';
import type {toolDisplay} from '../tool-display';
import {splitSearchHighlights, textMatchesQuery} from '../search';

export function ToolDot(props: {status: ReturnType<typeof toolDisplay>['status']; animate?: boolean}) {
  const theme = useTheme();
  const ui = useUiTheme();
  const [pulse, setPulse] = createSignal(false);
  createEffect(() => {
    if (props.status !== 'running' || props.animate === false || !theme.animate) return;
    const timer = setInterval(() => setPulse(value => !value), 500);
    onCleanup(() => clearInterval(timer));
  });
  return (
    <Text
      color={
        props.status === 'ok'
          ? ui.color('toolSuccess')
          : theme.color(props.status === 'error' || props.status === 'denied' ? 'error' : 'foregroundMuted')
      }
    >
      {props.status === 'running' && props.animate !== false && theme.animate && pulse() ? '  ' : '⏺ '}
    </Text>
  );
}

export function renderMatched(text: string, query: string | undefined, accent: string | undefined) {
  if (!query || !textMatchesQuery(text, query)) return text;
  return splitSearchHighlights(text, query).map(part =>
    part.match ? (
      <Text inverse color={accent}>
        {part.text}
      </Text>
    ) : (
      part.text
    ),
  );
}

export function Emphasis(props: {line: string; color?: string; searchQuery?: string}) {
  const ui = useUiTheme();
  const view = createMemo(() => {
    const line = props.line;
    const color = props.color;
    const searchQuery = props.searchQuery;
    if (searchQuery && textMatchesQuery(line, searchQuery)) {
      return <Text color={color}>{renderMatched(line, searchQuery, ui.color('accent'))}</Text>;
    }
    const wrote = /^Wrote (\d+) (lines?) to (.+)$/.exec(line);
    if (wrote)
      return (
        <Text color={color}>
          Wrote <Text bold>{wrote[1]}</Text> {wrote[2]} to <Text bold>{wrote[3]}</Text>
        </Text>
      );
    const numbered = /^(Added|Removed)\b/.test(line) || /^[^:]+: (Added|Removed)\b/.test(line);
    return (
      <Text color={color}>
        {numbered ? emphasizeDigits(line).map(part => <Text bold={part.bold}>{part.text}</Text>) : line}
      </Text>
    );
  });
  return <>{view()}</>;
}

/** A merged summary line: `  Ran 1 shell command · 1 failed`, dim, numbers bold, failures in error role. */
export function SummaryLine(props: {
  text: string;
  width?: number;
  focused?: boolean;
  hint?: string;
  searchQuery?: string;
}) {
  const {color} = useTheme();
  const ui = useUiTheme();
  const parts = createMemo(() => {
    const clean = safeText(props.text);
    const split = /^(.*?)( · \d+ (?:failed|thất bại))$/.exec(clean);
    const main = split ? split[1]! : clean;
    const failed = split ? split[2]! : '';
    const hasMatch = Boolean(props.searchQuery && textMatchesQuery(clean, props.searchQuery));
    return {main, failed, hasMatch};
  });
  return (
    <Box width={props.width} minWidth={0}>
      <Text color={ui.color('dim')} wrap="wrap">
        {props.focused ? '› ' : '  '}
        {parts().hasMatch
          ? renderMatched(parts().main, props.searchQuery, ui.color('accent'))
          : emphasizeDigits(parts().main).map(part => <Text bold={part.bold}>{part.text}</Text>)}
        {parts().failed ? (
          <Text color={color(statusRoles.error)}>
            {parts().hasMatch
              ? renderMatched(parts().failed, props.searchQuery, ui.color('accent'))
              : emphasizeDigits(parts().failed).map(part => <Text bold={part.bold}>{part.text}</Text>)}
          </Text>
        ) : null}
        {props.hint ? ` ${props.hint}` : ''}
      </Text>
    </Box>
  );
}

/** Expanded output keeps its full logical height and mounts only rows near the terminal viewport. */
export function WindowedOutput(props: {lines: string[]; width: number; color?: string; searchQuery?: string}) {
  const ui = useUiTheme();
  const rows = createMemo(() =>
    props.lines.flatMap(line => {
      const safe = safeText(line);
      return stringCells(safe) <= props.width
        ? [safe || ' ']
        : wrapRuns([{text: safe}], props.width).map(row => row.map(run => run.text).join('') || ' ');
    }),
  );
  return (
    <WindowedRows
      count={rows().length}
      render={(first, end) => {
        const slice = rows().slice(first(), end());
        if (!props.searchQuery) return <Text color={props.color}>{slice.join('\n')}</Text>;
        const accent = ui.color('accent');
        return (
          <Text color={props.color}>
            {slice.map((row, index) => (
              <>
                {index ? '\n' : null}
                {renderMatched(row, props.searchQuery, accent)}
              </>
            ))}
          </Text>
        );
      }}
    />
  );
}
