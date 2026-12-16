/** @jsxImportSource @opentui/solid */
import {For, Show} from 'solid-js';
import {lessonExplanation, type Lesson, type MemoryInfo} from '@cosmew/contracts';
import {useKeymap} from '../../../contexts/keymap';
import {useTheme} from '../../../contexts/theme';
import {Box, Text} from '../../../ui/primitives/primitives';
import {
  StudioMetaGrid,
  StudioOverview,
  StudioSection,
  type StudioMetaRow,
  type StudioOverviewSegment,
} from '../../../ui/layout/studio-chrome';
import {safeText, TextLine, wrapText} from '../../../ui/primitives/text-line';
import {formatLessonScope, formatLessonTitle, formatMemoryTimestamp, formatMemoryUsage} from '../logic';
import type {MemoryPreviewOptions} from '../types';

export function DetailBackKey(props: {onBack: () => void}) {
  useKeymap({
    close: () => {
      props.onBack();
    },
  });
  return null;
}

export function MemoryOverviewStrip(props: {
  hasOverview: boolean;
  total: string;
  segments: readonly StudioOverviewSegment[];
  width: number;
}) {
  return (
    <Show when={props.hasOverview}>
      <StudioOverview total={props.total} segments={props.segments} width={props.width} />
    </Show>
  );
}

export function LessonInspectorBody(props: {
  item: Lesson;
  detailWidth: number;
  effectiveRows: number;
  maxEvidence?: number;
}) {
  const theme = useTheme();
  const compactInspector = () => props.effectiveRows < 34;
  const showDivider = () => !compactInspector();
  const evidenceLimit = () => props.maxEvidence ?? (props.effectiveRows >= 34 ? 8 : 4);
  const metaRows = (): StudioMetaRow[] => {
    const rows: StudioMetaRow[] = [
      {label: 'Level', value: props.item.level, tone: props.item.level === 'dormant' ? 'foregroundMuted' : 'warning'},
      {label: 'Scope', value: formatLessonScope(props.item), tone: 'info'},
    ];
    const updated = formatMemoryTimestamp(props.item.updatedAt);
    if (updated) rows.push({label: 'Updated', value: updated});
    return rows;
  };

  return (
    <>
      <Text bold color={theme.color('accent')} wrap="truncate-end">
        {safeText(formatLessonTitle(props.item))}
      </Text>
      <StudioSection
        title="Lesson details"
        width={props.detailWidth}
        divider={showDivider()}
        marginTop={compactInspector() ? 0 : 1}
      >
        <StudioMetaGrid width={props.detailWidth} rows={metaRows()} />
      </StudioSection>
      <StudioSection title="Summary" width={props.detailWidth} marginTop={compactInspector() ? 0 : 1}>
        <For each={wrapText(safeText(lessonExplanation(props.item)), Math.max(16, props.detailWidth - 2))}>
          {line => <TextLine>{line}</TextLine>}
        </For>
      </StudioSection>
      <StudioSection title="Stats" width={props.detailWidth} marginTop={compactInspector() ? 0 : 1}>
        {props.detailWidth >= 54 ? (
          <TextLine color={theme.color('foregroundMuted')}>
            {`  ${props.item.stats.detections} detections · ${props.item.stats.triggers} triggers · ${props.item.stats.complied} complied · ${props.item.stats.violated} violated`}
          </TextLine>
        ) : (
          <>
            <TextLine color={theme.color('foregroundMuted')}>
              {`  ${props.item.stats.detections} detections · ${props.item.stats.triggers} triggers`}
            </TextLine>
            <TextLine color={theme.color('foregroundMuted')}>
              {`  ${props.item.stats.complied} complied · ${props.item.stats.violated} violated`}
            </TextLine>
          </>
        )}
      </StudioSection>
      <StudioSection
        title={`Evidence (${props.item.evidenceRefs.length})`}
        width={props.detailWidth}
        marginTop={compactInspector() ? 0 : 1}
      >
        <Show
          when={props.item.evidenceRefs.length > 0}
          fallback={
            <TextLine color={theme.color('foregroundMuted')}>{'  No detections recorded since reset.'}</TextLine>
          }
        >
          <For each={props.item.evidenceRefs.slice(0, evidenceLimit())}>
            {ref => <TextLine>{`  • ${safeText(ref)}`}</TextLine>}
          </For>
          <Show when={props.item.evidenceRefs.length > evidenceLimit()}>
            <TextLine color={theme.color('foregroundMuted')}>
              {`  +${props.item.evidenceRefs.length - evidenceLimit()} more (View evidence)`}
            </TextLine>
          </Show>
        </Show>
      </StudioSection>
    </>
  );
}

export function MemoryInspectorBody(props: {
  item: MemoryInfo;
  detailWidth: number;
  noteContent: string | null;
  effectiveRows: number;
  lessonCount: number;
  memoryDirectory: string | null | undefined;
  options?: MemoryPreviewOptions;
}) {
  const theme = useTheme();
  const compactInspector = () => props.effectiveRows < 28;
  const showDivider = () => !compactInspector();
  const maxLines = () =>
    props.options?.maxLines ?? (props.effectiveRows >= 34 ? 12 : props.effectiveRows >= 28 ? 6 : 4);
  const previewLines = () =>
    (props.noteContent ?? '')
      .split('\n')
      .map(line => safeText(line).trimEnd())
      .filter(Boolean)
      .slice(0, maxLines());

  const metaRows = (): StudioMetaRow[] => {
    const rows: StudioMetaRow[] = [
      {label: 'Scope', value: props.item.type, tone: 'info'},
      {
        label: 'Usage count',
        value: formatMemoryUsage(props.item),
        tone: props.item.usage_count > 0 && !props.item.unused ? 'success' : 'foregroundMuted',
      },
    ];
    const updated = formatMemoryTimestamp(props.item.updated_at);
    if (updated) rows.push({label: 'Updated', value: updated});
    const lastUsed = formatMemoryTimestamp(props.item.last_usage);
    if (lastUsed) rows.push({label: 'Last used', value: lastUsed});
    rows.push({
      label: 'Lessons',
      value: `${props.lessonCount} ${props.lessonCount === 1 ? 'lesson' : 'lessons'}`,
      tone: props.lessonCount > 0 ? 'info' : 'foregroundMuted',
    });
    if (props.memoryDirectory) rows.push({label: 'Folder', value: props.memoryDirectory});
    return rows;
  };

  return (
    <>
      <Text bold color={theme.color('accent')} wrap="truncate-end">
        {safeText(props.item.name)}
      </Text>
      <StudioSection
        title="Memory details"
        width={props.detailWidth}
        divider={showDivider()}
        marginTop={compactInspector() ? 0 : 1}
      >
        <StudioMetaGrid width={props.detailWidth} rows={metaRows()} />
      </StudioSection>
      <StudioSection title="Summary" width={props.detailWidth} marginTop={compactInspector() ? 0 : 1}>
        <For each={wrapText(safeText(props.item.description), Math.max(16, props.detailWidth - 2))}>
          {line => <TextLine>{line}</TextLine>}
        </For>
        <Show when={previewLines().length > 0 || props.options?.emptyFallback}>
          <Box marginTop={compactInspector() ? 0 : 1} flexDirection="column" minWidth={0}>
            <Show
              when={previewLines().length > 0}
              fallback={
                <TextLine color={theme.color('foregroundMuted')}>{props.options?.emptyFallback ?? ''}</TextLine>
              }
            >
              <For each={previewLines()}>
                {line => (
                  <Text
                    color={props.options?.prefixBar ? theme.color('foregroundMuted') : theme.color('foreground')}
                    wrap="truncate-end"
                  >
                    {props.options?.prefixBar ? `│ ${line}` : line}
                  </Text>
                )}
              </For>
            </Show>
          </Box>
        </Show>
      </StudioSection>
    </>
  );
}
