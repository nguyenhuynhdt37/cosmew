import {z} from 'zod';
import {MAX_ATTACHMENT_BYTES, idSchema, modelIdSchema, type Selection} from '../core/primitives';

/** Hard upper bound (20 MiB) on decoded image bytes accepted from providers and written to disk. */
export const MAX_IMAGE_GENERATION_BYTES = MAX_ATTACHMENT_BYTES;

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

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const JPEG_SIGNATURE = [0xff, 0xd8, 0xff] as const;
const RIFF_SIGNATURE = [0x52, 0x49, 0x46, 0x46] as const;
const WEBP_SIGNATURE = [0x57, 0x45, 0x42, 0x50] as const;
const GIF87_SIGNATURE = [0x47, 0x49, 0x46, 0x38, 0x37, 0x61] as const;
const GIF89_SIGNATURE = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61] as const;

function hasSignature(bytes: Uint8Array, offset: number, signature: readonly number[]): boolean {
  if (bytes.length < offset + signature.length) return false;
  for (let i = 0; i < signature.length; i++) {
    if (bytes[offset + i] !== signature[i]) return false;
  }
  return true;
}

/** Verify real image magic bytes (PNG, JPEG, WebP, GIF); returns `null` for non-image or truncated payloads. */
export function sniffImageMimeType(bytes: Uint8Array): ImageMimeType | null {
  if (hasSignature(bytes, 0, PNG_SIGNATURE)) return 'image/png';
  if (hasSignature(bytes, 0, JPEG_SIGNATURE)) return 'image/jpeg';
  if (bytes.length >= 12 && hasSignature(bytes, 0, RIFF_SIGNATURE) && hasSignature(bytes, 8, WEBP_SIGNATURE)) {
    return 'image/webp';
  }
  if (hasSignature(bytes, 0, GIF87_SIGNATURE) || hasSignature(bytes, 0, GIF89_SIGNATURE)) return 'image/gif';
  return null;
}

/** Validated candidate row representing one signed-in account and image-capable model. */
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

/** Snapshot of pinned, configured, resolved, and ranked image generation models across signed-in accounts. */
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

/** Empty baseline `ImageModelStatus` used when no image generation service or snapshot is initialized yet. */
export function emptyImageModelStatus(): ImageModelStatus {
  return {
    pinned: null,
    configuredModel: null,
    fallbackEnabled: false,
    resolved: null,
    candidates: [],
  };
}

/** Input payload for generating a single image through the multi-account router. */
export interface ImageGenerationRequest {
  prompt: string;
  aspectRatio?: ImageAspectRatio;
  size?: string;
  quality?: ImageQuality;
  /** Optional explicit override (`modelId` or `providerOrAlias:modelId`). */
  model?: string;
  /** Optional explicit account ID or alias override. */
  account?: string;
}

/** Verified binary image bytes returned from a provider wire adapter along with routing attribution. */
export interface ImageGenerationResult {
  bytes: Uint8Array;
  mimeType: ImageMimeType;
  candidate: ImageModelCandidate;
  source: ImageSelectionSource;
  revisedPrompt?: string;
}

/** Port implemented by the multi-account image generation router and consumed by `ToolDispatcher`. */
export interface ImageGenerationPort {
  /** Synchronous preview of the resolved account/model for tool descriptors and permission prompts. */
  preview?(request?: Pick<ImageGenerationRequest, 'model' | 'account'>): {
    candidate: ImageModelCandidate;
    source: ImageSelectionSource;
  } | null;
  /** Optional live status reader exposing `fallbackEnabled` for approval prompt transparency. */
  status?(): Pick<ImageModelStatus, 'fallbackEnabled' | 'candidates'>;
  listCandidates(): readonly ImageModelCandidate[];
  generate(request: ImageGenerationRequest, signal?: AbortSignal): Promise<ImageGenerationResult>;
}
