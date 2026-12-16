import {z} from 'zod';
import {
  CosmewError,
  IMAGE_ASPECT_RATIOS,
  IMAGE_QUALITIES,
  imageAspectRatioSchema,
  imageQualitySchema,
  sniffImageMimeType,
  type ImageGenerationPort,
  type ImageGenerationRequest,
  type ToolDescriptor,
} from '@cosmew/contracts';
import {
  WorkspaceDenied,
  WriteBoundaryError,
  assertBinaryWriteTargetAvailable,
  writeBinaryFileSecure,
  writePath,
  type WriteTarget,
} from '@cosmew/workspace';
import type {ToolDispatcherOptions, ToolOutput} from '../../context/types';
import {isReadOnlyWriteMode} from '../../runtimes/apply-patch';
import {locateWorkspaceWriteTarget} from '../../working-roots';
import type {PreparedTool, ToolHandler} from '../types';

const IMAGE_SIZE_PATTERN = /^[1-9]\d{1,4}x[1-9]\d{1,4}$/;
const BASE_DESCRIPTION =
  'Generate a raster image (PNG/JPEG/WebP) from a signed-in image-capable account and save it to a workspace path. External paths ask.';
const UNAVAILABLE_OUTPUT: ToolOutput = {
  status: 'error',
  code: 'TOOL_UNAVAILABLE',
  content: 'Image generation is unavailable. Sign in to an image-capable provider account first.',
};

const inputSchema = z.strictObject({
  prompt: z.string().trim().min(1).max(4000),
  path: z.string().trim().min(1).max(500),
  aspect_ratio: imageAspectRatioSchema.optional(),
  size: z.string().trim().regex(IMAGE_SIZE_PATTERN).optional(),
  quality: imageQualitySchema.optional(),
  model: z.string().trim().min(1).max(200).optional(),
  account: z.string().trim().min(1).max(120).optional(),
  overwrite: z.boolean().optional(),
});

const JSON_INPUT_SCHEMA: ToolDescriptor['inputSchema'] = {
  type: 'object',
  properties: {
    prompt: {
      type: 'string',
      minLength: 1,
      maxLength: 4000,
      description: 'Detailed image description (subject, lighting, composition, style, materials, colors).',
    },
    path: {
      type: 'string',
      minLength: 1,
      maxLength: 500,
      description: 'Destination file path in the workspace (e.g. public/hero.png, assets/cover.webp).',
    },
    aspect_ratio: {type: 'string', enum: [...IMAGE_ASPECT_RATIOS]},
    size: {
      type: 'string',
      pattern: '^[1-9][0-9]{1,4}x[1-9][0-9]{1,4}$',
      description: 'Optional WxH pixel size (e.g. 1024x1024).',
    },
    quality: {type: 'string', enum: [...IMAGE_QUALITIES]},
    model: {type: 'string', description: 'Optional model override (modelId or providerOrAlias:modelId).'},
    account: {type: 'string', description: 'Optional account override (alias or ID).'},
    overwrite: {type: 'boolean', description: 'Overwrite an existing file at path (default true).'},
  },
  required: ['prompt', 'path'],
  additionalProperties: false,
};

type PreparedImageWrite = Extract<PreparedTool, {kind: 'image-write'}>;

function safePreview(
  port: ImageGenerationPort | undefined,
  request?: Pick<ImageGenerationRequest, 'model' | 'account'>,
) {
  if (!port?.preview) return null;
  try {
    return port.preview(request) ?? null;
  } catch {
    return null;
  }
}

function locateDestination(options: ToolDispatcherOptions, rawPath: string): WriteTarget | ToolOutput {
  try {
    const destination = locateWorkspaceWriteTarget(options, rawPath);
    writePath(destination.relative);
    return destination;
  } catch (error) {
    if (error instanceof WorkspaceDenied) {
      if (error.reason === 'inaccessible' && isReadOnlyWriteMode(options)) {
        return {
          status: 'denied',
          code: 'MODE_RESTRICTED',
          content: 'Read-only mode refuses image generation and file writes. Nothing was written.',
        };
      }
      return {
        status: 'denied',
        code: 'DENIED',
        content: 'Access denied: the path is outside the approved workspace.',
      };
    }
    if (error instanceof WriteBoundaryError) {
      return {
        status: 'denied',
        code: 'DENIED',
        content: `generate_image rejected by the workspace write boundary (${error.code}). Nothing was written.`,
      };
    }
    throw error;
  }
}

function formatWriteFailure(targetKey: string, error: WriteBoundaryError): ToolOutput {
  if (error.code === 'STALE_CONTENT') {
    return {
      status: 'error',
      code: 'STALE_CONTENT',
      target: targetKey,
      content: `${targetKey} already exists and overwrite is false. Nothing was written.`,
    };
  }
  if (error.code === 'FILE_TOO_LARGE') {
    return {
      status: 'error',
      code: 'FILE_TOO_LARGE',
      target: targetKey,
      content: 'Generated image exceeds the maximum supported binary size (20 MiB). Nothing was written.',
    };
  }
  if (error.code === 'UNSAFE_PATH' || error.code === 'PROTECTED_PATH' || error.code === 'OUTSIDE_WORKSPACE') {
    return {
      status: 'denied',
      code: 'DENIED',
      target: targetKey,
      content: `generate_image rejected by the workspace write boundary (${error.code}). Nothing was written.`,
    };
  }
  return {
    status: 'error',
    code: error.code,
    target: targetKey,
    content: `Failed to write generated image to ${targetKey} (${error.code}).`,
  };
}

function handleImageGenerationError(
  options: ToolDispatcherOptions,
  targetKey: string,
  error: unknown,
  signal?: AbortSignal,
): ToolOutput {
  if (signal?.aborted || (error instanceof CosmewError && error.code === 'CANCELLED')) {
    throw new CosmewError('CANCELLED');
  }
  if (error instanceof WriteBoundaryError) return formatWriteFailure(targetKey, error);
  if (error instanceof CosmewError) {
    return {
      status: 'error',
      code: error.code,
      target: targetKey,
      content: options.redact(error.message || 'Image generation failed.'),
    };
  }
  return {
    status: 'error',
    code: 'TRANSPORT',
    target: targetKey,
    content: 'Image generation failed. Check provider connectivity, quota, or model selection.',
  };
}

async function executeImageGeneration(
  options: ToolDispatcherOptions,
  prepared: PreparedImageWrite,
  signal?: AbortSignal,
): Promise<ToolOutput> {
  const {destination: located, request, overwrite} = prepared;
  try {
    signal?.throwIfAborted();
    const activePort = options.web?.imageGeneration;
    if (!activePort || activePort.listCandidates().length === 0) return UNAVAILABLE_OUTPUT;

    // Đã được cấp quyền: báo lỗi sớm qua kiểm tra ranh giới workspace trước khi tiêu tốn hạn mức provider.
    assertBinaryWriteTargetAvailable({baseRoot: located.base, targetPath: located.absolute, overwrite});

    const generated = await activePort.generate(request, signal);
    signal?.throwIfAborted();

    const actualMime = generated?.bytes instanceof Uint8Array ? sniffImageMimeType(generated.bytes) : null;
    if (!actualMime) {
      return {
        status: 'error',
        code: 'PROTOCOL',
        target: located.key,
        content: 'Image provider did not return valid PNG, JPEG, WebP, or GIF image bytes. Nothing was written.',
      };
    }

    // Kiểm tra lại chế độ, rule policy và grant sau khi chờ provider từ xa, trước khi ghi lên đĩa.
    const postDenied = prepared.revalidateBeforeWrite?.();
    if (postDenied) return postDenied;

    const written = writeBinaryFileSecure({
      baseRoot: located.base,
      targetPath: located.absolute,
      bytes: generated.bytes,
      overwrite,
    });
    options.checkpoints?.untrackedEffect?.();

    const sizeKb = (written.bytesWritten / 1024).toFixed(1);
    const {candidate, source, revisedPrompt} = generated;
    const lines = [
      `Saved ${written.existed ? 'updated ' : ''}image to ${located.key} (${actualMime}, ${sizeKb} KB).`,
      `Model: ${candidate.accountAlias} · ${candidate.providerId}/${candidate.modelId} [${source}]`,
    ];
    if (revisedPrompt?.trim()) {
      const safePrompt = revisedPrompt
        .trim()
        .replace(
          /[\x00-\x08\x0b-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,
          ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'),
        );
      lines.push(`Revised prompt: ${safePrompt.slice(0, 500)}`);
    }
    return {status: 'ok', target: located.key, content: options.redact(lines.join('\n'))};
  } catch (error) {
    return handleImageGenerationError(options, located.key, error, signal);
  }
}

export function imageGenerationHandler(options: ToolDispatcherOptions): ToolHandler {
  return {
    get descriptor(): ToolDescriptor {
      const preview = safePreview(options.web?.imageGeneration);
      const description = preview
        ? `${BASE_DESCRIPTION} Default: ${options.redact(
            `${preview.candidate.providerId}/${preview.candidate.modelId} (${preview.candidate.accountAlias})`,
          )}.`
        : BASE_DESCRIPTION;
      return {name: 'generate_image', capability: 'fs.write', description, inputSchema: JSON_INPUT_SCHEMA};
    },
    unavailable: UNAVAILABLE_OUTPUT,
    available: () => Boolean(options.web?.imageGeneration && options.web.imageGeneration.listCandidates().length > 0),
    prepare(input) {
      const port = options.web?.imageGeneration;
      if (!port || port.listCandidates().length === 0) return UNAVAILABLE_OUTPUT;

      const parsed = inputSchema.safeParse(input);
      if (!parsed.success) {
        return {
          status: 'error',
          code: 'INVALID_INPUT',
          content:
            'Expected {prompt: 1..4000 chars, path: 1..500 chars, aspect_ratio?, size?: WxH, quality?: standard|high, model?, account?, overwrite?: boolean}.',
        };
      }

      const located = locateDestination(options, parsed.data.path);
      if (!('key' in located)) return located;

      const request: ImageGenerationRequest = {
        prompt: parsed.data.prompt,
        ...(parsed.data.aspect_ratio ? {aspectRatio: parsed.data.aspect_ratio} : {}),
        ...(parsed.data.size ? {size: parsed.data.size} : {}),
        ...(parsed.data.quality ? {quality: parsed.data.quality} : {}),
        ...(parsed.data.model ? {model: parsed.data.model} : {}),
        ...(parsed.data.account ? {account: parsed.data.account} : {}),
      };
      const overwrite = parsed.data.overwrite ?? true;
      const preview = safePreview(port, {model: request.model, account: request.account});

      const prepared: PreparedImageWrite = {
        kind: 'image-write',
        target: located.key,
        destination: located,
        request,
        overwrite,
        preview,
        execute: signal => executeImageGeneration(options, prepared, signal),
      };
      return prepared;
    },
  };
}
