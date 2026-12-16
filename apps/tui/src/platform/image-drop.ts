import {closeSync, constants, fstatSync, openSync, readSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename} from 'node:path';
import {fileURLToPath} from 'node:url';
import {MAX_ATTACHMENT_BYTES} from '@cosmew/contracts';
import type {ImageAttachmentInput} from '@cosmew/sdk';

interface DroppedImagePath {
  raw: string;
  path: string;
  start: number;
  end: number;
}

const IMAGE_EXTENSION = /\.(?:png|jpe?g|webp|gif)$/i;
const PATH_PREFIX = /^(?:\/|~\/|file:\/\/)/i;
const PASTE_TOKENS = /(?:^|(?<=\s))(?:"(?:\\[\s\S]|[^"\\])*"|'[^']*'|(?:\\[\s\S]|[^\s\\])+)(?=\s|$)/g;
const MAX_DROPPED_IMAGES = 8;
const TOO_LARGE = 'A dropped image exceeds 20 MiB.';

function imagePathToken(raw: string): string | undefined {
  const quote = raw[0];
  const quoted = (quote === "'" || quote === '"') && raw.endsWith(quote);
  const path = quoted ? raw.slice(1, -1) : raw;
  return PATH_PREFIX.test(path) && IMAGE_EXTENSION.test(path) ? path : undefined;
}

export function looksLikeImageDrop(text: string): boolean {
  if (!/\.(?:png|jpe?g|webp|gif)['"]?(?=\s|$)/i.test(text)) return false;
  for (const [raw] of text.matchAll(PASTE_TOKENS)) {
    if (imagePathToken(raw)) return true;
  }
  return false;
}

export function extractDroppedImagePaths(text: string): {candidates: DroppedImagePath[]; remainingText: string} {
  const candidates: DroppedImagePath[] = [];
  for (const {0: raw, index: start} of text.matchAll(PASTE_TOKENS)) {
    let path = imagePathToken(raw);
    if (!path) continue;
    if (raw.startsWith('"')) path = path.replace(/\\(["\\$\x60])/g, '$1');
    else if (!raw.startsWith("'")) path = path.replace(/\\([\s\S])/g, '$1');

    if (/^file:\/\//i.test(path)) {
      try {
        const url = new URL(path);
        if (
          (url.hostname && url.hostname !== 'localhost') ||
          url.search ||
          url.hash ||
          /%(?![\da-f]{2})/i.test(url.pathname)
        )
          continue;
        path = fileURLToPath(url);
      } catch {
        continue;
      }
    }
    if (path.includes('\0') || !IMAGE_EXTENSION.test(path)) continue;
    candidates.push({raw, path, start, end: start + raw.length});
  }
  // Văn bản ứng viên vẫn giữ trong nội dung dán cho đến khi tệp được kiểm định xong.
  return {candidates, remainingText: text};
}

type DroppedImage = {mediaType: ImageAttachmentInput['mediaType']; data: string; name: string};

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function sniffImage(bytes: Buffer): DroppedImage['mediaType'] | undefined {
  if (bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  const gif = bytes.toString('latin1', 0, 6);
  if (gif === 'GIF87a' || gif === 'GIF89a') return 'image/gif';
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
}

export function readDroppedImageFile(filePath: string): DroppedImage | {rejected: string} | undefined {
  if (!constants.O_NOFOLLOW) return;
  const resolved = filePath.startsWith('~/') ? homedir() + filePath.slice(1) : filePath;
  let fd: number | undefined;
  try {
    // FIFO không được làm treo terminal trước khi fstat kịp từ chối nó.
    fd = openSync(resolved, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const file = fstatSync(fd);
    if (!file.isFile() || file.size === 0) return;
    if (file.size > MAX_ATTACHMENT_BYTES) return {rejected: TOO_LARGE};
    const bytes = Buffer.alloc(file.size);
    for (let offset = 0; offset < bytes.length;) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, null);
      if (count === 0) return;
      offset += count;
    }
    const finalSize = fstatSync(fd).size;
    if (finalSize > MAX_ATTACHMENT_BYTES) return {rejected: TOO_LARGE};
    if (finalSize !== file.size) return;
    const mediaType = sniffImage(bytes);
    if (mediaType) return {mediaType, data: bytes.toString('base64'), name: basename(resolved)};
  } catch {
    return;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function removeAttachedPaths(text: string, paths: DroppedImagePath[]): string {
  return paths.reduceRight((remaining, {start, end}) => {
    const left = remaining.slice(0, start);
    const right = remaining.slice(end);
    const prefix = left.trimEnd();
    const suffix = right.trimStart();
    if (!prefix || !suffix) return prefix || suffix;
    const whitespace = left.slice(prefix.length) + right.slice(0, right.length - suffix.length);
    return prefix + (/[\r\n]/.test(whitespace) ? '\n' : ' ') + suffix;
  }, text);
}

export async function readDroppedImages(
  text: string,
): Promise<{images: DroppedImage[]; remainingText: string; rejected?: string}> {
  const {candidates} = extractDroppedImagePaths(text);
  const images: DroppedImage[] = [];
  const attachedPaths: DroppedImagePath[] = [];
  let rejected: string | undefined;
  for (const candidate of candidates) {
    if (images.length === MAX_DROPPED_IMAGES) break;
    const image = readDroppedImageFile(candidate.path);
    if (!image) continue;
    if ('rejected' in image) rejected = image.rejected;
    else {
      images.push(image);
      attachedPaths.push(candidate);
    }
  }
  const remainingText = removeAttachedPaths(text, attachedPaths);
  return {images, remainingText, ...(rejected ? {rejected} : {})};
}
