/** @jsxImportSource @opentui/solid */
import {For, Show} from 'solid-js';
import type {MemoryInfo} from '@cosmew/contracts';
import {useTheme} from '../../../contexts/theme';
import {Box} from '../../../ui/primitives/primitives';
import {BreadcrumbBar, ClickableFooterBar} from '../../../ui/layout/action-bar';
import {ListDetailStudio} from '../../../ui/layout/list-detail-studio';
import {ListPicker} from '../../../ui/input/list-picker';
import {MasterDetailPane} from '../../../ui/layout/master-detail';
import {safeText, TextLine} from '../../../ui/primitives/text-line';
import {Detail, Dialog, PickerDialog} from '../../../ui/dialog/picker-dialog';
import {formatMemoryUsage} from '../logic';
import type {MemoryState} from '../use-memory';
import {DetailBackKey, MemoryInspectorBody} from './memory-inspector';

export function MemoryDetailView(props: {state: MemoryState}) {
  return (
    <Dialog
      title={`Memory · ${props.state.selected()}`}
      width={props.state.size.width}
      visibleRows={props.state.detailVisibleRows()}
      onClose={props.state.backFromMemoryDetail}
      message={props.state.task.message()}
      footer={
        <ClickableFooterBar
          items={[
            {id: 'enter', keys: 'Enter', label: 'back', onTrigger: props.state.backFromMemoryDetail},
            {id: 'scroll', keys: '↑↓', label: 'scroll'},
            {id: 'esc', keys: 'Esc', label: 'back', onTrigger: props.state.backFromMemoryDetail},
          ]}
        />
      }
    >
      <BreadcrumbBar
        backLabel="Memories"
        current={props.state.selected() ?? undefined}
        compact={props.state.size.width < 52}
        onBack={props.state.backToMemoriesFromDetail}
      />
      <Detail
        text={props.state.detail()!}
        visibleRows={props.state.detailVisibleRows()}
        onBack={props.state.backFromMemoryDetail}
      />
      <DetailBackKey onBack={props.state.backFromMemoryDetail} />
    </Dialog>
  );
}

export function MemoryDeleteView(props: {state: MemoryState; entry: MemoryInfo}) {
  const theme = useTheme();
  const previewText = () => props.state.deletePreview() ?? props.state.getCachedPreview(props.entry.name);
  const previewLines = () =>
    (previewText() ?? '')
      .split('\n')
      .map(line => safeText(line).trimEnd())
      .filter(Boolean)
      .slice(0, 4);
  const deleteItems = () => [
    {id: 'cancel', label: 'Keep memory'},
    {id: 'delete', label: `Delete ${props.entry.name}`},
  ];
  const onSelect = (item: {id: string}) => props.state.handleDeleteSelect(props.entry.name, item.id);

  return (
    <Show
      when={props.state.canMemoryDeleteSplit()}
      fallback={
        <PickerDialog
          title="Delete memory?"
          width={props.state.size.width}
          visibleRows={props.state.size.visibleRows}
          filterable={false}
          initialItem="cancel"
          rememberSelection={false}
          message={props.state.task.message()}
          items={deleteItems()}
          onCancel={props.state.cancelMemoryDelete}
          onSelect={onSelect}
        >
          <Show when={props.state.effectiveRows() >= 10}>
            <BreadcrumbBar
              compact
              backLabel="Memories"
              current={props.state.size.width >= 48 ? props.entry.name : undefined}
              onBack={props.state.backToMemoriesFromDelete}
            />
          </Show>
          <TextLine color={theme.color('warning')}>
            {`${props.entry.name} · ${props.entry.type} · ${formatMemoryUsage(props.entry)}`}
          </TextLine>
          <TextLine color={theme.color('foregroundMuted')}>{props.entry.description}</TextLine>
          <Show when={previewLines().length > 0}>
            <Box flexDirection="column" minWidth={0}>
              <For each={previewLines()}>
                {line => (
                  <TextLine
                    color={theme.color('foregroundMuted')}
                    width={Math.max(8, props.state.size.width - 4)}
                    wrap="truncate-end"
                  >
                    {`│ ${line}`}
                  </TextLine>
                )}
              </For>
            </Box>
          </Show>
        </PickerDialog>
      }
    >
      <ListDetailStudio
        title="Delete memory?"
        width={props.state.size.width}
        onClose={props.state.cancelMemoryDelete}
        message={props.state.task.message()}
        wrapFooter={false}
        footer={[
          {id: 'nav', keys: '↑/↓', label: 'move'},
          {id: 'select', keys: 'Enter', label: 'confirm'},
          {id: 'back', keys: 'Esc', label: 'back', onTrigger: props.state.cancelMemoryDelete},
        ]}
        intro={
          <BreadcrumbBar
            backLabel="Memories"
            current={props.entry.name}
            onBack={props.state.backToMemoriesFromDelete}
          />
        }
      >
        <MasterDetailPane
          width={Math.max(20, props.state.size.width - 4)}
          rows={props.state.effectiveRows()}
          minSplitWidth={88}
          masterRatio={0.44}
          masterMin={38}
          arrowFocus={false}
          master={() => (
            <Box flexDirection="column" minWidth={0}>
              <TextLine color={theme.color('warning')}>
                {`${props.entry.name} · ${props.entry.type} · ${formatMemoryUsage(props.entry)}`}
              </TextLine>
              <ListPicker
                items={deleteItems()}
                filterable={false}
                initialCursor={0}
                visibleRows={Math.min(props.state.listVisibleRows(), 4)}
                hint={false}
                onCancel={props.state.cancelMemoryDelete}
                onSelect={onSelect}
              />
            </Box>
          )}
          detail={detailWidth => (
            <Box flexDirection="column" width={detailWidth} minWidth={0}>
              <MemoryInspectorBody
                item={props.entry}
                detailWidth={detailWidth}
                noteContent={previewText()}
                effectiveRows={props.state.effectiveRows()}
                lessonCount={props.state.lessons().length}
                memoryDirectory={props.state.client.memoryDirectory()}
                options={{maxLines: props.state.effectiveRows() >= 32 ? 12 : 8, prefixBar: true}}
              />
            </Box>
          )}
        />
      </ListDetailStudio>
    </Show>
  );
}

export function MemoryActionsView(props: {state: MemoryState; entry: MemoryInfo}) {
  const actionItems = () => [
    {id: 'read', label: 'Read memory'},
    {id: 'delete', label: 'Delete memory'},
    {id: 'back', label: 'Back to memories'},
  ];
  const handleMemoryAction = (item: {id: string}) => {
    if (item.id === 'delete') props.state.openMemoryDelete(props.entry.name);
    else if (item.id === 'back') props.state.backToMemories();
    else props.state.readMemoryDetail(props.entry.name);
  };

  return (
    <Show
      when={props.state.canMemoryActionsSplit()}
      fallback={
        <PickerDialog
          title={props.entry.name}
          width={props.state.size.width}
          visibleRows={props.state.size.visibleRows}
          filterable={false}
          message={props.state.task.message()}
          items={actionItems()}
          onCancel={props.state.backToMemories}
          onSelect={handleMemoryAction}
        >
          <Show when={props.state.effectiveRows() >= 10}>
            <BreadcrumbBar compact backLabel="Memories" onBack={props.state.backToMemories} />
          </Show>
          <TextLine>
            {`${props.entry.type} · ${formatMemoryUsage(props.entry)} · ${props.entry.description}${props.entry.last_usage ? ` · ${props.entry.last_usage}` : ''}`}
          </TextLine>
        </PickerDialog>
      }
    >
      <ListDetailStudio
        title={props.entry.name}
        width={props.state.size.width}
        onClose={props.state.backToMemories}
        message={props.state.task.message()}
        wrapFooter={false}
        footer={[
          {id: 'nav', keys: '↑/↓', label: 'move'},
          {id: 'select', keys: 'Enter', label: 'select'},
          {id: 'back', keys: 'Esc', label: 'back', onTrigger: props.state.backToMemories},
        ]}
        intro={<BreadcrumbBar backLabel="Memories" current={props.entry.name} onBack={props.state.backToMemories} />}
      >
        <MasterDetailPane
          width={Math.max(20, props.state.size.width - 4)}
          rows={props.state.effectiveRows()}
          minSplitWidth={88}
          masterRatio={0.44}
          masterMin={38}
          arrowFocus={false}
          master={() => (
            <ListPicker
              items={actionItems()}
              filterable={false}
              initialCursor={0}
              visibleRows={props.state.listVisibleRows()}
              hint={false}
              onCancel={props.state.backToMemories}
              onSelect={handleMemoryAction}
            />
          )}
          detail={detailWidth => (
            <Box flexDirection="column" width={detailWidth} minWidth={0}>
              <MemoryInspectorBody
                item={props.entry}
                detailWidth={detailWidth}
                noteContent={props.state.getCachedPreview(props.entry.name)}
                effectiveRows={props.state.effectiveRows()}
                lessonCount={props.state.lessons().length}
                memoryDirectory={props.state.client.memoryDirectory()}
                options={{
                  maxLines: props.state.effectiveRows() >= 32 ? 12 : 8,
                  emptyFallback: 'Select Read memory to view note content.',
                }}
              />
            </Box>
          )}
        />
      </ListDetailStudio>
    </Show>
  );
}
