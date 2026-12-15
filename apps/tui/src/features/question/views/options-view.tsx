/** @jsxImportSource @opentui/solid */
import {TextLine} from '../../../ui/primitives/text-line';
import {OptionList} from '../../../ui/input/option-list';
import type {QuestionController} from '../use-question';

export function QuestionOptionsView(props: {controller: QuestionController}) {
  const c = () => props.controller;
  const tr = (en: string, vi: string) => c().tr(en, vi);

  return (
    <>
      {c().review() ? (
        <OptionList
          items={[
            {id: 'submit', label: tr('Submit answers', 'Gửi câu trả lời')},
            {id: 'cancel', label: tr('Cancel', 'Hủy')},
          ]}
          cursor={c().reviewCursor()}
          onCursorChange={c().setReviewCursor}
          isActive={!c().task.busy()}
          width={c().width()}
        />
      ) : (
        <>
          <OptionList
            items={c().optionItems()}
            cursor={c().cursor()}
            onCursorChange={c().moveCursorTo}
            onWheel={direction => c().moveCursorTo(Math.max(0, Math.min(c().chatRow(), c().cursor() + direction)))}
            isActive={!c().task.busy()}
            singleLine
            width={c().width()}
          />
          <OptionList
            items={[{id: 'chat', label: tr('Chat about this', 'Trao đổi thêm')}]}
            cursor={c().cursor() - c().chatRow()}
            onCursorChange={() => c().moveCursorTo(c().chatRow())}
            onWheel={direction => c().moveCursorTo(Math.max(0, Math.min(c().chatRow(), c().cursor() + direction)))}
            isActive={!c().task.busy()}
            start={c().otherRow() + 2}
            width={c().width()}
          />
        </>
      )}
      {c().task.message() && !c().dense() ? (
        <TextLine color={c().color('warning')} wrap="truncate-end">
          {c().task.message()}
        </TextLine>
      ) : null}
    </>
  );
}
