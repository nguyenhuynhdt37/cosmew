/** @jsxImportSource @opentui/solid */
import {For, Show} from 'solid-js';
import {useTheme} from '../../../contexts/theme';
import {Box, Text} from '../../../ui/primitives/primitives';
import {InspectorActions, MasterDetailPane} from '../../../ui/layout/master-detail';
import {ListDetailStudio} from '../../../ui/layout/list-detail-studio';
import {ListPicker} from '../../../ui/input/list-picker';
import {StudioMetaGrid, StudioProblemCard, StudioSection, StudioTabs} from '../../../ui/layout/studio-chrome';
import {safeText, TextLine} from '../../../ui/primitives/text-line';
import {PickerDialog} from '../../../ui/dialog/picker-dialog';
import {formatLessonScope} from '../logic';
import type {MemoryState} from '../use-memory';
import {MemoryInspectorBody, MemoryOverviewStrip} from './memory-inspector';

export function MemoryListView(props: {state: MemoryState}) {
  const theme = useTheme();

  return (
    <Show
      when={props.state.canMainSplit()}
      fallback={
        <PickerDialog
          title="Memory"
          width={props.state.size.width}
          visibleRows={props.state.listVisibleRows()}
          message={props.state.rootMessage()}
          items={props.state.rootItems()}
          onHighlight={item => props.state.setHighlightedId(item.id)}
          onSelect={item => {
            if (item.id === '__open') props.state.openMemoryDirectory();
            else if (item.id === '__lessons') props.state.selectTopTab('lessons');
            else props.state.setSelected(item.id);
          }}
        >
          <StudioTabs tabs={props.state.studioTabs()} {...props.state.topTabs()} width={props.state.size.width} />
          <MemoryOverviewStrip
            hasOverview={props.state.hasOverview()}
            total={props.state.overview().total}
            segments={props.state.overview().segments}
            width={props.state.size.width}
          />
          <Show when={!props.state.entries().length && props.state.client.memoryDirectory()}>
            <TextLine>No saved memories yet.</TextLine>
            <TextLine>Ask Cosmew to remember a detail.</TextLine>
          </Show>
        </PickerDialog>
      }
    >
      <ListDetailStudio
        title="Memory"
        width={props.state.size.width}
        onClose={() => props.state.router.close()}
        message={props.state.task.message()}
        footer={props.state.mainFooterItems()}
        footerActive={!props.state.task.busy()}
        tabs={{items: props.state.studioTabs(), ...props.state.topTabs()}}
        overview={props.state.hasOverview() ? props.state.overview() : undefined}
        intro={
          <Show when={!props.state.entries().length && props.state.client.memoryDirectory()}>
            <TextLine>No saved memories yet.</TextLine>
            <TextLine>Ask Cosmew to remember a detail.</TextLine>
          </Show>
        }
      >
        <MasterDetailPane
          width={Math.max(20, props.state.size.width - 4)}
          rows={props.state.effectiveRows()}
          minSplitWidth={88}
          masterRatio={0.46}
          masterMin={40}
          focus={props.state.focus}
          actions={props.state.inspectorActions()}
          master={() => (
            <ListPicker
              items={props.state.rootItems()}
              visibleRows={props.state.listVisibleRows()}
              isActive={!props.state.focus.detailFocused()}
              hint={false}
              onHighlight={item => props.state.setHighlightedId(item.id)}
              onSelect={item => {
                if (item.id === '__open') props.state.openMemoryDirectory();
                else if (item.id === '__lessons') props.state.selectTopTab('lessons');
                else props.state.setSelected(item.id);
              }}
            />
          )}
          detail={detailWidth => {
            const id = props.state.resolvedHighlightId();
            const memoryDir = props.state.client.memoryDirectory();
            const showDivider = () => props.state.effectiveRows() >= 22;
            if (id === '__open') {
              return (
                <Box flexDirection="column" width={detailWidth} minWidth={0}>
                  <Show
                    when={memoryDir}
                    fallback={
                      <StudioProblemCard
                        title="Memories disabled"
                        explanation="Enable persistent memory in settings to save notes across sessions."
                        width={detailWidth}
                      />
                    }
                  >
                    {dir => (
                      <>
                        <Text bold color={theme.color('accent')}>
                          Open memory folder
                        </Text>
                        <StudioSection title="Memory details" width={detailWidth} divider={showDivider()} marginTop={1}>
                          <StudioMetaGrid
                            width={detailWidth}
                            rows={[
                              {label: 'Folder', value: dir()},
                              {label: 'Memories', value: `${props.state.entries().length} saved`, tone: 'info'},
                              {label: 'Lessons', value: `${props.state.lessons().length} learned`, tone: 'info'},
                            ]}
                          />
                        </StudioSection>
                      </>
                    )}
                  </Show>
                  <InspectorActions
                    actions={props.state.inspectorActions()}
                    focused={props.state.focus.detailFocused()}
                    cursor={props.state.focus.actionCursor()}
                    onInvoke={idx => props.state.focus.invokeAction(idx)}
                  />
                </Box>
              );
            }
            if (id === '__lessons') {
              const maxPreview = props.state.effectiveRows() >= 32 ? 10 : 4;
              return (
                <Box flexDirection="column" width={detailWidth} minWidth={0}>
                  <Text bold color={theme.color('accent')}>
                    Lessons
                  </Text>
                  <StudioSection title="Memory details" width={detailWidth} divider={showDivider()} marginTop={1}>
                    <StudioMetaGrid
                      width={detailWidth}
                      rows={[
                        {
                          label: 'Lessons',
                          value: `${props.state.lessons().length} learned in this workspace`,
                          tone: props.state.lessons().length > 0 ? 'info' : 'foregroundMuted',
                        },
                        {
                          label: 'Active',
                          value: `${props.state.activeLessonCount()}`,
                          tone: props.state.activeLessonCount() > 0 ? 'warning' : 'foregroundMuted',
                        },
                        ...(memoryDir ? [{label: 'Folder', value: memoryDir}] : []),
                      ]}
                    />
                  </StudioSection>
                  <Show when={props.state.lessons().length > 0}>
                    <StudioSection title="Summary" width={detailWidth} marginTop={1}>
                      <For each={props.state.lessons().slice(0, maxPreview)}>
                        {l => <TextLine>{`• ${safeText(l.level)} · ${safeText(formatLessonScope(l))}`}</TextLine>}
                      </For>
                    </StudioSection>
                  </Show>
                  <InspectorActions
                    actions={props.state.inspectorActions()}
                    focused={props.state.focus.detailFocused()}
                    cursor={props.state.focus.actionCursor()}
                    onInvoke={idx => props.state.focus.invokeAction(idx)}
                  />
                </Box>
              );
            }
            const e = props.state.highlightedEntry();
            if (!e) {
              if (!memoryDir) {
                return (
                  <Box flexDirection="column" width={detailWidth} minWidth={0}>
                    <StudioProblemCard
                      title="Memories disabled"
                      explanation="Enable persistent memory in settings to save notes across sessions."
                      width={detailWidth}
                    />
                  </Box>
                );
              }
              return null;
            }
            return (
              <Box flexDirection="column" width={detailWidth} minWidth={0}>
                <Show when={!memoryDir}>
                  <Box marginBottom={1} minWidth={0}>
                    <StudioProblemCard
                      title="Memories disabled"
                      explanation="Enable persistent memory in settings to save notes across sessions."
                      width={detailWidth}
                    />
                  </Box>
                </Show>
                <MemoryInspectorBody
                  item={e}
                  detailWidth={detailWidth}
                  noteContent={props.state.getCachedPreview(e.name)}
                  effectiveRows={props.state.effectiveRows()}
                  lessonCount={props.state.lessons().length}
                  memoryDirectory={memoryDir}
                  options={{emptyFallback: 'Select Read memory to view note content.'}}
                />
                <InspectorActions
                  actions={props.state.inspectorActions()}
                  focused={props.state.focus.detailFocused()}
                  cursor={props.state.focus.actionCursor()}
                  onInvoke={idx => props.state.focus.invokeAction(idx)}
                />
              </Box>
            );
          }}
        />
      </ListDetailStudio>
    </Show>
  );
}
