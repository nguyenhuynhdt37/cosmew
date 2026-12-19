import {z} from 'zod';
import {sniffMedia} from '../core/media';
import {MAX_ATTACHMENT_BYTES, idSchema, modelIdSchema, type Selection} from '../core/primitives';

/** Giới hạn trần cứng (20 MiB) cho dữ liệu ảnh giải mã nhận từ provider và ghi xuống đĩa. */
export const MAX_IMAGE_GENERATION_BYTES = MAX_ATTACHMENT_BYTES;

/** Số lượng ảnh tham chiếu đầu vào tối đa cho một lượt `generate_image` (image-to-image / face reference). */
export const MAX_IMAGE_REFERENCE_COUNT = 4;

export const IMAGE_ASPECT_RATIOS = ['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3', '21:9'] as const;
export type ImageAspectRatio = (typeof IMAGE_ASPECT_RATIOS)[number];
export const imageAspectRatioSchema = z.enum(IMAGE_ASPECT_RATIOS);

export const IMAGE_QUALITIES = ['standard', 'high'] as const;
export type ImageQuality = (typeof IMAGE_QUALITIES)[number];
export const imageQualitySchema = z.enum(IMAGE_QUALITIES);

export const IMAGE_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
export type ImageMimeType = (typeof IMAGE_MIME_TYPES)[number];

export const IMAGE_SELECTION_SOURCES = ['explicit', 'pinned', 'config', 'active-account', 'priority-ranked'] as const;
export type ImageSelectionSource = (typeof IMAGE_SELECTION_SOURCES)[number];

export const IMAGE_WIRE_KINDS = ['gemini-native', 'gemini-imagen', 'openai-images', 'chat-modalities'] as const;
export type ImageWireKind = (typeof IMAGE_WIRE_KINDS)[number];

/** Kiểm tra magic byte ảnh thật (PNG, JPEG, WebP, GIF); trả `null` nếu không phải ảnh hoặc payload bị cắt. */
export function sniffImageMimeType(bytes: Uint8Array): ImageMimeType | null {
  const mime = sniffMedia(bytes);
  return mime && mime !== 'application/pdf' ? mime : null;
}

/** Bản ghi ứng viên đã xác thực đại diện cho một tài khoản đã đăng nhập và model hỗ trợ tạo ảnh. */
export const imageModelCandidateSchema = z.strictObject({
  accountId: z.string().uuid(),
  accountAlias: z.string().min(1).max(100),
  accountStatus: z.enum(['unvalidated', 'valid', 'invalid', 'logged-out']),
  providerId: idSchema,
  providerName: z.string().min(1).max(100),
  modelId: modelIdSchema,
  modelName: z.string().min(1).max(300),
  wire: z.enum(IMAGE_WIRE_KINDS),
  tier: z.number().int().min(1).max(4),
  score: z.number().int().min(0).max(200),
  activeAccount: z.boolean(),
  pinned: z.boolean(),
  configuredDefault: z.boolean(),
  catalogVerified: z.boolean(),
});
export type ImageModelCandidate = z.infer<typeof imageModelCandidateSchema>;

/** Snapshot các model tạo ảnh đã ghim, cấu hình, phân giải và xếp hạng trên các tài khoản đã đăng nhập. */
export interface ImageModelStatus {
  pinned: Selection | null;
  configuredModel: string | null;
  fallbackEnabled: boolean;
  resolved: {
    candidate: ImageModelCandidate;
    source: ImageSelectionSource;
  } | null;
  candidates: readonly ImageModelCandidate[];
}

/** `ImageModelStatus` nền rỗng dùng khi dịch vụ tạo ảnh hoặc snapshot chưa được khởi tạo. */
export function emptyImageModelStatus(): ImageModelStatus {
  return {
    pinned: null,
    configuredModel: null,
    fallbackEnabled: false,
    resolved: null,
    candidates: [],
  };
}

/** Một ảnh tham chiếu đã kiểm tra quyền đọc và magic byte để truyền vào provider tạo/chỉnh sửa ảnh. */
export interface ImageReferenceInput {
  readonly bytes: Uint8Array;
  readonly mimeType: ImageMimeType;
  readonly name?: string;
}

/** Payload đầu vào để tạo một ảnh thông qua bộ định tuyến đa tài khoản. */
export interface ImageGenerationRequest {
  prompt: string;
  aspectRatio?: ImageAspectRatio;
  size?: string;
  quality?: ImageQuality;
  /** Ảnh tham chiếu tùy chọn (tối đa `MAX_IMAGE_REFERENCE_COUNT`) cho giữ khuôn mặt, nhân vật hoặc chỉnh sửa ảnh. */
  referenceImages?: readonly ImageReferenceInput[];
  /** Ghi đè tường minh tùy chọn (`modelId` hoặc `providerOrAlias:modelId`). */
  model?: string;
  /** Ghi đè tường minh tùy chọn cho ID tài khoản hoặc bí danh. */
  account?: string;
}

/** Byte ảnh nhị phân đã xác thực trả về từ wire adapter của provider kèm thông tin định tuyến. */
export interface ImageGenerationResult {
  bytes: Uint8Array;
  mimeType: ImageMimeType;
  candidate: ImageModelCandidate;
  source: ImageSelectionSource;
  revisedPrompt?: string;
}

/** Port do bộ định tuyến tạo ảnh đa tài khoản triển khai và được `ToolDispatcher` sử dụng. */
export interface ImageGenerationPort {
  /** Xem trước đồng bộ tài khoản/model đã phân giải cho mô tả tool và hộp thoại xin quyền. */
  preview?(request?: Pick<ImageGenerationRequest, 'model' | 'account'>): {
    candidate: ImageModelCandidate;
    source: ImageSelectionSource;
  } | null;
  /** Trình đọc trạng thái trực tiếp tùy chọn lộ `fallbackEnabled` để hiển thị minh bạch trên hộp thoại duyệt. */
  status?(): Pick<ImageModelStatus, 'fallbackEnabled' | 'candidates'>;
  listCandidates(): readonly ImageModelCandidate[];
  generate(request: ImageGenerationRequest, signal?: AbortSignal): Promise<ImageGenerationResult>;
}
