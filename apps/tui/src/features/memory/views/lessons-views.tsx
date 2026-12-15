/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import {lessonExplanation, type Lesson} from '@cosmew/contracts';
import {useTheme} from '../../../contexts/theme';
import {Box, Text} from '../../../ui/primitives/primitives';
import {BreadcrumbBar, ClickableFooterBar} from '../../../ui/layout/action-bar';
import {InspectorActions, MasterDetailPane} from '../../../ui/layout/master-detail';
import {ListDetailStudio} from '../../../ui/layout/list-detail-studio';
import {ListPicker} from '../../../ui/input/list-picker';
import {StudioTabs} from '../../../ui/layout/studio-chrome';
import {TextLine} from '../../../ui/primitives/text-line';
import {Detail, Dialog, PickerDialog} from '../../../ui/dialog/picker-dialog';
import {formatLessonTitle} from '../types';
import type {MemoryState} from '../use-memory';
import {DetailBackKey, LessonInspectorBody, MemoryOverviewStrip} from './memory-inspector';

export function LessonEvidenceView(props: {state: MemoryState; lesson: Lesson}) {
  return (
    <Dialog
      title="Lesson evidence"
      width={props.state.size.width}
      visibleRows={props.state.detailVisibleRows()}
      onClose={props.state.backFromEvidence}
      footer={
        <ClickableFooterBar
          items={[
            {id: 'enter', keys: 'Enter', label: 'back', onTrigger: props.state.backFromEvidence},
            {id: 'scroll', keys: '↑↓', label: 'scroll'},
            {id: 'esc', keys: 'Esc', label: 'back', onTrigger: props.state.backFromEvidence},
          ]}
        />
      }
    >
      <BreadcrumbBar
        backLabel="Lesson"
        current={formatLessonTitle(props.lesson)}
        compact={props.state.size.width < 52}
        onBack={props.state.backFromEvidence}
      />
      <Detail
        text={props.lesson.evidenceRefs.join('\n') || 'No detections recorded since reset.'}
        visibleRows={props.state.detailVisibleRows()}
        onBack={props.state.backFromEvidence}
      />
      <DetailBackKey onBack={props.state.backFromEvidence} />
    </Dialog>
  );
}

export function LessonActionsView(props: {state: MemoryState; lesson: Lesson}) {
  const actionItems = () => [
    {id: 'evidence', label: 'View evidence', description: `${props.lesson.stats.detections} detections`},
    {id: 'disable', label: 'Disable lesson'},
    {id: 'delete', label: 'Delete lesson'},
    {id: 'reset', label: 'Reset lesson'},
    {id: 'back', label: 'Back to lessons'},
  ];
  const handleLessonAction = (item: {id: string}) => {
    if (item.id === 'back') props.state.backToLessons();
    else if (item.id === 'evidence') props.state.setSeeEvidence(true);
    else if (item.id === 'disable' || item.id === 'delete' || item.id === 'reset') {
      props.state.runLessonMutation(props.lesson.id, item.id);
    }
  };

  return (
    <Show
      when={props.state.canLessonActionsSplit()}
      fallback={
        <PickerDialog
          title={`Lesson · ${formatLessonTitle(props.lesson)}`}
          width={props.state.size.width}
          visibleRows={props.state.size.visibleRows}
          filterable={false}
          message={props.state.task.message() || lessonExplanation(props.lesson)}
          items={actionItems()}
          onCancel={props.state.backToLessons}
          onSelect={handleLessonAction}
        >
          <Show when={props.state.effectiveRows() >= 10}>
            <BreadcrumbBar
              compact
              backLabel="Lessons"
              current={props.state.size.width >= 48 ? formatLessonTitle(props.lesson) : undefined}
              onBack={props.state.backToLessons}
            />
          </Show>
        </PickerDialog>
      }
    >
      <ListDetailStudio
        title={`Lesson · ${formatLessonTitle(props.lesson)}`}
        width={props.state.size.width}
        onClose={props.state.backToLessons}
        message={props.state.task.message()}
        wrapFooter={false}
        footer={[
          {id: 'nav', keys: '↑/↓', label: 'move'},
          {id: 'select', keys: 'Enter', label: 'select'},
          {id: 'back', keys: 'Esc', label: 'back', onTrigger: props.state.backToLessons},
        ]}
        intro={
          <BreadcrumbBar
            backLabel="Lessons"
            current={formatLessonTitle(props.lesson)}
            onBack={props.state.backToLessons}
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
            <ListPicker
              items={actionItems()}
              filterable={false}
              initialCursor={0}
              visibleRows={props.state.listVisibleRows()}
              hint={false}
              onCancel={props.state.backToLessons}
              onSelect={handleLessonAction}
            />
          )}
          detail={detailWidth => (
            <Box flexDirection="column" width={detailWidth} minWidth={0}>
              <LessonInspectorBody
                item={props.lesson}
                detailWidth={detailWidth}
                effectiveRows={props.state.effectiveRows()}
                maxEvidence={props.state.effectiveRows() >= 32 ? 10 : 6}
              />
            </Box>
          )}
        />
      </ListDetailStudio>
    </Show>
  );
}

export function LessonsListView(props: {state: MemoryState}) {
  const theme = useTheme();

  return (
    <Show
      when={props.state.canLessonsSplit()}
      fallback={
        <PickerDialog
          title="Lessons"
          width={props.state.size.width}
          visibleRows={props.state.size.visibleRows}
          message={
            props.state.task.message() || (!props.state.lessons().length ? 'No lessons learned in this workspace.' : '')
          }
          items={props.state.lessonItems()}
          onHighlight={item => props.state.setHighlightedLessonId(item.id)}
          onCancel={() => props.state.selectTopTab('memories')}
          onSelect={item =>
            item.id === '__back' ? props.state.selectTopTab('memories') : props.state.setLessonId(item.id)
          }
        >
          <StudioTabs tabs={props.state.studioTabs()} {...props.state.topTabs()} width={props.state.size.width} />
          <MemoryOverviewStrip
            hasOverview={props.state.hasOverview()}
            total={props.state.overview().total}
            segments={props.state.overview().segments}
            width={props.state.size.width}
          />
        </PickerDialog>
      }
    >
      <ListDetailStudio
        title="Lessons"
        width={props.state.size.width}
        onClose={() => props.state.selectTopTab('memories')}
        message={props.state.task.message()}
        footer={props.state.lessonsFooterItems()}
        footerActive={!props.state.task.busy()}
        tabs={{items: props.state.studioTabs(), ...props.state.topTabs()}}
        overview={props.state.hasOverview() ? props.state.overview() : undefined}
        intro={
          <Show when={!props.state.lessons().length}>
            <TextLine color={theme.color('foregroundMuted')}>No lessons learned in this workspace.</TextLine>
          </Show>
        }
      >
        <MasterDetailPane
          width={Math.max(20, props.state.size.width - 4)}
          rows={props.state.effectiveRows()}
          minSplitWidth={88}
          masterRatio={0.44}
          masterMin={38}
          focus={props.state.lessonsFocus}
          actions={props.state.lessonInspectorActions()}
          master={() => (
            <ListPicker
              items={props.state.lessonItems()}
              visibleRows={props.state.listVisibleRows()}
              isActive={!props.state.lessonsFocus.detailFocused()}
              hint={false}
              onHighlight={item => props.state.setHighlightedLessonId(item.id)}
              onCancel={() => props.state.selectTopTab('memories')}
              onSelect={item => {
                if (item.id === '__back') props.state.selectTopTab('memories');
                else {
                  props.state.task.setMessage('');
                  props.state.setLessonId(item.id);
                }
              }}
            />
          )}
          detail={detailWidth => {
            const id = props.state.resolvedLessonHighlightId();
            const current = props.state.highlightedLesson();
            if (id === '__back' || !current) {
              return (
                <Box flexDirection="column" width={detailWidth} minWidth={0}>
                  <Text bold color={theme.color('accent')}>
                    Back to memories
                  </Text>
                  <TextLine color={theme.color('foregroundMuted')}>
                    {`${props.state.entries().length} saved ${props.state.entries().length === 1 ? 'memory' : 'memories'} in this workspace`}
                  </TextLine>
                  <InspectorActions
                    actions={props.state.lessonInspectorActions()}
                    focused={props.state.lessonsFocus.detailFocused()}
                    cursor={props.state.lessonsFocus.actionCursor()}
                    onInvoke={idx => props.state.lessonsFocus.invokeAction(idx)}
                  />
                </Box>
              );
            }
            return (
              <Box flexDirection="column" width={detailWidth} minWidth={0}>
                <LessonInspectorBody
                  item={current}
                  detailWidth={detailWidth}
                  effectiveRows={props.state.effectiveRows()}
                />
                <InspectorActions
                  actions={props.state.lessonInspectorActions()}
                  focused={props.state.lessonsFocus.detailFocused()}
                  cursor={props.state.lessonsFocus.actionCursor()}
                  onInvoke={idx => props.state.lessonsFocus.invokeAction(idx)}
                />
              </Box>
            );
          }}
        />
      </ListDetailStudio>
    </Show>
  );
}
