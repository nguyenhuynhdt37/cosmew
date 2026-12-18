export {useSideQuestion, type UseSideQuestionOptions} from './use-side-question';
export {SideQuestionCard, type SideQuestionCardProps} from './views/side-question-card';
export {
  availableSideQuestionActions,
  canHandleSideQuestionShortcut,
  computeSideQuestionCardRows,
  computeSideQuestionLayout,
  formatSideQuestionBody,
  formatSideQuestionError,
  INITIAL_SIDE_QUESTION_STATE,
  sideQuestionHeaderParts,
  sideQuestionShortcutHint,
} from './logic';
export type {
  SideQuestionBodyView,
  SideQuestionHeaderParts,
  SideQuestionLayout,
  SideQuestionShortcutContext,
  SideQuestionShortcutEligibility,
} from './logic';
export type {SideQuestionController, SideQuestionPhase, SideQuestionState} from './types';
