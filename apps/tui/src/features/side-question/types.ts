import type {Accessor} from 'solid-js';

export type SideQuestionPhase = 'idle' | 'streaming' | 'answered' | 'error';

export interface SideQuestionState {
  readonly phase: SideQuestionPhase;
  readonly question: string;
  readonly answer: string;
  readonly error: string;
  readonly copied: boolean;
  readonly startedAt: number | null;
}

export interface SideQuestionController {
  readonly state: Accessor<SideQuestionState>;
  readonly open: Accessor<boolean>;
  readonly busy: Accessor<boolean>;
  ask: (question: string) => void;
  dismiss: () => void;
  cancel: () => void;
  copy: () => Promise<boolean>;
}
