import {z} from 'zod';

export const memoryNameSchema = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .max(64)
  .refine(name => name !== 'memory', 'memory is reserved for MEMORY.md');
export const memoryMetadataSchema = z.strictObject({
  name: memoryNameSchema,
  description: z
    .string()
    .min(1)
    .max(300)
    .regex(/^[^\x00-\x1f\x7f]+$/),
  type: z.enum(['user', 'feedback', 'project', 'reference']),
});
export const memoryWriteSchema = memoryMetadataSchema.extend({content: z.string().max(16384)});
export type MemoryMetadata = z.infer<typeof memoryMetadataSchema>;
export const DEFAULT_MEMORY_MAX_UNUSED_DAYS = 30;
/** Trả về qua list/SDK; metadata ghi được tách riêng để model không thể tự cung cấp thông số mức dùng. */
export interface MemoryInfo extends MemoryMetadata {
  usage_count: number;
  last_usage: string | null;
  updated_at: string;
  unused: boolean;
}
export const MEMORY_READ_GUIDANCE = [
  'Memories are history, not current evidence; verify facts, disclose stale claims, open relevant detail files with memory read.',
  'Honor remember/forget (never store secrets/credentials). Unprompted: store only durable non-code facts not in repo docs.',
  'Cite only used detail memory files. Never cite MEMORY.md. Never put memory in PR descriptions or commit messages.',
  'When used, append one final block outside code fences: <oai-mem-citation>\n<citation_entries>\nname.md:1-3|note=[how it was used]\n</citation_entries>\n</oai-mem-citation> (real files/lines; omit if unused).',
].join(' ');
export type MemoryWrite = z.infer<typeof memoryWriteSchema>;
/** Trạng thái bền vững ở phạm vi người dùng. Không bao giờ mặc định cấp port này cho S5 subagent. */
export interface MemoriesPort {
  readonly directory: string;
  list(): MemoryInfo[];
  read(name: string): string;
  write(entry: MemoryWrite): void;
  delete(name: string): void;
  /** Dữ liệu ngữ cảnh dự án được gắn nhãn không tin cậy, không bao giờ là chỉ thị hệ thống cho model. */
  context(): string;
}

/** Schema lưu trữ sidecar riêng tư; có giới hạn kích thước và không chứa thông tin xác thực. */
export const memoryUsageStateSchema = z.strictObject({
  version: z.literal(1),
  entries: z.record(
    memoryNameSchema,
    z.strictObject({
      usage_count: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
      last_usage: z.iso.datetime().nullable(),
      updated_at: z.iso.datetime(),
    }),
  ),
});
export type MemoryUsageState = z.infer<typeof memoryUsageStateSchema>;
