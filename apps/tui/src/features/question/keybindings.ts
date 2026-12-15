import type {Accessor, Setter} from 'solid-js';
import type {PendingQuestion} from '@cosmew/contracts';
import {createKeybindings as useKeybindings, useKeymap} from '../../contexts/keymap';
import {choose} from './logic';
import type {QuestionAnswerState, QuestionDialogState} from './types';
import {applyCursorEditKey, insertAtCursor, useInlinePaste} from '../../ui/input/text-cursor';
import {OTHER_MAX_LENGTH} from './view-types';

export interface QuestionKeybindingsDeps {
  request: Accessor<PendingQuestion>;
  busy: Accessor<boolean>;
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
  setReviewCursor: Setter<number>;
  setOtherCursor: (value: number) => void;
  moveCursorTo: (value: number) => void;
  update: (next: QuestionAnswerState) => void;
  applyOtherEdit: (next?: {text: string; cursor: number}) => void;
  clearMessage: () => void;
  goTo: (tab: number) => void;
  advance: (next: QuestionAnswerState) => void;
  submit: () => void;
  dismiss: () => void;
  triggerClose: () => void;
  triggerSubmit: () => void;
  readClipboard: Accessor<(() => Promise<string | undefined>) | undefined>;
}

export function useQuestionKeybindings(deps: QuestionKeybindingsDeps) {
  useKeymap({
    close: () => {
      deps.triggerClose();
    },
    previous: () => {
      if (deps.busy()) return;
      if (deps.review()) deps.setReviewCursor(c => (c + 1) % 2);
      else deps.moveCursorTo((deps.cursor() + deps.rows() - 1) % deps.rows());
    },
    next: () => {
      if (deps.busy()) return;
      if (deps.review()) deps.setReviewCursor(c => (c + 1) % 2);
      else deps.moveCursorTo((deps.cursor() + 1) % deps.rows());
    },
    submit: () => {
      deps.triggerSubmit();
    },
  });

  const pasteOtherFromClipboard = useInlinePaste({
    active: () => !deps.busy() && deps.typing(),
    get readClipboard() {
      return deps.readClipboard();
    },
    onText: raw =>
      deps.applyOtherEdit(
        insertAtCursor({text: deps.answer().other, cursor: deps.otherCursor()}, raw, true, OTHER_MAX_LENGTH),
      ),
  });

  // Tabs: Tab / Shift+Tab always switch question(); ←/→ too, unless the free-text row is being typed into.
  const switchTab = (stroke: {key: string}, step: 1 | -1) => {
    if (deps.busy()) return;
    if (!deps.several() || (deps.typing() && (stroke.key === 'left' || stroke.key === 'right'))) return false;
    const count = deps.request().questions.length + 1;
    const at = deps.review() ? deps.request().questions.length : deps.state().tab;
    deps.goTo((at + (step < 0 ? count - 1 : 1)) % count);
  };

  useKeybindings({
    Tabs: {'tabs:next': stroke => switchTab(stroke, 1), 'tabs:previous': stroke => switchTab(stroke, -1)},
  });

  useKeybindings(
    {},
    {
      onKey: (input, key) => {
        if (key.eventType === 'release' || deps.busy()) return;
        if (deps.typing()) {
          const result = applyCursorEditKey(
            {text: deps.answer().other, cursor: deps.otherCursor()},
            input,
            key,
            OTHER_MAX_LENGTH,
            pasteOtherFromClipboard,
          );
          if (result.next) deps.applyOtherEdit(result.next);
          return result.handled ? true : undefined;
        }
        if (!key.ctrl && !key.meta && !key.super && /^[1-9]$/.test(input)) {
          const index = Number(input) - 1;
          if (deps.review()) {
            if (index === 0) {
              deps.setReviewCursor(0);
              deps.submit();
              return true;
            }
            if (index === 1) {
              deps.setReviewCursor(1);
              deps.dismiss();
              return true;
            }
            return;
          }
          const optionsCount = deps.question().options.length;
          if (index < optionsCount) {
            const next = choose(deps.question(), deps.answer(), index);
            deps.update(next);
            if (!deps.question().multiple) deps.setOtherCursor(0);
            deps.clearMessage();
            deps.moveCursorTo(index);
            if (!deps.question().multiple) deps.advance(next);
            return true;
          }
          if (index === optionsCount) {
            deps.moveCursorTo(deps.otherRow());
            return true;
          }
          if (index === optionsCount + 1) {
            deps.moveCursorTo(deps.chatRow());
            deps.dismiss();
            return true;
          }
          return;
        }
        if (
          !deps.review() &&
          deps.question().multiple &&
          deps.cursor() < deps.otherRow() &&
          !key.ctrl &&
          !key.meta &&
          !key.super &&
          input === ' '
        ) {
          const next = choose(deps.question(), deps.answer(), deps.cursor());
          deps.update(next);
          deps.clearMessage();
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
