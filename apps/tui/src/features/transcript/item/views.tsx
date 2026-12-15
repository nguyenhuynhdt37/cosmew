/** @jsxImportSource @opentui/solid */
import {createMemo, For, Show} from 'solid-js';
import {useTheme} from '../../../contexts/theme';
import {useTranslateText, useUiLanguage} from '../../../contexts/ui-language';
import {Box, Text} from '../../../ui/primitives/primitives';
import {ResultLine, TextLine, safeText} from '../../../ui/primitives/text-line';
import {turnVerb} from '../../../ui/feedback/spinner';
import {statusRoles, textRoles} from '../../../ui/tokens/design';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {Notices} from '../../../ui/feedback/notices';
import type {TranscriptItem as Item} from '../model';
import {formatTurnDuration} from '../presentation';
import {formatTurnFileChanges, summarizeTurnFileChanges} from '../progress';
import {singleLineSearchExcerpt, splitSearchHighlights, textMatchesQuery} from '../search';

export function paintMatchedText(raw: string, searchQuery: string | undefined, accent: string | undefined) {
  const safe = safeText(raw);
  if (!searchQuery || !textMatchesQuery(safe, searchQuery)) return safe;
  return splitSearchHighlights(safe, searchQuery).map(part =>
    part.match ? (
      <Text inverse color={accent}>
        {part.text}
      </Text>
    ) : (
      part.text
    ),
  );
}

export function TranscriptSearchMatch(props: {
  match: {id: string; start: number; end: number; text: string};
  width: number;
}) {
  const ui = useUiTheme();
  const tr = useTranslateText();
  const snippet = createMemo(() =>
    singleLineSearchExcerpt(props.match.text, props.match.start, props.match.end, props.width),
  );
  return (
    <ResultLine width={props.width}>
      <Text wrap="wrap">
        <Text color={ui.color('accent')}>{tr('Match: ', 'Kết quả: ')}</Text>
        {snippet().before}
        <Text inverse color={ui.color('accent')}>
          {snippet().hit}
        </Text>
        {snippet().after}
      </Text>
    </ResultLine>
  );
}

export function TranscriptErrorBlock(props: {error: string; width: number; searchQuery?: string}) {
  const {color} = useTheme();
  const ui = useUiTheme();
  const reported = createMemo(() => /^(.*)\n(Request failed \[[A-Z_]+\](?:\.?.*))$/s.exec(props.error));
  const lines = () => reported()?.[1]?.split('\n') ?? [props.error];
  const detailWidth = () => Math.max(1, props.width - 2);
  const paintMatched = (raw: string) => paintMatchedText(raw, props.searchQuery, ui.color('accent'));

  return (
    <Box flexDirection="column" width={props.width} minWidth={0}>
      <Box width={props.width} minWidth={0}>
        <Text bold color={color(statusRoles.error)}>
          {'✕ '}
        </Text>
        <Box flexGrow={1} flexShrink={1} minWidth={0} flexDirection="column">
          <Text wrap="wrap" color={color(statusRoles.error)}>
            {paintMatched(lines()[0] ?? '')}
          </Text>
        </Box>
      </Box>
      <For each={lines().slice(1)}>
        {line => {
          const isActionHint = /^(?:Use |Run |Wait |Check |Up then Enter|The partial response )/.test(line);
          const lineColor = color(isActionHint ? 'accent' : textRoles.body.token);
          return (
            <Box paddingLeft={Math.min(2, props.width)} minWidth={0}>
              <Show
                when={props.searchQuery && textMatchesQuery(safeText(line), props.searchQuery)}
                fallback={
                  <TextLine width={detailWidth()} color={lineColor}>
                    {line}
                  </TextLine>
                }
              >
                <Box width={detailWidth()} minWidth={0}>
                  <Text wrap="wrap" color={lineColor}>
                    {paintMatched(line)}
                  </Text>
                </Box>
              </Show>
            </Box>
          );
        }}
      </For>
      <Show when={reported()?.[2]}>
        {code => (
          <Box paddingLeft={Math.min(2, props.width)} minWidth={0}>
            <Show
              when={props.searchQuery && textMatchesQuery(safeText(code()), props.searchQuery)}
              fallback={
                <TextLine width={detailWidth()} color={color(textRoles.meta.token)}>
                  {code()}
                </TextLine>
              }
            >
              <Box width={detailWidth()} minWidth={0}>
                <Text wrap="wrap" color={color(textRoles.meta.token)}>
                  {paintMatched(code())}
                </Text>
              </Box>
            </Show>
          </Box>
        )}
      </Show>
    </Box>
  );
}

export function TranscriptFileChanges(props: {item: Item; width: number}) {
  const ui = useUiTheme();
  const {language} = useUiLanguage();
  const summary = createMemo(() => summarizeTurnFileChanges(props.item));
  return (
    <Show when={summary()}>
      {changes => (
        <Text wrap="truncate-end" color={ui.color('dim')}>
          <Text color={ui.color('accent')}>{'Δ '}</Text>
          {formatTurnFileChanges(changes(), Math.max(1, props.width - 2), language())}
        </Text>
      )}
    </Show>
  );
}

export function TranscriptDoneLine(props: {item: Item; formatTime: (ms: number) => string}) {
  const ui = useUiTheme();
  const tr = useTranslateText();
  return (
    <Text color={ui.color('dim')} wrap="wrap">
      {tr(
        `✻ ${turnVerb(props.item.startedAt ?? props.item.id).past} for ${formatTurnDuration(props.item.durationMs!)} · done ${props.formatTime(props.item.finishedAt!)}`,
        `✻ Hoàn tất sau ${formatTurnDuration(props.item.durationMs!)} · lúc ${props.formatTime(props.item.finishedAt!)}`,
      )}
    </Text>
  );
}

export function TranscriptNotices(props: {item: Item; width: number; searchQuery?: string}) {
  const {color} = useTheme();
  const ui = useUiTheme();
  return (
    <Show
      when={props.item.role === 'user'}
      fallback={<Notices notices={props.item.notices!.map((text, at) => ({id: `${at}`, text}))} width={props.width} />}
    >
      <For each={props.item.notices}>
        {line => (
          <ResultLine width={props.width}>
            <Text wrap="wrap" color={color('foregroundMuted')}>
              {paintMatchedText(line, props.searchQuery, ui.color('accent'))}
            </Text>
          </ResultLine>
        )}
      </For>
    </Show>
  );
}
