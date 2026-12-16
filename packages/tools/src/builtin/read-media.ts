import {
  MAX_ATTACHMENT_BYTES,
  MEDIA_SNIFF_BYTES,
  containsRegisteredSecret,
  sniffMedia,
  validMedia,
  type Attachment,
  type MediaMime,
} from '@cosmew/contracts';

/**
 * Nhận diện media cho `read` (ADR 0041), tham khảo OpenCode `read-filesystem.ts` (sst/opencode
 * 0ac0d7ee, đọc 2026-11-17): nhận diện PNG, JPEG, GIF, WebP và PDF theo các byte đầu (không bao giờ
 * theo tên tệp) và trả về cho model dạng tệp đính kèm tối đa 20 MiB.
 */
export {MAX_ATTACHMENT_BYTES, MEDIA_SNIFF_BYTES, containsRegisteredSecret, sniffMedia, validMedia, type MediaMime};

const formatMediaSize = (bytes: number) =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 * 1024
      ? `${(bytes / 1024).toFixed(1)} KiB`
      : `${(bytes / 1048576).toFixed(1)} MiB`;

/** Văn bản đi kèm tệp đính kèm; đây là toàn bộ nội dung model không có thị giác (hoặc bản ghi) thấy. */
export function mediaSummary(path: string, mime: MediaMime, bytes: number): string {
  const kind = mime === 'application/pdf' ? 'PDF' : 'image';
  return `Read ${kind} ${path} (${mime}, ${formatMediaSize(bytes)}). The ${kind} is attached for models that can view it; if you cannot see it, say so instead of guessing its contents.`;
}

/** Kiểm tra byte ảnh do người dùng cung cấp tường minh theo ranh giới media của tool read. */
export function validateImageAttachment(mediaType: string, data: string, redact: (text: string) => string): Attachment {
  if (
    !['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(mediaType) ||
    typeof data !== 'string' ||
    !data.length ||
    data.length > Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data)
  )
    throw new Error('INVALID_IMAGE');
  const bytes = Buffer.from(data, 'base64');
  const mime = sniffMedia(bytes);
  if (bytes.length > MAX_ATTACHMENT_BYTES || mime !== mediaType || !mime || !validMedia(bytes, mime))
    throw new Error('INVALID_IMAGE');
  if (containsRegisteredSecret(bytes, redact)) throw new Error('SECRET_IN_MEDIA');
  return {mime, data, name: 'image'};
}
