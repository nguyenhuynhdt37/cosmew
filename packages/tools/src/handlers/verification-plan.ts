import {verificationProposalSchema, type ToolDescriptor, type VerificationDispatch} from '@cosmew/contracts';
import type {ToolHandler} from './types';

export const verificationPlanDescriptor: ToolDescriptor = {
  name: 'verification_plan',
  capability: 'agent.state',
  description:
    'Propose an observable criterion for an existing user requirement. Proposals never change user requirements or certify completion.',
  inputSchema: {
    type: 'object',
    properties: {
      sourceId: {type: 'string', description: 'Existing requirement ID from the host, such as user:1'},
      text: {type: 'string', description: 'The proposed observable criterion'},
      command: {type: 'string', description: 'Optional simple test or check command'},
      oracles: {
        type: 'array',
        items: {type: 'string'},
        description: 'Workspace-relative test, runner or fixture paths the check depends on',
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
