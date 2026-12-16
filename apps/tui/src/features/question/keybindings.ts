import type {Accessor, Setter} from 'solid-js';
import type {PendingQuestion} from '@cosmew/contracts';
import {createKeybindings as useKeybindings, useKeymap} from '../../contexts/keymap';
import {applyCursorEditKey, insertAtCursor, useInlinePaste} from '../../ui/input/text-cursor';
import {choose} from './logic';
import type {QuestionAnswerState, QuestionDialogState} from './types';
import {OTHER_MAX_LENGTH} from './view-types';

export interface QuestionKeybindingsDeps {
  request: Accessor<PendingQuestion>;
  busy: Accessor<boolean>;
  selection: {
    review: Accessor<boolean>;
    several: Accessor<boolean>;
    typing: Accessor<boolean>;
    state: Accessor<QuestionDialogState>;
    question: Accessor<PendingQuestion['questions'][number]>;
    answer: Accessor<QuestionAnswerState>;
    cursor: Accessor<number>;
    otherCursor: Accessor<number>;
    otherRow: Accessor<number>;
    chatRow: Accessor<number>;
    rows: Accessor<number>;
  };
  navigation: {
    setReviewCursor: Setter<number>;
    setOtherCursor: (value: number) => void;
    moveCursorTo: (value: number) => void;
    goTo: (tab: number) => void;
  };
  editing: {
    update: (next: QuestionAnswerState) => void;
    applyOtherEdit: (next?: {text: string; cursor: number}) => void;
    clearMessage: () => void;
    readClipboard: Accessor<(() => Promise<string | undefined>) | undefined>;
  };
  actions: {
    advance: (next: QuestionAnswerState) => void;
    submit: () => void;
    dismiss: () => void;
    triggerClose: () => void;
    triggerSubmit: () => void;
  };
}

export function useQuestionKeybindings(deps: QuestionKeybindingsDeps) {
  const {request, busy, selection, navigation, editing, actions} = deps;

  useKeymap({
    close: () => {
      actions.triggerClose();
    },
    previous: () => {
      if (busy()) return;
      if (selection.review()) navigation.setReviewCursor(c => (c + 1) % 2);
      else navigation.moveCursorTo((selection.cursor() + selection.rows() - 1) % selection.rows());
    },
    next: () => {
      if (busy()) return;
      if (selection.review()) navigation.setReviewCursor(c => (c + 1) % 2);
      else navigation.moveCursorTo((selection.cursor() + 1) % selection.rows());
    },
    submit: () => {
      actions.triggerSubmit();
    },
  });

  const pasteOtherFromClipboard = useInlinePaste({
    active: () => !busy() && selection.typing(),
    get readClipboard() {
      return editing.readClipboard();
    },
    onText: raw =>
      editing.applyOtherEdit(
        insertAtCursor({text: selection.answer().other, cursor: selection.otherCursor()}, raw, true, OTHER_MAX_LENGTH),
      ),
  });

  // Tab câu hỏi: Tab / Shift+Tab luôn chuyển question(); ←/→ cũng vậy, trừ khi đang gõ ở dòng nhập tự do.
  const switchTab = (stroke: {key: string}, step: 1 | -1) => {
    if (busy()) return;
    if (!selection.several() || (selection.typing() && (stroke.key === 'left' || stroke.key === 'right'))) return false;
    const count = request().questions.length + 1;
    const at = selection.review() ? request().questions.length : selection.state().tab;
    navigation.goTo((at + (step < 0 ? count - 1 : 1)) % count);
  };

  useKeybindings({
    Tabs: {'tabs:next': stroke => switchTab(stroke, 1), 'tabs:previous': stroke => switchTab(stroke, -1)},
  });

  useKeybindings(
    {},
    {
      onKey: (input, key) => {
        if (key.eventType === 'release' || busy()) return;
        if (selection.typing()) {
          const result = applyCursorEditKey(
            {text: selection.answer().other, cursor: selection.otherCursor()},
            input,
            key,
            OTHER_MAX_LENGTH,
            pasteOtherFromClipboard,
          );
          if (result.next) editing.applyOtherEdit(result.next);
          return result.handled ? true : undefined;
        }
        if (!key.ctrl && !key.meta && !key.super && /^[1-9]$/.test(input)) {
          const index = Number(input) - 1;
          if (selection.review()) {
            if (index === 0) {
              navigation.setReviewCursor(0);
              actions.submit();
              return true;
            }
            if (index === 1) {
              navigation.setReviewCursor(1);
              actions.dismiss();
              return true;
            }
            return;
          }
          const optionsCount = selection.question().options.length;
          if (index < optionsCount) {
            const next = choose(selection.question(), selection.answer(), index);
            editing.update(next);
            if (!selection.question().multiple) navigation.setOtherCursor(0);
            editing.clearMessage();
            navigation.moveCursorTo(index);
            if (!selection.question().multiple) actions.advance(next);
            return true;
          }
          if (index === optionsCount) {
            navigation.moveCursorTo(selection.otherRow());
            return true;
          }
          if (index === optionsCount + 1) {
            navigation.moveCursorTo(selection.chatRow());
            actions.dismiss();
            return true;
          }
          return;
        }
        if (
          !selection.review() &&
          selection.question().multiple &&
          selection.cursor() < selection.otherRow() &&
          !key.ctrl &&
          !key.meta &&
          !key.super &&
          input === ' '
        ) {
          const next = choose(selection.question(), selection.answer(), selection.cursor());
          editing.update(next);
          editing.clearMessage();
          return true;
        }
      },
    },
  );

  const triggerNextTab = () => {
    switchTab({key: 'tab'}, 1);
  };

  return {triggerNextTab};
}
