/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import {formatElapsed} from '../../agents/logic';
import {useTheme} from '../../../contexts/theme';
import {ClickableFooterBar} from '../../../ui/layout/action-bar';
import {ListDetailStudio} from '../../../ui/layout/list-detail-studio';
import {ListPicker} from '../../../ui/input/list-picker';
import {MasterDetailPane} from '../../../ui/layout/master-detail';
import {Panel} from '../../../ui/layout/panel';
import {StudioOverview, StudioTabs} from '../../../ui/layout/studio-chrome';
import {TextLine} from '../../../ui/primitives/text-line';
import {PickerDialog} from '../../../ui/dialog/picker-dialog';
import type {TaskListItem} from '../types';
import type {BackgroundTasksState} from '../use-background-tasks';
import {TaskInspectorEmpty, TaskInspectorView} from './task-inspector';

function TaskNonSplitIntro(props: {state: BackgroundTasksState}) {
  const theme = useTheme();

  return (
    <>
      <StudioTabs
        tabs={props.state.studioTabs()}
        selected={props.state.tab()}
        onSelect={props.state.switchTab}
        width={props.state.innerWidth()}
        cycleKeys={props.state.cycleTabKeys()}
      />
      <Show
        when={props.state.tasks().length > 0}
        fallback={
          <>
            <TextLine>
              {props.state.tr('Track commands and agents here.', 'Theo dõi lệnh và tác nhân tại đây.')}
            </TextLine>
            <Show
              when={!props.state.client.toolsEnabled() && props.state.client.status().activeModel}
              fallback={
                <TextLine>
                  {props.state.tr(
                    'Ctrl+B moves a running task here.',
                    'Nhấn Ctrl+B để đưa tác vụ đang chạy xuống nền.',
                  )}
                </TextLine>
              }
            >
              <TextLine color={theme.color('warning')}>
                {props.state.tr('Tools are disabled for the current model.', 'Công cụ đang tắt cho mô hình hiện tại.')}
              </TextLine>
            </Show>
          </>
        }
      >
        <StudioOverview
          total={props.state.overviewTotal()}
          segments={props.state.overviewSegments()}
          width={props.state.innerWidth()}
        />
      </Show>
    </>
  );
}

export function TaskListView(props: {state: BackgroundTasksState}) {
  const theme = useTheme();

  return (
    <Show
      when={props.state.canMainSplit()}
      fallback={
        <Show
          when={props.state.fillViewport()}
          fallback={
            <PickerDialog<TaskListItem>
              title={props.state.tr('Background tasks & agents', 'Tác vụ nền và tác nhân')}
              width={props.state.size.width}
              visibleRows={props.state.listVisibleRows()}
              message={props.state.task.message()}
              filterable={false}
              cursor={props.state.cursor()}
              onCursorChange={props.state.setCursor}
              hint={props.state.baseHint()}
              items={props.state.listItems()}
              onSelect={props.state.onMainSelect}
            >
              <TaskNonSplitIntro state={props.state} />
            </PickerDialog>
          }
        >
          <Panel
            title={props.state.tr('Background tasks & agents', 'Tác vụ nền và tác nhân')}
            width={props.state.size.width}
            focused
            onClose={props.state.closeDialog}
            footer={<ClickableFooterBar items={props.state.mainFooterItems()} wrap />}
          >
            <TaskNonSplitIntro state={props.state} />
            <ListPicker<TaskListItem>
              items={props.state.listItems()}
              filterable={false}
              visibleRows={props.state.listVisibleRows()}
              cursor={props.state.cursor()}
              onCursorChange={props.state.setCursor}
              hint={false}
              onSelect={props.state.onMainSelect}
            />
            <Show when={props.state.task.message()}>
              {msg => <TextLine color={theme.color('warning')}>{msg()}</TextLine>}
            </Show>
          </Panel>
        </Show>
      }
    >
      <ListDetailStudio
        title={props.state.tr('Background tasks & agents', 'Tác vụ nền và tác nhân')}
        width={props.state.size.width}
        chromeWidth={props.state.innerWidth()}
        focused
        onClose={props.state.closeDialog}
        footer={props.state.mainFooterItems()}
        message={props.state.task.message()}
        messagePlacement="body"
        tabs={{
          items: props.state.studioTabs(),
          selected: props.state.tab(),
          onSelect: props.state.switchTab,
          cycleKeys: props.state.cycleTabKeys(),
        }}
        overview={{total: props.state.overviewTotal(), segments: props.state.overviewSegments()}}
      >
        <MasterDetailPane
          width={props.state.innerWidth()}
          rows={props.state.effectiveRows()}
          minSplitWidth={88}
          masterRatio={0.5}
          masterMin={44}
          focus={props.state.focus}
          actions={props.state.inspectorActions()}
          master={() => (
            <ListPicker<TaskListItem>
              items={props.state.listItems()}
              filterable={false}
              visibleRows={props.state.listVisibleRows()}
              cursor={props.state.cursor()}
              onCursorChange={props.state.setCursor}
              isActive={!props.state.focus.detailFocused()}
              hint={false}
              onSelect={props.state.onMainSelect}
            />
          )}
          detail={detailWidth => {
            const item = props.state.highlighted();
            if (!item) {
              return (
                <TaskInspectorEmpty
                  width={detailWidth}
                  tab={props.state.tab()}
                  actions={props.state.inspectorActions()}
                  detailFocused={props.state.focus.detailFocused()}
                  actionCursor={props.state.focus.actionCursor()}
                  onInvoke={idx => props.state.focus.invokeAction(idx)}
                />
              );
            }
            const elapsed =
              item.status === 'running' && item.startedAt ? formatElapsed(item.startedAt, null, props.state.now()) : '';
            const layout = props.state.taskInspectorLayout(item, elapsed);
            return (
              <TaskInspectorView
                item={item}
                width={detailWidth}
                elapsed={elapsed}
                maxPreviewLines={layout.maxPreviewLines}
                showDivider={layout.showDivider}
                onOpen={id => props.state.setSelected(id)}
                actions={props.state.inspectorActions()}
                detailFocused={props.state.focus.detailFocused()}
                actionCursor={props.state.focus.actionCursor()}
                onInvoke={idx => props.state.focus.invokeAction(idx)}
              />
            );
          }}
        />
      </ListDetailStudio>
    </Show>
  );
}
