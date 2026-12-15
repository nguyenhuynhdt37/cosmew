import {createMemo, createSignal, onCleanup} from 'solid-js';
import {callClient} from '../../platform/client-call';
import type {OptionItem} from '../../ui/input/option-list';
import {useClient as useFutrynClient, useClientState} from '../../contexts/client';
import {useOverlay} from '../../contexts/overlay';
import {useTheme} from '../../contexts/theme';
import {useTranslateText} from '../../contexts/ui-language';
import {safeText, wrapText} from '../../ui/primitives/text-line';
import {useDialogRows} from '../../ui/dialog/dialog-layout';
import type {FooterActionItem} from '../../ui/layout/action-bar';
import {useDialogSize, useDialogTask} from '../../ui/dialog/picker-dialog';
import {answersFor, choose, collect, stateFor} from './logic';
import {sliceCursorWindow} from '../../ui/input/text-cursor';
import {buildQuestionFooterItems} from './footer-items';
import {useQuestionKeybindings} from './keybindings';
import type {QuestionRequestDialogProps} from './view-types';

export function useQuestionRequest(props: QuestionRequestDialogProps) {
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
    if (props.pendingCount === undefined) return live;
    return live !== initialLiveCount ? live : props.pendingCount;
  });

  const [state, setState] = createSignal(stateFor(props.request));
  const [cursors, setCursors] = createSignal<number[]>(props.request.questions.map(() => 0));
  const [otherCursors, setOtherCursors] = createSignal<number[]>(props.request.questions.map(() => 0));
  const [typingOther, setTypingOther] = createSignal(false);
  const [review, setReview] = createSignal(false);
  const [reviewCursor, setReviewCursor] = createSignal(0);

  const request = () => props.request;
  const several = () => props.request.questions.length > 1;

  const dismiss = () => {
    if (task.busy()) return;
    void task.run(async () => {
      await callClient(client, 'dismissQuestion', props.request.questionId);
      if (!client.listPendingQuestions().length) close();
    });
  };

  onCleanup(() => {
    const dismissOnUnmount = props.dismissOnUnmount ?? true;
    if (dismissOnUnmount && client.listPendingQuestions().some(q => q.questionId === props.request.questionId)) {
      void callClient(client, 'dismissQuestion', props.request.questionId).catch(() => {});
    }
  });

  const question = () => props.request.questions[state().tab]!;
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
    const result = collect(props.request, state());
    if (!result.ok) {
      const missingTab = result.missing;
      setState(s => ({...s, tab: missingTab}));
      setReview(false);
      setTypingOther((cursors()[missingTab] ?? 0) === props.request.questions[missingTab]?.options.length);
      task.setMessage(tr('Answer every question, or Esc to dismiss.', 'Trả lời mọi câu hỏi hoặc nhấn Esc để bỏ qua.'));
      return;
    }
    void task.run(async () => {
      await callClient(client, 'answerQuestion', props.request.questionId, result.answers);
      if (!client.listPendingQuestions().length) close();
    });
  };

  const goTo = (tab: number) => {
    if (task.busy()) return;
    task.setMessage('');
    const nextReview = tab >= props.request.questions.length;
    const nextTab = Math.min(tab, props.request.questions.length - 1);
    setReview(nextReview);
    setState(s => ({...s, tab: nextTab}));
    setTypingOther(!nextReview && (cursors()[nextTab] ?? 0) === props.request.questions[nextTab]?.options.length);
  };

  /** One question() answered: the last (or only) one submits, otherwise move on. */
  const advance = (next: ReturnType<typeof answer>) => {
    if (task.busy()) return;
    const answers = state().answers.map((a, i) => (i === state().tab ? next : a));
    if (!several()) {
      const result = collect(props.request, {...state(), answers});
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
        await callClient(client, 'answerQuestion', props.request.questionId, result.answers);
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
    if (cursor() === doneRow()) {
      advance(answer());
      return;
    }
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
      advance(next);
      return;
    }
    const next = choose(question(), answer(), cursor());
    update(next);
    if (!question().multiple) setOtherCursor(0);
    task.setMessage('');
    if (!question().multiple) advance(next);
  };

  const rows = () => (review() ? 2 : chatRow() + 1);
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
    if (!review()) {
      activate();
      return;
    }
    if (reviewCursor() === 0) submit();
    else dismiss();
  };

  const triggerToggle = () => {
    if (task.busy() || review() || !question().multiple || cursor() >= otherRow()) return;
    const next = choose(question(), answer(), cursor());
    update(next);
    task.setMessage('');
  };

  const {triggerNextTab} = useQuestionKeybindings({
    request,
    busy: task.busy,
    review,
    several,
    typing,
    state,
    question,
    answer,
    cursor,
    otherCursor,
    otherRow,
    chatRow,
    rows,
    setReviewCursor,
    setOtherCursor,
    moveCursorTo,
    update,
    applyOtherEdit,
    clearMessage: () => task.setMessage(''),
    goTo,
    advance,
    submit,
    dismiss,
    triggerClose,
    triggerSubmit,
    readClipboard: () => props.readClipboard,
  });

  const width = () => size.width - 2;
  const muted = () => color('foregroundMuted');
  const chips = createMemo(() => [
    ...props.request.questions.map((q, i) => `${answersFor(q, state().answers[i]!).length ? '☒' : '☐'} ${q.header}`),
    ...(several() ? [tr('Submit', 'Gửi')] : []),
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

  const questionRows = createMemo(() => wrapText(safeText(question().question), width()).map(line => line.trimEnd()));
  const position = () => `${state().tab + 1}/${props.request.questions.length}`;
  const dense = () => compact() && question().multiple && question().options.length === 6 && !review();

  const tabLabels = () =>
    Object.fromEntries(
      chips().map((chip, i) => [
        chip,
        i === props.request.questions.length
          ? tr('Send', 'Gửi')
          : `${answersFor(props.request.questions[i]!, state().answers[i]!).length ? '✓' : ''}${i + 1}`,
      ]),
    );

  const footerItems = createMemo<FooterActionItem[]>(() =>
    buildQuestionFooterItems({
      typing: typing(),
      review: review(),
      multiple: Boolean(question().multiple),
      compact: compact(),
      several: several(),
      tr,
      triggerSubmit,
      triggerClose,
      triggerToggle,
      triggerNextTab,
    }),
  );

  return {
    request,
    tr,
    task,
    size,
    color,
    compact,
    queueCount,
    state,
    review,
    reviewCursor,
    setReviewCursor,
    several,
    question,
    answer,
    cursor,
    otherRow,
    chatRow,
    moveCursorTo,
    goTo,
    width,
    muted,
    chips,
    selectedChip,
    optionItems,
    questionRows,
    position,
    dense,
    tabLabels,
    footerItems,
  };
}

export type QuestionController = ReturnType<typeof useQuestionRequest>;
