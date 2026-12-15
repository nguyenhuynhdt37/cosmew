/** @jsxImportSource @opentui/solid */
import {Show, createMemo} from 'solid-js';
import {useClient as useFutrynClient, useClientState} from '../../contexts/client';
import {useTranslateText} from '../../contexts/ui-language';
import {ClickableFooterBar} from '../../ui/layout/action-bar';
import {DialogFrame} from '../../ui/dialog/dialog-layout';
import {TextLine, truncateText} from '../../ui/primitives/text-line';
import {PanelTabs} from '../../ui/layout/panel-tabs';
import {Dialog} from '../../ui/dialog/picker-dialog';
import type {QuestionDialogProps, QuestionRequestDialogProps} from './view-types';
import {useQuestionRequest} from './use-question';
import {QuestionBodyView} from './views/body-view';
import {QuestionOptionsView} from './views/options-view';

export function QuestionDialog(props: QuestionDialogProps) {
  const client = useFutrynClient();
  const tr = useTranslateText();
  const state = useClientState();
  const pending = createMemo(() => {
    state.revision();
    return client.listPendingQuestions();
  });
  const request = createMemo(() => pending().find(q => !props.questionId || q.questionId === props.questionId));
  return (
    <Show
      when={request()?.questionId}
      keyed
      fallback={
        <Dialog title={tr('Question', 'Câu hỏi')} {...props}>
          <TextLine>{tr('No question waiting.', 'Không có câu hỏi nào đang chờ.')}</TextLine>
        </Dialog>
      }
    >
      {_id => (
        <QuestionRequestDialog {...props} pendingCount={props.pendingCount ?? pending().length} request={request()!} />
      )}
    </Show>
  );
}

export function QuestionRequestDialog(props: QuestionRequestDialogProps) {
  const c = useQuestionRequest(props);
  const tr = c.tr;
  const tabBar = (inline = false) => (
    <PanelTabs
      tabs={c.chips()}
      selected={c.selectedChip()}
      onSelect={value => c.goTo(c.chips().indexOf(value))}
      compact={inline}
      labels={inline ? c.tabLabels() : undefined}
      isActive={!c.task.busy()}
    />
  );

  return (
    <DialogFrame
      width={c.size.width}
      header={{
        title: c.review()
          ? tr('Review your answers', 'Xem lại câu trả lời')
          : `${tr('Question', 'Câu hỏi')} ${c.position()} · ${truncateText(c.question().header, c.compact() ? (c.several() ? 9 : 20) : 24)}`,
        subtitle:
          c.queueCount() > 1 ? tr(`(1 of ${c.queueCount()} pending)`, `(1/${c.queueCount()} đang chờ)`) : undefined,
      }}
      headerExtra={c.several() && c.compact() ? tabBar(true) : undefined}
      ruleGlyph={c.dense() ? false : undefined}
      accent={c.muted()}
      subject={
        <>
          {c.several() && !c.compact() ? tabBar() : null}
          {!c.review() ? <TextLine bold>{c.questionRows()[0]!}</TextLine> : null}
        </>
      }
      body={<QuestionBodyView controller={c} />}
      options={<QuestionOptionsView controller={c} />}
      footer={<ClickableFooterBar isActive={!c.task.busy()} wrap items={c.footerItems()} />}
    />
  );
}
