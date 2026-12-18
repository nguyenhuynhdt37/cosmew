import type {Message, Selection, Usage} from '@cosmew/contracts';
import type {AskSideQuestionOptions} from '@cosmew/sdk';
import {runAfterTurnAutoMemory} from './auto-memory';
import type {EphemeralTasksDeps} from './model-routing';
import {runGenerateSessionTitle} from './session-title';
import {runAskSideQuestion} from './side-question';

export function createEphemeralTasks(deps: EphemeralTasksDeps) {
  return {
    askSideQuestion: (
      input: {selection: Selection; messages: readonly Message[]; question: string},
      options?: AbortSignal | AskSideQuestionOptions,
    ): Promise<{text: string; usage?: Usage}> => runAskSideQuestion(deps, input, options),
    afterTurnCompleted: (
      input: {sessionId: string; selection: Selection; messages: readonly Message[]},
      signal?: AbortSignal,
    ): Promise<string[]> => runAfterTurnAutoMemory(deps, input, signal),
    generateSessionTitle: (id: string, signal?: AbortSignal): Promise<string> =>
      runGenerateSessionTitle(deps, id, signal),
  };
}
