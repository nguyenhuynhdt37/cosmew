import {z} from 'zod';

export const verificationModeSchema = z.enum(['off', 'light', 'strict', 'adaptive']);
export type VerificationMode = z.infer<typeof verificationModeSchema>;
const enabledModeSchema = verificationModeSchema.exclude(['off']);
const count = z.number().int().nonnegative();
const budgetSchema = z.strictObject({
  maxSteps: count.optional(),
  maxToolCalls: count.optional(),
  maxTokens: count.optional(),
  maxDurationMs: count.optional(),
  maxCostUSD: z.number().nonnegative().optional(),
});
export const verificationSettingsSchema = z.strictObject({
  mode: verificationModeSchema,
  budget: budgetSchema.optional(),
});
export type VerificationSettings = z.infer<typeof verificationSettingsSchema>;

export const VERIFICATION_MODE_DESCRIPTIONS: Record<VerificationMode, string> = {
  off: 'Finish as usual.',
  light: 'Check available evidence and identify anything still uncertain.',
  strict: 'Require fresh evidence for each user requirement before marking the work verified.',
  adaptive: 'Check available evidence and identify gaps, like Light in this release.',
};

export const verificationOraclePathSchema = z
  .string()
  .min(1)
  .max(240)
  .refine(
    path =>
      /^[\w./-]+$/.test(path) && !path.startsWith('/') && !path.split('/').some(part => part === '..' || part === ''),
  );
export const verificationProposalSchema = z.strictObject({
  sourceId: z
    .string()
    .max(64)
    .regex(/^(?:user|history):\d+$/),
  text: z.string().trim().min(1).max(500),
  command: z.string().trim().min(1).max(240).optional(),
  oracles: z.array(verificationOraclePathSchema).max(8).optional(),
});
export type VerificationProposal = z.infer<typeof verificationProposalSchema>;

const oracle = z.object({
  path: z.string(),
  canonicalPath: z.string().optional(),
  digest: z.string().optional(),
  status: z.enum(['pinned', 'modified', 'unavailable']),
});
export type VerificationOracle = z.infer<typeof oracle>;
const criterionStatus = z.enum(['pass', 'fail', 'unknown', 'blocked']);
const criterion = z.object({
  id: z.string(),
  sourceId: z.string(),
  sourceDigest: z.string(),
  acceptedSeq: z.number().int(),
  text: z.string(),
  binding: z.boolean(),
  commands: z.array(z.string()).optional(),
  writePath: z.string().optional(),
  oracles: z.array(oracle),
  status: criterionStatus,
  reason: z.string(),
  evidenceIds: z.array(z.string()),
});
export type VerificationCriterion = z.infer<typeof criterion>;
const evidence = z.object({
  id: z.string(),
  callId: z.string(),
  kind: z.enum(['check', 'write', 'diagnostic']),
  generation: count,
  stale: z.boolean(),
  status: criterionStatus,
  reason: z.string(),
  command: z.string().optional(),
  exitCode: z.number().int().optional(),
  digest: z.string().optional(),
  outputId: z.string().optional(),
});
export type VerificationEvidence = z.infer<typeof evidence>;

export const verificationVerdictSchema = z.object({
  turnId: z.string(),
  mode: enabledModeSchema,
  status: criterionStatus,
  stopReason: z.enum([
    'in_progress',
    'verified',
    'reported',
    'budget',
    'repeated_failure',
    'round_limit',
    'unavailable',
    'cancelled',
    'interrupted',
  ]),
  generation: count,
  criteria: z.array(criterion),
  evidence: z.array(evidence),
  required: count,
  passed: count,
  budget: z.object({
    limits: budgetSchema,
    used: z.object({
      steps: count,
      toolCalls: count,
      tokens: count,
      durationMs: count,
      knownCostUSD: z.number().nonnegative(),
    }),
    corrections: count,
  }),
});
export type VerificationVerdict = z.infer<typeof verificationVerdictSchema>;
export interface VerificationSnapshot {
  mode: VerificationMode;
  settingsMode: VerificationMode;
  verdict: VerificationVerdict | null;
}
export type VerificationEvent =
  | {type: 'verification.started'; verdict: VerificationVerdict}
  | {type: 'verification.updated'; verdict: VerificationVerdict; continuing?: true}
  | {type: 'verification.completed'; verdict: VerificationVerdict};

/** Trusted dispatch metadata; never inferred from a tool's content. */
export const verificationObservationSchema = z.object({
  rootCommand: z.literal(true).optional(),
  readOnlyPoll: z.literal(true).optional(),
  changedPaths: z.array(z.string()).max(64).optional(),
  unscopedChange: z.literal(true).optional(),
  diagnostics: z
    .array(z.object({path: z.string(), newErrors: count}))
    .max(64)
    .optional(),
});
export interface VerificationDispatch {
  propose(proposal: VerificationProposal, signal?: AbortSignal): Promise<boolean>;
}

export function recoveredVerification(
  recovery?: import('./recovery').RecoveredConversation,
): VerificationVerdict | null {
  for (const turn of [...(recovery?.turns ?? [])].reverse()) {
    const data = turn.events.findLast(
      e =>
        e.data.type === 'verification.completed' ||
        e.data.type === 'verification.updated' ||
        e.data.type === 'verification.started',
    )?.data;
    if (!data || !('verdict' in data)) continue;
    if (
      data.type === 'verification.completed' &&
      (turn.state === 'completed' ||
        data.verdict.stopReason === 'cancelled' ||
        data.verdict.stopReason === 'interrupted')
    )
      return structuredClone(data.verdict);
    return structuredClone({...data.verdict, status: 'unknown', stopReason: 'interrupted'});
  }
  return null;
}
