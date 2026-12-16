import {z} from 'zod';
import {idSchema, modelIdSchema, type Selection} from '../core/primitives';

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

export interface ImageGenerationResult {
  bytes: Uint8Array;
  mimeType: ImageMimeType;
  candidate: ImageModelCandidate;
  source: ImageSelectionSource;
  revisedPrompt?: string;
}

export interface ImageGenerationPort {
  /** Synchronous preview of the resolved account/model for tool descriptors and permission prompts. */
  preview?(request?: Pick<ImageGenerationRequest, 'model' | 'account'>): {
    candidate: ImageModelCandidate;
    source: ImageSelectionSource;
  } | null;
  listCandidates(): readonly ImageModelCandidate[];
  generate(request: ImageGenerationRequest, signal?: AbortSignal): Promise<ImageGenerationResult>;
}
