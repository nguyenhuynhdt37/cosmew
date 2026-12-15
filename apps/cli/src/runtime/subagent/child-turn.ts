import type {HookPort} from '@cosmew/contracts';
import type {ChildRunContext, SubagentManager} from '@cosmew/agents';
import {prepareChildExecutionEnvironment, type ChildTurnMutableState} from './child-dispatcher';
import {runChildTurnStream} from './child-stream';
import type {HooksAndAutomationDeps, SubagentManagerFactoryOptions} from './types';

export function createChildTurnRunner(params: {
  deps: HooksAndAutomationDeps;
  options: SubagentManagerFactoryOptions;
  activeHooks: HookPort;
  createSubagentManager: (options: SubagentManagerFactoryOptions) => SubagentManager;
}) {
  const {deps, options, activeHooks, createSubagentManager} = params;

  return async function* (runContext: ChildRunContext, childSignal: AbortSignal) {
    const state: ChildTurnMutableState = {
      activeSelection: runContext.selection,
      activeReasoningEffort: runContext.reasoningEffort,
    };
    const env = prepareChildExecutionEnvironment({
      deps,
      activeHooks,
      createSubagentManager,
      runContext,
      state,
    });
    try {
      yield* runChildTurnStream({
        deps,
        options,
        runContext,
        childSignal,
        initialChildMessages: env.initialChildMessages,
        conversationWiring: env.conversationWiring,
        state,
      });
    } finally {
      await env.cleanup();
    }
  };
}
