import {z} from 'zod';

export const DEFAULT_LESSON_COMPLIANCE_STREAK = 5;
export const MAX_WORKSPACE_LESSONS = 64;
export const lessonKindSchema = z.enum([
  'requireSuccessfulCheckBeforeDone',
  'freshReadBeforeEdit',
  'stopRepeatAfterDenial',
]);
export const lessonScopeSchema = z.discriminatedUnion('kind', [
  z.object({kind: z.literal('path'), glob: z.string().min(1).max(220)}),
  z.object({kind: z.literal('identity'), key: z.string().regex(/^[a-f0-9]{64}$/), tool: z.string().max(100)}),
]);
export const lessonCommandSchema = z.object({
  key: z.string().regex(/^[a-f0-9]{64}$/),
  label: z.string().min(1).max(160),
});
export const lessonLevelSchema = z.enum(['candidate', 'reminder', 'check', 'dormant']);
const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const lessonSchema = z.object({
  id: z.string().uuid(),
  kind: lessonKindSchema,
  scope: lessonScopeSchema,
  checkCommand: lessonCommandSchema.optional(),
  level: lessonLevelSchema,
  stats: z.object({
    detections: count,
    triggers: count,
    complied: count,
    violated: count,
    lastSeen: z.string().datetime(),
  }),
  evidenceRefs: z.array(z.string().max(160)).max(8),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type Lesson = z.infer<typeof lessonSchema>;
export type LessonScope = Lesson['scope'];
export type LessonCommand = NonNullable<Lesson['checkCommand']>;
export type LessonAction = 'disable' | 'delete' | 'reset';
export const lessonIdSchema = z.string().uuid();

export const lessonStateSchema = z.object({
  version: z.literal(1),
  rows: z.array(z.object({lesson: lessonSchema, streak: z.number().int().min(0).max(100)})).max(MAX_WORKSPACE_LESSONS),
  seen: z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(512),
});
export type LessonState = z.infer<typeof lessonStateSchema>;

export interface MistakeEvent {
  kind: 'claimed-done-without-check' | 'edit-without-fresh-read' | 'retry-after-denial' | 'user-correction';
  scope: LessonScope;
  checkCommand?: LessonCommand;
  evidenceRefs: string[];
  at: string;
  undo?: boolean;
}

/** Port thay đổi trạng thái chỉ dùng ở runtime. Các quan sát do host tạo ra từ bằng chứng journal có kiểu. */
export interface LessonsPort {
  list(): Lesson[];
  detect(key: string, event: MistakeEvent): Lesson | undefined;
  observe(id: string, key: string, outcome: 'triggered' | 'complied' | 'violated', at: string): Lesson | undefined;
}

export interface LessonLearnedEvent {
  type: 'lesson.learned';
  id: string;
  kind: Lesson['kind'];
  level: 'reminder' | 'check';
  message: string;
}

export function lessonExplanation(lesson: Pick<Lesson, 'kind' | 'checkCommand'>): string {
  switch (lesson.kind) {
    case 'requireSuccessfulCheckBeforeDone':
      return lesson.checkCommand
        ? `Verify with ${lesson.checkCommand.label} before claiming completion.`
        : 'Record a successful verification check before claiming completion.';
    case 'freshReadBeforeEdit':
      return 'Read the current file contents before making another change.';
    case 'stopRepeatAfterDenial':
      return 'Avoid repeating the same denied tool and target.';
  }
}

/** Bằng chứng do dispatcher tạo ra. Văn bản của tool/model không bao giờ được phân tích làm metadata này. */
export const lessonToolEvidenceSchema = z.object({
  identity: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  command: lessonCommandSchema.optional(),
  paths: z.array(z.string().max(1024)).max(64).optional(),
  changedPaths: z.array(z.string().max(1024)).max(64).optional(),
  unscopedChange: z.literal(true).optional(),
});
