/** @jsxImportSource @opentui/solid */
import {DialogBody} from '../../../ui/dialog/dialog-layout';
import {TextLine} from '../../../ui/primitives/text-line';
import {answersFor} from '../logic';
import type {QuestionController} from '../use-question';

export function QuestionBodyView(props: {controller: QuestionController}) {
  const c = () => props.controller;
  const tr = (en: string, vi: string) => c().tr(en, vi);

  return (
    <DialogBody maxRows={c().size.visibleRows + 2} active={!c().task.busy()}>
      {c().review() ? (
        c()
          .request()
          .questions.map((q, i) => (
            <TextLine>{`· ${q.question} → ${answersFor(q, c().state().answers[i]!).join(', ') || tr('(unanswered)', '(chưa trả lời)')}`}</TextLine>
          ))
      ) : (
        <>
          {c().questionRows().length > 1 ? <TextLine bold>{c().questionRows().slice(1).join('\n')}</TextLine> : null}
          {c().question().multiple ? (
            <TextLine color={c().muted()}>{tr('Select all that apply.', 'Chọn tất cả phương án phù hợp.')}</TextLine>
          ) : null}
          {c()
            .question()
            .options.map(option => (
              <TextLine color={c().muted()}>{`${option.label} · ${option.description}`}</TextLine>
            ))}
          {c().answer().other.length > c().width() - 5 ? (
            <TextLine>{`${tr('Other', 'Khác')}: ${c().answer().other}`}</TextLine>
          ) : null}
          {c().dense() && c().task.message() ? (
            <TextLine color={c().color('warning')}>{c().task.message()}</TextLine>
          ) : null}
        </>
      )}
    </DialogBody>
  );
}
