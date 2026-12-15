import {z} from 'zod';
import {toolCallSchema} from '../core/primitives';
import {messageSchema} from '../models/messages';
import {requestContextSchema} from '../telemetry/context-budget';
import {toolResultSchema} from '../tools/tools';

/** Strip the removed `verification` observation field when replaying legacy journal/continuation rows (ADR 0186). */
const stripLegacyVerificationField = (value: unknown): unknown => {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !('verification' in value)) return value;
  const {verification: _legacy, ...rest} = value as Record<string, unknown>;
  return rest;
};

const journalToolResultSchema = z.preprocess(stripLegacyVerificationField, toolResultSchema);
const inheritedToolResultSchema = z.preprocess(
  stripLegacyVerificationField,
  toolResultSchema.omit({content: true, attachments: true, evidenceOutputId: true}),
);

export const turnStateSchema = z.enum(['pending', 'running', 'interrupted', 'completed', 'failed', 'cancelled']);
export type TurnState = z.infer<typeof turnStateSchema>;
const contextIntegritySchema = z.object({
  required: z.number().int().nonnegative(),
  present: z.number().int().nonnegative(),
  restored: z.number().int().nonnegative(),
  missing: z.number().int().nonnegative(),
});
export type ContextIntegrityCounts = z.infer<typeof contextIntegritySchema>;

export const executionEventDataSchema = z.discriminatedUnion('type', [
  /** `carried`: steering accepted by an earlier turn but never delivered, now part of this turn's input (ADR 0033). */
  z.object({
    type: z.literal('user.accepted'),
    message: messageSchema,
    carried: z.array(z.string().uuid()).max(64).optional(),
  }),
  /** User input accepted into the active turn (Codex steer_input). Model-visible at the next request boundary. */
  z.object({type: z.literal('user.steered'), steerId: z.string().uuid(), message: messageSchema}),
  /** `protocol: 2` marks a request whose streamed text is provisional until `model.completed` (ADR 0033). */
  z.object({
    type: z.literal('model.requested'),
    stepId: z.string().uuid(),
    protocol: z.literal(2).optional(),
    context: requestContextSchema.optional(),
    integrity: contextIntegritySchema.optional(),
  }),
  /** The provider completed this request's response (Codex ResponseEvent::Completed); its text is committed. */
  z.object({type: z.literal('context.integrity'), counts: contextIntegritySchema}),
  z.object({type: z.literal('model.completed'), stepId: z.string().uuid()}),
  z.object({
    type: z.literal('model.finished'),
    stepId: z.string().uuid(),
    outcome: z.enum(['completed', 'failed', 'cancelled', 'preempted']),
    errorCode: z
      .string()
      .max(64)
      .regex(/^[A-Z_]+$/)
      .optional(),
    inputTokens: z.number().int().nonnegative().nullable(),
    outputTokens: z.number().int().nonnegative().nullable(),
  }),
  z.object({type: z.literal('assistant.text'), text: z.string()}),
  z.object({
    type: z.literal('lesson.completion'),
    verificationRequested: z.boolean(),
    steered: z.literal(true).optional(),
  }),
  z.object({type: z.literal('lesson.correction')}),
  // Passive legacy schemas so historical SQLite journals created before ADR 0186 still replay cleanly.
  z.object({type: z.literal('verification.started')}).passthrough(),
  z.object({type: z.literal('verification.updated')}).passthrough(),
  z.object({type: z.literal('verification.workspace')}).passthrough(),
  z.object({type: z.literal('verification.qaProbe')}).passthrough(),
  z.object({type: z.literal('verification.completed')}).passthrough(),
  z.object({type: z.literal('requirement.superseded'), id: z.string(), byId: z.string()}),
  z.object({type: z.literal('tool.call'), call: toolCallSchema}),
  z.object({
    type: z.literal('tool.intent'),
    callId: z.string(),
    executionId: z.string().uuid(),
    capability: z.string(),
  }),
  z.object({type: z.literal('tool.result'), result: journalToolResultSchema}),
  z.object({type: z.literal('turn.finished'), state: turnStateSchema, errorCode: z.string().optional()}),
]);
export type ExecutionEventData = z.infer<typeof executionEventDataSchema>;
export interface ConversationEvent {
  seq: number;
  turnId: string;
  at: string;
  data: ExecutionEventData;
}
export interface DurableTurn {
  id: string;
  userRevision: number;
  state: TurnState;
  events: ConversationEvent[];
}
export interface ActiveTaskCheckpoint {
  objective: string;
  latestRequest: string;
  artifactTargets: string[];
  verifiedActions: {callId: string; tool: string; status: string; scopeHash?: string}[];
  pending: string[];
  failures: string[];
  lastSafeSequence: number;
  state: 'unfinished' | 'verified';
}
const continuationCursorSchema = z.object({
  version: z.literal(1),
  eventSeq: z.number().int().nonnegative(),
  detailTokens: z.number().int().nonnegative(),
});
export type ContinuationCursor = z.infer<typeof continuationCursorSchema>;

export interface ContextSnapshot {
  version: 1;
  throughRevision: number;
  sourceHash: string;
  createdAt: string;
  /** `deterministic`: extractive checkpoint; `model`: handoff summary plus retained user messages (ADR 0054). */
  strategy: 'deterministic' | 'model';
  /** Extractive user requirements and result references; never an approval grant. */
  summary: string;
  retainedUserRequests: string[];
  ledger?: ContinuationCursor;
}
/** Host provenance for messages copied into a fork; stored beside the copied message. */
export const inheritedContinuationSchema = z.discriminatedUnion('kind', [
  z.object({kind: z.literal('historical')}),
  z.object({kind: z.literal('user'), supersededBy: z.number().int().positive().optional()}),
  z.object({
    kind: z.literal('tool-result'),
    at: z.string().datetime(),
    result: inheritedToolResultSchema,
  }),
]);
export type InheritedContinuation = z.infer<typeof inheritedContinuationSchema>;

export type ContinuationMessageSource =
  {index: number; seq: number} | {index: number; inherited: InheritedContinuation};

export interface RecoveredConversation {
  messages: z.infer<typeof messageSchema>[];
  turns: DurableTurn[];
  messageSources?: ContinuationMessageSource[];
  task?: ActiveTaskCheckpoint;
  compaction?: ContextSnapshot;
  /** Steering a finished turn accepted but never delivered; it opens the next turn (Codex on_task_finished keeps it). */
  pendingInput?: {steerId: string; message: z.infer<typeof messageSchema>}[];
}
export const activeTaskCheckpointSchema = z.object({
  objective: z.string(),
  latestRequest: z.string(),
  artifactTargets: z.array(z.string()),
  verifiedActions: z.array(
    z.object({callId: z.string(), tool: z.string(), status: z.string(), scopeHash: z.string().optional()}),
  ),
  pending: z.array(z.string()),
  failures: z.array(z.string()),
  lastSafeSequence: z.number().int().nonnegative(),
  state: z.enum(['unfinished', 'verified']),
});
export const contextSnapshotSchema = z.object({
  version: z.literal(1),
  throughRevision: z.number().int().nonnegative(),
  sourceHash: z.string().min(1),
  createdAt: z.string().datetime(),
  strategy: z.enum(['deterministic', 'model']),
  summary: z.string(),
  retainedUserRequests: z.array(z.string()),
  ledger: continuationCursorSchema.optional(),
});
