/** @jsxImportSource @opentui/solid */
import {createMemo, Show} from 'solid-js';
import {formatElapsed} from '../../agents/logic';
import type {VisibleTask} from '../tasks';
import {useTheme} from '../../../contexts/theme';
import {Box} from '../../../ui/primitives/primitives';
import {BreadcrumbBar, ClickableFooterBar, PillBar, type FooterActionItem} from '../../../ui/layout/action-bar';
import {TextLine} from '../../../ui/primitives/text-line';
import {Dialog} from '../../../ui/dialog/picker-dialog';
import {TaskOutput, type TaskOutputControls} from '../output';
import {taskTone} from '../logic';
import type {BackgroundTasksState} from '../use-background-tasks';

export function TaskOutputView(props: {state: BackgroundTasksState; item: VisibleTask}) {
  const theme = useTheme();
  let outputControls: TaskOutputControls | undefined;

  const colorKey = () => {
    const currentTone = taskTone(props.item);
    return currentTone === 'dim' ? ('foregroundMuted' as const) : currentTone;
  };
  const elapsed = () =>
    props.item.status === 'running' && props.item.startedAt
      ? formatElapsed(props.item.startedAt, null, props.state.now())
      : '';

  const scrollFooterItems = createMemo<FooterActionItem[]>(() => [
    {id: 'scroll', keys: '↑/↓', label: props.state.tr('scroll', 'cuộn')},
    {
      id: 'follow',
      keys: props.state.followKey(),
      label: props.state.tr('follow latest', 'theo dõi đầu ra mới'),
      onTrigger: () => outputControls?.follow(),
    },
  ]);

  const actionFooterItems = createMemo<FooterActionItem[]>(() => {
    const items: FooterActionItem[] = [
      {
        id: 'back',
        keys: `${props.state.backKey()}/Enter`,
        label: props.state.tr('back', 'quay lại'),
        onTrigger: props.state.back,
      },
    ];
    if (props.item.status === 'running') {
      items.push({
        id: 'stop',
        keys: props.state.stopKey(),
        label: props.state.tr('stop', 'dừng'),
        tone: 'error',
        onTrigger: () => props.state.closeTask(props.item),
      });
    }
    return items;
  });

  const outputVisibleRows = () =>
    Math.max(
      1,
      Math.min(
        props.state.size.visibleRows,
        props.state.effectiveRows() -
          (props.state.fullScreen() && props.state.effectiveRows() >= 18 ? 8 : 10) -
          (props.state.size.width < 64 ? 1 : 0),
      ),
    );

  return (
    <Dialog
      title={props.item.description}
      width={props.state.size.width}
      visibleRows={props.state.size.visibleRows}
      message={props.state.task.message()}
      onClose={props.state.closeDialog}
      footer={
        <Box flexDirection="column" minWidth={0}>
          <Show
            when={props.state.size.width >= 64}
            fallback={
              <>
                <ClickableFooterBar items={scrollFooterItems()} />
                <ClickableFooterBar items={actionFooterItems()} />
              </>
            }
          >
            <ClickableFooterBar items={[...scrollFooterItems(), ...actionFooterItems()]} />
          </Show>
        </Box>
      }
    >
      <BreadcrumbBar
        backLabel={
          props.state.props.initialTaskId
            ? props.state.tr('Main chat', 'Cuộc trò chuyện chính')
            : props.state.tr('Tasks', 'Tác vụ')
        }
        current={props.item.description}
        compact={props.state.size.width < 64}
        onBack={props.state.back}
        extra={
          <Show when={props.item.status === 'running'}>
            <PillBar
              wrap={false}
              items={[
                {
                  id: 'stop',
                  label: props.state.tr('■ Stop', '■ Dừng'),
                  tone: 'error',
                  onTrigger: () => props.state.closeTask(props.item),
                },
              ]}
            />
          </Show>
        }
      />
      <TextLine color={theme.color(colorKey())}>
        {`${props.item.status[0]!.toUpperCase()}${props.item.status.slice(1)}${elapsed() ? ` · ${elapsed()}` : ''}${props.item.exitCode == null ? '' : ` · Exit ${props.item.exitCode}`}`}
      </TextLine>
      <Show when={props.item.id} keyed>
        {_ => (
          <TaskOutput
            text={props.item.outputTail}
            width={Math.max(1, props.state.size.width - 4)}
            visibleRows={outputVisibleRows()}
            onBack={props.state.back}
            onControls={next => {
              outputControls = next;
            }}
          />
        )}
      </Show>
    </Dialog>
  );
}
