/** @jsxImportSource @opentui/solid */
import {callClient} from '../../hooks/client-call';
import {OptionList, type OptionItem} from '../../ui/option-list';
import {PanelTabs} from '../../ui/panel-tabs';
import {Show, createMemo, createSignal, onCleanup} from 'solid-js';
import type {PendingQuestion} from '@cosmew/contracts';
import {useClient as useFutrynClient, useClientState} from '../../contexts/client';
import {createKeybindings as useKeybindings, useKeymap} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useTheme} from '../../contexts/theme';
import {useTranslateText} from '../../contexts/ui-language';
import {
  ClickableFooterBar,
  DialogBody,
  DialogFrame,
  TextLine,
  safeText,
  truncateText,
  useDialogRows,
  wrapText,
  type FooterActionItem,
} from '../../ui';
import {Dialog, useDialogSize, useDialogTask, type DialogProps} from '../picker';
import {stateFor, choose, collect, answersFor} from '../../../core/features/question/logic';
import {applyCursorEditKey, insertAtCursor, sliceCursorWindow, useInlinePaste} from './text-cursor';
export {stateFor, choose, collect, answersFor} from '../../../core/features/question/logic';
const OTHER_MAX_LENGTH = 2000;

export interface QuestionDialogProps extends DialogProps {
  questionId?: string;
  pendingCount?: number;
  readClipboard?: () => Promise<string | undefined>;
}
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
export function QuestionRequestDialog({
  request,
  pendingCount,
  dismissOnUnmount = true,
  readClipboard,
  ...props
}: DialogProps & {
  request: PendingQuestion;
  pendingCount?: number;
  dismissOnUnmount?: boolean;
  readClipboard?: () => Promise<string | undefined>;
}) {
  const client = useFutrynClient();
  const tr = useTranslateText();
  const clientState = useClientState();
  const router = useOverlay();
  const owner = router.active?.content;
  const close = () => {
    if (router.active?.content === owner) router.close();
  };
  const task = useDialogTask();
  const size = useDialogSize(props);
  const {color} = useTheme();
  const dialogRows = useDialogRows();
  const compact = () => (dialogRows() ?? 24) < 18 || size.width < 48;
  const initialLiveCount = client.listPendingQuestions().length;
  const queueCount = createMemo(() => {
    clientState.revision();
    const live = client.listPendingQuestions().length;
    if (pendingCount === undefined) return live;
    return live !== initialLiveCount ? live : pendingCount;
  });
  const [state, setState] = createSignal(stateFor(request));
  const [cursors, setCursors] = createSignal<number[]>(request.questions.map(() => 0));
  const [otherCursors, setOtherCursors] = createSignal<number[]>(request.questions.map(() => 0));
  const [typingOther, setTypingOther] = createSignal(false);
  const [review, setReview] = createSignal(false);
  const several = request.questions.length > 1;
  const dismiss = () => {
    if (task.busy()) return;
    void task.run(async () => {
      await callClient(client, 'dismissQuestion', request.questionId);
      if (!client.listPendingQuestions().length) close();
    });
  };
  onCleanup(() => {
    if (dismissOnUnmount && client.listPendingQuestions().some(q => q.questionId === request.questionId))
      void callClient(client, 'dismissQuestion', request.questionId).catch(() => {});
  });
  const question = () => request.questions[state().tab]!;
  const answer = () => state().answers[state().tab]!;
  const cursor = () => cursors()[state().tab] ?? 0;
  const setCursor = (value: number) => setCursors(all => all.map((c, i) => (i === state().tab ? value : c)));
  const otherCursor = () => otherCursors()[state().tab] ?? answer().other.length;
  const setOtherCursor = (value: number) => setOtherCursors(all => all.map((c, i) => (i === state().tab ? value : c)));
  const otherRow = () => question().options.length;
  const doneRow = () => (question().multiple ? otherRow() + 1 : -1);
  const rowCount = () => otherRow() + 1 + (question().multiple ? 1 : 0);
  const chatRow = () => rowCount();
  const moveCursorTo = (value: number) => {
    setCursor(value);
    setTypingOther(value === otherRow());
  };
  const update = (next: ReturnType<typeof answer>) =>
    setState(s => ({...s, answers: s.answers.map((a, i) => (i === s.tab ? next : a))}));
  const applyOtherEdit = (next?: {text: string; cursor: number}) => {
    if (!next) return;
    if (next.text !== answer().other) {
      update({...answer(), other: next.text});
      if (task.message()) task.setMessage('');
    }
    setOtherCursor(next.cursor);
  };
  const submit = () => {
    if (task.busy()) return;
    const result = collect(request, state());
    if (!result.ok) {
      const missingTab = result.missing;
      setState(s => ({...s, tab: missingTab}));
      setReview(false);
      setTypingOther((cursors()[missingTab] ?? 0) === request.questions[missingTab]?.options.length);
      task.setMessage(tr('Answer every question, or Esc to dismiss.', 'Trả lời mọi câu hỏi hoặc nhấn Esc để bỏ qua.'));
      return;
    }
    void task.run(async () => {
      await callClient(client, 'answerQuestion', request.questionId, result.answers);
      if (!client.listPendingQuestions().length) close();
    });
  };
  const goTo = (tab: number) => {
    if (task.busy()) return;
    task.setMessage('');
    const nextReview = tab >= request.questions.length;
    const nextTab = Math.min(tab, request.questions.length - 1);
    setReview(nextReview);
    setState(s => ({...s, tab: nextTab}));
    setTypingOther(!nextReview && (cursors()[nextTab] ?? 0) === request.questions[nextTab]?.options.length);
  };
  /** One question() answered: the last (or only) one submits, otherwise move on. */
  const advance = (next: ReturnType<typeof answer>) => {
    if (task.busy()) return;
    const answers = state().answers.map((a, i) => (i === state().tab ? next : a));
    if (!several) {
      const result = collect(request, {...state(), answers});
      if (!result.ok) {
        task.setMessage(
          tr(
            'Select an option or type an answer, or Esc to dismiss.',
            'Chọn một phương án, nhập câu trả lời hoặc nhấn Esc để bỏ qua.',
          ),
        );
        return;
      }
      void task.run(async () => {
        await callClient(client, 'answerQuestion', request.questionId, result.answers);
        if (!client.listPendingQuestions().length) close();
      });
    } else {
      if (!answersFor(question(), next).length) {
        task.setMessage(
          tr(
            'Select an option or type an answer, or Esc to dismiss.',
            'Chọn một phương án, nhập câu trả lời hoặc nhấn Esc để bỏ qua.',
          ),
        );
        return;
      }
      task.setMessage('');
      goTo(state().tab + 1);
    }
  };
  const activate = () => {
    if (task.busy() || review()) return;
    if (cursor() === chatRow()) {
      dismiss();
      return;
    }
    if (cursor() === doneRow()) return advance(answer());
    if (cursor() === otherRow()) {
      if (!typingOther() && !answer().other.trim()) {
        setTypingOther(true);
        task.setMessage('');
        return;
      }
      if (!answer().other.trim()) {
        task.setMessage(
          question().multiple && answer().chosen.length
            ? tr(
                'Type a custom answer or select Next to continue.',
                'Nhập câu trả lời khác hoặc chọn Tiếp để tiếp tục.',
              )
            : tr(
                'Type an answer or select an option, or Esc to dismiss.',
                'Nhập câu trả lời, chọn phương án hoặc nhấn Esc để bỏ qua.',
              ),
        );
        return;
      }
      const next = {...answer(), chosen: question().multiple ? answer().chosen : []};
      update(next);
      task.setMessage('');
      if (question().multiple) {
        moveCursorTo(doneRow());
        return;
      }
      return advance(next);
    }
    const next = choose(question(), answer(), cursor());
    update(next);
    if (!question().multiple) setOtherCursor(0);
    task.setMessage('');
    if (!question().multiple) advance(next);
  };
  const rows = () => (review() ? 2 : chatRow() + 1);
  const [reviewCursor, setReviewCursor] = createSignal(0);
  const typing = createMemo(() => !review() && cursor() === otherRow() && typingOther());
  const triggerClose = () => {
    if (task.busy()) return;
    if (typing()) {
      setTypingOther(false);
      return;
    }
    dismiss();
  };
  const triggerSubmit = () => {
    if (task.busy()) return;
    if (!review()) return activate();
    if (reviewCursor() === 0) submit();
    else {
      dismiss();
    }
  };
  const triggerToggle = () => {
    if (task.busy() || review() || !question().multiple || cursor() >= otherRow()) return;
    const next = choose(question(), answer(), cursor());
    update(next);
    task.setMessage('');
  };
  useKeymap({
    close: triggerClose,
    previous: () => {
      if (task.busy()) return;
      if (review()) setReviewCursor(c => (c + 1) % 2);
      else moveCursorTo((cursor() + rows() - 1) % rows());
    },
    next: () => {
      if (task.busy()) return;
      if (review()) setReviewCursor(c => (c + 1) % 2);
      else moveCursorTo((cursor() + 1) % rows());
    },
    submit: triggerSubmit,
  });
  const pasteOtherFromClipboard = useInlinePaste({
    active: () => !task.busy() && typing(),
    readClipboard,
    onText: raw =>
      applyOtherEdit(insertAtCursor({text: answer().other, cursor: otherCursor()}, raw, true, OTHER_MAX_LENGTH)),
  });
  // Tabs: Tab / Shift+Tab always switch question(); ←/→ too, unless the free-text row is being typed into.
  const switchTab = (stroke: {key: string}, step: 1 | -1) => {
    if (task.busy()) return;
    if (!several || (typing() && (stroke.key === 'left' || stroke.key === 'right'))) return false;
    const count = request.questions.length + 1;
    const at = review() ? request.questions.length : state().tab;
    goTo((at + (step < 0 ? count - 1 : 1)) % count);
  };
  useKeybindings({
    Tabs: {'tabs:next': stroke => switchTab(stroke, 1), 'tabs:previous': stroke => switchTab(stroke, -1)},
  });
  useKeybindings(
    {},
    {
      onKey: (input, key) => {
        if (key.eventType === 'release' || task.busy()) return;
        if (typing()) {
          const result = applyCursorEditKey(
            {text: answer().other, cursor: otherCursor()},
            input,
            key,
            OTHER_MAX_LENGTH,
            pasteOtherFromClipboard,
          );
          if (result.next) applyOtherEdit(result.next);
          return result.handled ? true : undefined;
        }
        if (!key.ctrl && !key.meta && !key.super && /^[1-9]$/.test(input)) {
          const index = Number(input) - 1;
          if (review()) {
            if (index === 0) {
              setReviewCursor(0);
              submit();
              return true;
            }
            if (index === 1) {
              setReviewCursor(1);
              dismiss();
              return true;
            }
            return;
          }
          const optionsCount = question().options.length;
          if (index < optionsCount) {
            const next = choose(question(), answer(), index);
            update(next);
            if (!question().multiple) setOtherCursor(0);
            task.setMessage('');
            moveCursorTo(index);
            if (!question().multiple) advance(next);
            return true;
          }
          if (index === optionsCount) {
            moveCursorTo(otherRow());
            return true;
          }
          if (index === optionsCount + 1) {
            moveCursorTo(chatRow());
            dismiss();
            return true;
          }
          return;
        }
        if (
          !review() &&
          question().multiple &&
          cursor() < otherRow() &&
          !key.ctrl &&
          !key.meta &&
          !key.super &&
          input === ' '
        ) {
          const next = choose(question(), answer(), cursor());
          update(next);
          task.setMessage('');
          return true;
        }
      },
    },
  );
  const muted = color('foregroundMuted');
  const chips = createMemo(() => [
    ...request.questions.map((q, i) => `${answersFor(q, state().answers[i]!).length ? '☒' : '☐'} ${q.header}`),
    ...(several ? [tr('Submit', 'Gửi')] : []),
  ]);
  const selectedChip = () => (review() ? chips()[chips().length - 1]! : chips()[state().tab]!);
  const optionItems = createMemo<OptionItem[]>(() => [
    ...question().options.map((option, i) => ({
      id: String(i),
      label: option.label,
      prefix: question().multiple ? (answer().chosen.includes(i) ? '[✔] ' : '[ ] ') : undefined,
    })),
    {
      id: 'other',
      label: answer().other
        ? typing()
          ? sliceCursorWindow(answer().other, otherCursor(), Math.max(4, width() - 6 - (question().multiple ? 4 : 0)))
          : answer().other
        : tr('Type something.', 'Nhập câu trả lời.'),
      muted: !answer().other,
      prefix: question().multiple && answer().other ? '[✔] ' : undefined,
    },
    ...(question().multiple ? [{id: 'done', label: tr('Next', 'Tiếp'), numbered: false}] : []),
  ]);
  const width = () => size.width - 2;
  const questionRows = createMemo(() => wrapText(safeText(question().question), width()).map(line => line.trimEnd()));
  const position = () => `${state().tab + 1}/${request.questions.length}`;
  const dense = () => compact() && question().multiple && question().options.length === 6 && !review();
  const tabLabels = () =>
    Object.fromEntries(
      chips().map((chip, i) => [
        chip,
        i === request.questions.length
          ? tr('Send', 'Gửi')
          : `${answersFor(request.questions[i]!, state().answers[i]!).length ? '✓' : ''}${i + 1}`,
      ]),
    );
  const tabBar = (inline = false) => (
    <PanelTabs
      tabs={chips()}
      selected={selectedChip()}
      onSelect={value => goTo(chips().indexOf(value))}
      compact={inline}
      labels={inline ? tabLabels() : undefined}
      isActive={!task.busy()}
    />
  );
  const triggerNextTab = () => {
    switchTab({key: 'tab'}, 1);
  };
  const footerItems = createMemo<FooterActionItem[]>(() => {
    if (typing()) {
      if (compact()) {
        return [
          {id: 'confirm', keys: 'Enter', label: tr('confirm', 'xác nhận'), onTrigger: triggerSubmit},
          {id: 'stop', keys: 'Esc', label: tr('stop', 'dừng'), onTrigger: triggerClose},
        ];
      }
      return [
        {id: 'confirm', keys: 'Enter', label: tr('confirm', 'xác nhận'), onTrigger: triggerSubmit},
        ...(several ? [{id: 'tab', keys: 'Tab', label: tr('questions', 'câu hỏi'), onTrigger: triggerNextTab}] : []),
        {id: 'stop', keys: 'Esc', label: tr('stop editing', 'dừng nhập'), onTrigger: triggerClose},
      ];
    }
    if (review()) {
      return [
        {id: 'select', keys: 'Enter', label: tr('select', 'chọn'), onTrigger: triggerSubmit},
        compact()
          ? {id: 'tab', keys: '←/→', label: '', onTrigger: several ? triggerNextTab : undefined}
          : {
              id: 'tab',
              keys: 'Tab/←/→',
              label: tr('questions', 'câu hỏi'),
              onTrigger: several ? triggerNextTab : undefined,
            },
        {id: 'cancel', keys: 'Esc', label: tr('cancel', 'hủy'), onTrigger: triggerClose},
      ];
    }
    if (question().multiple) {
      if (compact()) {
        return [
          {id: 'toggle', keys: 'Space', label: tr('toggle', 'bật/tắt'), onTrigger: triggerToggle},
          several
            ? {id: 'tab', keys: '←/→', label: '', onTrigger: triggerNextTab}
            : {id: 'select', keys: 'Enter', label: '', onTrigger: triggerSubmit},
          {id: 'cancel', keys: 'Esc', label: tr('cancel', 'hủy'), onTrigger: triggerClose},
        ];
      }
      return [
        {id: 'toggle', keys: 'Space', label: tr('toggle', 'bật/tắt'), onTrigger: triggerToggle},
        {id: 'select', keys: 'Enter', label: tr('select', 'chọn'), onTrigger: triggerSubmit},
        several
          ? {id: 'tab', keys: 'Tab/←/→', label: tr('questions', 'câu hỏi'), onTrigger: triggerNextTab}
          : {id: 'move', keys: '↑/↓', label: tr('move', 'di chuyển')},
        {id: 'cancel', keys: 'Esc', label: tr('cancel', 'hủy'), onTrigger: triggerClose},
      ];
    }
    if (compact()) {
      return [
        {id: 'select', keys: 'Enter', label: tr('select', 'chọn'), onTrigger: triggerSubmit},
        several ? {id: 'tab', keys: '←/→', label: '', onTrigger: triggerNextTab} : {id: 'move', keys: '↑/↓', label: ''},
        {id: 'cancel', keys: 'Esc', label: tr('cancel', 'hủy'), onTrigger: triggerClose},
      ];
    }
    return [
      {id: 'select', keys: 'Enter', label: tr('select', 'chọn'), onTrigger: triggerSubmit},
      several
        ? {id: 'tab', keys: 'Tab/←/→', label: tr('questions', 'câu hỏi'), onTrigger: triggerNextTab}
        : {id: 'move', keys: '↑/↓', label: tr('move', 'di chuyển')},
      {id: 'cancel', keys: 'Esc', label: tr('cancel', 'hủy'), onTrigger: triggerClose},
    ];
  });
  return (
    <DialogFrame
      width={size.width}
      header={{
        title: review()
          ? tr('Review your answers', 'Xem lại câu trả lời')
          : `${tr('Question', 'Câu hỏi')} ${position()} · ${truncateText(question().header, compact() ? (several ? 9 : 20) : 24)}`,
        subtitle: queueCount() > 1 ? tr(`(1 of ${queueCount()} pending)`, `(1/${queueCount()} đang chờ)`) : undefined,
      }}
      headerExtra={several && compact() ? tabBar(true) : undefined}
      ruleGlyph={dense() ? false : undefined}
      accent={muted}
      subject={
        <>
          {several && !compact() ? tabBar() : null}
          {!review() ? <TextLine bold>{questionRows()[0]!}</TextLine> : null}
        </>
      }
      body={
        <DialogBody maxRows={size.visibleRows + 2} active={!task.busy()}>
          {review() ? (
            request.questions.map((q, i) => (
              <TextLine>{`· ${q.question} → ${answersFor(q, state().answers[i]!).join(', ') || tr('(unanswered)', '(chưa trả lời)')}`}</TextLine>
            ))
          ) : (
            <>
              {questionRows().length > 1 ? <TextLine bold>{questionRows().slice(1).join('\n')}</TextLine> : null}
              {question().multiple ? (
                <TextLine color={muted}>{tr('Select all that apply.', 'Chọn tất cả phương án phù hợp.')}</TextLine>
              ) : null}
              {question().options.map(option => (
                <TextLine color={muted}>{`${option.label} · ${option.description}`}</TextLine>
              ))}
              {answer().other.length > width() - 5 ? (
                <TextLine>{`${tr('Other', 'Khác')}: ${answer().other}`}</TextLine>
              ) : null}
              {dense() && task.message() ? <TextLine color={color('warning')}>{task.message()}</TextLine> : null}
            </>
          )}
        </DialogBody>
      }
      options={
        <>
          {review() ? (
            <OptionList
              items={[
                {id: 'submit', label: tr('Submit answers', 'Gửi câu trả lời')},
                {id: 'cancel', label: tr('Cancel', 'Hủy')},
              ]}
              cursor={reviewCursor()}
              onCursorChange={setReviewCursor}
              isActive={!task.busy()}
              width={width()}
            />
          ) : (
            <>
              <OptionList
                items={optionItems()}
                cursor={cursor()}
                onCursorChange={moveCursorTo}
                onWheel={direction => moveCursorTo(Math.max(0, Math.min(chatRow(), cursor() + direction)))}
                isActive={!task.busy()}
                singleLine
                width={width()}
              />
              <OptionList
                items={[{id: 'chat', label: tr('Chat about this', 'Trao đổi thêm')}]}
                cursor={cursor() - chatRow()}
                onCursorChange={() => moveCursorTo(chatRow())}
                onWheel={direction => moveCursorTo(Math.max(0, Math.min(chatRow(), cursor() + direction)))}
                isActive={!task.busy()}
                start={otherRow() + 2}
                width={width()}
              />
            </>
          )}
          {task.message() && !dense() ? (
            <TextLine color={color('warning')} wrap="truncate-end">
              {task.message()}
            </TextLine>
          ) : null}
        </>
      }
      footer={<ClickableFooterBar isActive={!task.busy()} wrap items={footerItems()} />}
    />
  );
}
