import type {UndoInput, UndoPreview, UndoRedoOutcome} from '@cosmew/contracts';
import {executeOneStepRedo} from './one-step-redo';
import {buildUndoPreview, findUndoCandidate, type HistoryPorts} from './one-step-shared';
import {executeOneStepUndo} from './one-step-undo';

export function oneStepHistory(ports: HistoryPorts) {
  return {
    preview(sessionId: string): UndoPreview | null {
      ports.assertIdle(sessionId);
      const target = findUndoCandidate(ports, sessionId);
      return target ? buildUndoPreview(ports, target) : null;
    },
    undo(sessionId: string, input: UndoInput, signal?: AbortSignal): Promise<UndoRedoOutcome> {
      return executeOneStepUndo(ports, sessionId, input, signal);
    },
    redo(sessionId: string, signal?: AbortSignal): Promise<UndoRedoOutcome> {
      return executeOneStepRedo(ports, sessionId, signal);
    },
  };
}
