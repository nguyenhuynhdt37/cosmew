import {verificationQaCallInputSchema, type ToolDescriptor, type VerificationDispatch} from '@cosmew/contracts';
import type {ToolHandler} from './types';

export const verificationQaDescriptor: ToolDescriptor = {
  name: 'verify_qa',
  capability: 'agent.spawn',
  description:
    'Ask the independent read-only or interactive QA subagent to test the current changes or app before finishing and return structured defects. QA cannot edit files or accept self-certified verdicts.',
  inputSchema: {
    type: 'object',
    properties: {
      focus: {type: 'string', minLength: 1, maxLength: 800, description: 'Suggested area to test'},
      url: {
        type: 'string',
        minLength: 1,
        maxLength: 512,
        format: 'uri',
        pattern: '^[Hh][Tt][Tt][Pp][Ss]?://[^/?#@]+(?:[/?#]|$)',
        description: 'Loopback or allowed HTTP(S) URL without credentials',
      },
      scenarios: {type: 'array', items: {type: 'string', minLength: 1, maxLength: 400}, maxItems: 8},
    },
    additionalProperties: false,
  },
};

export function verificationQaHandler(verification: VerificationDispatch): ToolHandler {
  return {
    descriptor: verificationQaDescriptor,
    available: () => typeof verification.runQa === 'function',
    prepare(input) {
      const parsed = verificationQaCallInputSchema.safeParse(input);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        const field = issue?.path.join('.') || 'input';
        const message =
          issue?.code === 'unrecognized_keys' ? 'Unrecognized fields' : (issue?.message ?? 'Invalid value');
        return {
          status: 'error',
          code: 'INVALID_INPUT',
          content: `Invalid verify_qa input (${field}: ${message}). Supply valid optional focus (<= 800 chars), loopback/allowed http(s) url, and up to 8 scenarios (<= 400 chars each).`,
        };
      }
      return {
        kind: 'verification-qa',
        target: parsed.data.url ?? 'qa-subagent',
        async execute(signal) {
          return verification.runQa!(parsed.data, signal);
        },
      };
    },
  };
}
