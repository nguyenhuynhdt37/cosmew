import {closeSync, fstatSync, openSync, readFileSync} from 'node:fs';
import {basename} from 'node:path';
import {
  MAX_IMAGE_GENERATION_BYTES,
  MAX_IMAGE_REFERENCE_COUNT,
  containsRegisteredSecret,
  sniffImageMimeType,
  type ImageReferenceInput,
} from '@cosmew/contracts';
import {WorkspaceDenied, type ResolvedPath} from '@cosmew/workspace';
import type {ToolDispatcherOptions, ToolOutput} from '../../context/types';
import {OUTSIDE_WORKING_DIRECTORIES_MESSAGE, resolveWorkspacePath} from '../../working-roots';

/** Phân giải danh sách 1..4 đường dẫn ảnh tham chiếu qua đúng ranh giới đường dẫn của `ToolDispatcher`. */
export function resolveReferenceImageFiles(
  options: ToolDispatcherOptions,
  rawPaths: readonly string[] | undefined,
): {readonly ok: true; readonly files: readonly ResolvedPath[]} | {readonly ok: false; readonly output: ToolOutput} {
  if (!rawPaths || rawPaths.length === 0) return {ok: true, files: []};
  if (rawPaths.length > MAX_IMAGE_REFERENCE_COUNT) {
    return {
      ok: false,
      output: {
        status: 'error',
        code: 'INVALID_INPUT',
        content: `At most ${MAX_IMAGE_REFERENCE_COUNT} reference_images are supported per call.`,
      },
    };
  }
  const seen = new Set<string>();
  const resolved: ResolvedPath[] = [];
  for (const rawPath of rawPaths) {
    let file: ResolvedPath;
    try {
      file = resolveWorkspacePath(options, rawPath);
    } catch (error) {
      if (error instanceof WorkspaceDenied) {
        if (error.reason === 'not-found') {
          return {
            ok: false,
            output: {
              status: 'error',
              code: 'NOT_FOUND',
              content: `Reference image not found: ${rawPath}. Nothing was written.`,
            },
          };
        }
        return {
          ok: false,
          output: {
            status: 'denied',
            code: 'DENIED',
            content:
              error.reason === 'outside-workspace'
                ? `${OUTSIDE_WORKING_DIRECTORIES_MESSAGE} (${rawPath})`
                : `Access denied for reference image: ${rawPath}. Nothing was written.`,
          },
        };
      }
      throw error;
    }
    if (file.kind !== 'file') {
      return {
        ok: false,
        output: {
          status: 'error',
          code: 'INVALID_INPUT',
          content: `Reference image path must point to a file, not a directory: ${file.relative}.`,
        },
      };
    }
    if (!seen.has(file.absolute)) {
      seen.add(file.absolute);
      resolved.push(file);
    }
  }
  return {ok: true, files: resolved};
}

/**
 * Đọc và xác thực các ảnh tham chiếu đã được `authorizeRead` + `revalidateRead` cấp phép:
 * dùng file descriptor chống TOCTOU, giới hạn tổng <= 20 MiB, kiểm tra magic bytes ảnh thật và quét bí mật.
 */
export function loadVerifiedReferenceImages(
  options: ToolDispatcherOptions,
  files: readonly ResolvedPath[] | undefined,
):
  | {readonly ok: true; readonly images: readonly ImageReferenceInput[]}
  | {readonly ok: false; readonly output: ToolOutput} {
  if (!files || files.length === 0) return {ok: true, images: []};
  const loaded: ImageReferenceInput[] = [];
  let totalBytes = 0;

  for (const file of files) {
    let fd: number | null = null;
    try {
      fd = openSync(file.absolute, 'r');
      const stat = fstatSync(fd);
      if (!stat.isFile()) {
        return {
          ok: false,
          output: {
            status: 'error',
            code: 'INVALID_INPUT',
            target: file.relative,
            content: `Reference image is not a regular file: ${file.relative}. Nothing was written.`,
          },
        };
      }
      if (stat.size <= 0) {
        return {
          ok: false,
          output: {
            status: 'error',
            code: 'INVALID_INPUT',
            target: file.relative,
            content: `Reference image is empty: ${file.relative}. Nothing was written.`,
          },
        };
      }
      totalBytes += stat.size;
      if (totalBytes > MAX_IMAGE_GENERATION_BYTES) {
        return {
          ok: false,
          output: {
            status: 'error',
            code: 'FILE_TOO_LARGE',
            target: file.relative,
            content: 'Total reference_images size exceeds the 20 MiB limit. Nothing was written.',
          },
        };
      }
      const buf = readFileSync(fd);
      const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
      const mimeType = sniffImageMimeType(bytes);
      if (!mimeType) {
        return {
          ok: false,
          output: {
            status: 'error',
            code: 'INVALID_INPUT',
            target: file.relative,
            content: `Reference file is not a valid PNG, JPEG, WebP, or GIF image: ${file.relative}. Nothing was written.`,
          },
        };
      }
      if (containsRegisteredSecret(bytes, options.redact)) {
        return {
          ok: false,
          output: {
            status: 'denied',
            code: 'DENIED',
            target: file.relative,
            content: `Reference image contains a registered secret and cannot be sent: ${file.relative}.`,
          },
        };
      }
      loaded.push({bytes, mimeType, name: basename(file.absolute)});
    } catch {
      return {
        ok: false,
        output: {
          status: 'error',
          code: 'NOT_FOUND',
          target: file.relative,
          content: `Could not read reference image: ${file.relative}. Nothing was written.`,
        },
      };
    } finally {
      if (fd !== null) {
        try {
          closeSync(fd);
        } catch {
          /* đã đóng */
        }
      }
    }
  }
  return {ok: true, images: loaded};
}
