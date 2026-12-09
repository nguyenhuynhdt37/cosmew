import {z} from 'zod';

export const idSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/);
export const modelIdSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[\w~./:@+-]+$/);

export const selectionSchema = z.strictObject({accountId: z.string().uuid(), modelId: modelIdSchema});
export type Selection = z.infer<typeof selectionSchema>;

export const toolCallSchema = z.strictObject({id: z.string().min(1).max(200), name: idSchema, input: z.unknown()});
export type ToolCall = z.infer<typeof toolCallSchema>;

/**
 * Media a tool hands to the model (ADR 0041): images and PDFs read from the workspace. `data` is
 * base64. Attachments travel next to the text `content`, never inside it; the journal and the
 * transcript keep only the text, and persistence stores the bytes separately with a bound.
 */
export const ATTACHMENT_MIMES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf'] as const;
/** Largest single attachment (OpenCode `MAX_MEDIA_INGEST_BYTES`, 20 MiB). */
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
export const attachmentSchema = z.strictObject({
  mime: z.enum(ATTACHMENT_MIMES),
  data: z
    .string()
    .max(Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4)
    .regex(/^[A-Za-z0-9+/]*={0,2}$/),
  name: z.string().min(1).max(256),
});
export type Attachment = z.infer<typeof attachmentSchema>;

/** Built-in role id or the name of a custom agent definition (S5b, `.cosmew/agents/*.md`). */
export const subagentTypeSchema = z.string().min(1).max(64);
export type SubagentType = string;

export const subagentTranscriptStepSchema = z.strictObject({
  kind: z.enum(['text', 'tool']),
  text: z.string().max(16384).optional(),
  callId: z.string().max(200).optional(),
  toolName: z.string().max(100).optional(),
  target: z.string().max(1024).optional(),
  status: z.enum(['running', 'ok', 'denied', 'error']).optional(),
  output: z.string().max(4096).optional(),
});
export type SubagentTranscriptStep = z.infer<typeof subagentTranscriptStepSchema>;
