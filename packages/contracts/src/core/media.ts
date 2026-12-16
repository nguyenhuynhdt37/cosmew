import type {Attachment} from './primitives';

/** Các kiểu MIME media đính kèm được hỗ trợ, nhận diện qua các byte định dạng (magic bytes) ở đầu tệp. */
export type MediaMime = Attachment['mime'];

/** Số byte đầu tệp tối thiểu cần thiết để nhận diện bất kỳ định dạng media được hỗ trợ nào. */
export const MEDIA_SNIFF_BYTES = 16;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const JPEG_SIGNATURE = [0xff, 0xd8, 0xff] as const;
const GIF87_SIGNATURE = [0x47, 0x49, 0x46, 0x38, 0x37, 0x61] as const;
const GIF89_SIGNATURE = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61] as const;
const RIFF_SIGNATURE = [0x52, 0x49, 0x46, 0x46] as const;
const WEBP_SIGNATURE = [0x57, 0x45, 0x42, 0x50] as const;
const PDF_SIGNATURE = [0x25, 0x50, 0x44, 0x46, 0x2d] as const;

function hasBytesAt(bytes: Uint8Array, offset: number, signature: readonly number[]): boolean {
  if (bytes.length < offset + signature.length) return false;
  for (let i = 0; i < signature.length; i++) {
    if (bytes[offset + i] !== signature[i]) return false;
  }
  return true;
}

function asciiAt(bytes: Uint8Array, offset: number, text: string): boolean {
  if (bytes.length < offset + text.length) return false;
  for (let i = 0; i < text.length; i++) {
    if (bytes[offset + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

const u16le = (b: Uint8Array, at: number) => b[at]! | (b[at + 1]! << 8);
const u32be = (b: Uint8Array, at: number) =>
  ((b[at]! << 24) | (b[at + 1]! << 16) | (b[at + 2]! << 8) | b[at + 3]!) >>> 0;
const u32le = (b: Uint8Array, at: number) =>
  (b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16) | (b[at + 3]! << 24)) >>> 0;

/** Nhận diện PNG, JPEG, GIF, WebP hoặc PDF chỉ dựa vào magic bytes ở đầu (không bao giờ theo tên tệp). */
export function sniffMedia(bytes: Uint8Array): MediaMime | null {
  if (hasBytesAt(bytes, 0, PNG_SIGNATURE)) return 'image/png';
  if (hasBytesAt(bytes, 0, JPEG_SIGNATURE)) return 'image/jpeg';
  if (hasBytesAt(bytes, 0, GIF87_SIGNATURE) || hasBytesAt(bytes, 0, GIF89_SIGNATURE)) return 'image/gif';
  if (hasBytesAt(bytes, 0, RIFF_SIGNATURE) && hasBytesAt(bytes, 8, WEBP_SIGNATURE)) return 'image/webp';
  if (hasBytesAt(bytes, 0, PDF_SIGNATURE)) return 'application/pdf';
  return null;
}

/**
 * Kiểm tra cấu trúc tối thiểu trước khi giao dữ liệu byte làm media cho model:
 * PNG cần IHDR có kích thước khác 0; JPEG cần dấu EOI; GIF cần kích thước màn hình khác 0;
 * WebP cần kích thước RIFF khớp và chunk VP8/VP8L/VP8X; PDF cần có `%%EOF`.
 */
export function validMedia(bytes: Uint8Array, mime: MediaMime): boolean {
  switch (mime) {
    case 'image/png':
      return bytes.length >= 33 && asciiAt(bytes, 12, 'IHDR') && u32be(bytes, 16) > 0 && u32be(bytes, 20) > 0;
    case 'image/jpeg': {
      const tail = bytes.subarray(Math.max(0, bytes.length - 64));
      return bytes.length >= 4 && tail.some((byte, i) => byte === 0xff && tail[i + 1] === 0xd9);
    }
    case 'image/gif':
      return bytes.length >= 13 && u16le(bytes, 6) > 0 && u16le(bytes, 8) > 0;
    case 'image/webp':
      return (
        bytes.length >= 20 &&
        u32le(bytes, 4) + 8 <= bytes.length &&
        (['VP8 ', 'VP8L', 'VP8X'] as const).some(chunk => asciiAt(bytes, 12, chunk))
      );
    case 'application/pdf':
      return Buffer.from(bytes.subarray(Math.max(0, bytes.length - 1024)))
        .toString('latin1')
        .includes('%%EOF');
  }
}

/**
 * Quét payload media nhị phân theo cả latin1 lẫn UTF-8 qua bộ redact của session để các bí mật
 * đã đăng ký không thể rò rỉ trong metadata của ảnh/PDF hoặc các byte dư ở cuối tệp.
 */
export function containsRegisteredSecret(bytes: Uint8Array, redact: (text: string) => string): boolean {
  const latin1 = Buffer.from(bytes).toString('latin1');
  const utf8 = Buffer.from(bytes).toString('utf8');
  return redact(latin1) !== latin1 || redact(utf8) !== utf8;
}
