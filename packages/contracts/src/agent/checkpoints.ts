import type {Message} from '../models/messages';
import type {LessonLearnedEvent} from './lessons';

export type RewindScope = 'conversation' | 'code' | 'both' | 'summarize';
export interface CheckpointView {
  id: string;
  sessionId: string;
  createdAt: string;
  conversationIndex: number;
  prompt: string;
  promptId: string;
  text: string;
  fileChanges: {path: string; additions: number; deletions: number}[];
  files: number;
  restorable: boolean;
}
/** Private contents cross only injected host/store/tool ports, never SDK views or tool results. */
export interface CheckpointFile {
  path: string;
  /** Canonical working root that authorized the original patch. */
  root?: string;
  /** Absent for secret files. Null represents a path that did not exist. */
  before?: string | null;
  unrestorable?: 'secret-file';
  beforeMode: number;
  afterHash: string | null;
  afterMode: number | null;
  additions: number;
  deletions: number;
}
export interface CheckpointRecord extends CheckpointView {
  workspace: string;
  messages: Message[];
  changes: CheckpointFile[];
}
export interface RewindOutcome {
  checkpointId: string;
  scope: RewindScope;
  restored: boolean;
  sessionId?: string;
  code?: string;
  message?: string;
  strategy?: 'model' | 'excerpt';
  fallback?: boolean;
}

/** Metadata for the confirmation dialog. Snapshot contents stay in the backend. */
export interface UndoPreview {
  checkpointId: string;
  files: string[];
  canRestoreFiles: boolean;
}

export interface UndoInput {
  /** Binds the confirmation to the displayed turn. Omit for a direct one-step call. */
  checkpointId?: string;
  scope?: 'both' | 'conversation';
}

export interface UndoRedoOutcome {
  restored: boolean;
  sessionId?: string;
  /** Redacted text of the undone user message. */
  draft?: string;
  learnedLesson?: LessonLearnedEvent;
  code?: string;
  message?: string;
}
