import {verificationProposalSchema, type ToolDescriptor, type VerificationDispatch} from '@cosmew/contracts';
import type {ToolHandler} from './types';

export const verificationPlanDescriptor: ToolDescriptor = {
  name: 'verification_plan',
  capability: 'agent.state',
  description:
    'Propose a check for an active requirement. Candidates cannot change requirements or certify completion.',
  inputSchema: {
    type: 'object',
    properties: {
      sourceId: {type: 'string', description: 'Host requirement ID'},
      text: {type: 'string', description: 'Observable criterion'},
      command: {type: 'string', description: 'Simple test or check command'},
      oracles: {
        type: 'array',
        items: {type: 'string'},
        description: 'Workspace-relative test, runner and fixture paths',
      },
    },
    required: ['sourceId', 'text'],
    additionalProperties: false,
  },
};

export function verificationPlanHandler(verification: VerificationDispatch): ToolHandler {
  return {
    descriptor: verificationPlanDescriptor,
    available: () => true,
    prepare(input) {
      const proposal = verificationProposalSchema.safeParse(input);
      const invalid = {
        status: 'error',
        code: 'INVALID_INPUT',
        content: 'Supply a valid proposal and an active requirement ID.',
      } as const;
      if (!proposal.success) return invalid;
      return {
        kind: 'verification-plan',
        async execute(signal) {
          return (await verification.propose(proposal.data, signal))
            ? {
                status: 'ok',
                content: 'Candidate recorded. The user requirement and its verification status are unchanged.',
              }
            : invalid;
        },
      };
    },
  };
}
