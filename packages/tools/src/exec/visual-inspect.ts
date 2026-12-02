import {createHash} from 'node:crypto';
import {inflateSync} from 'node:zlib';
import {z} from 'zod';
import type {Attachment, VerificationProbe} from '@cosmew/contracts';

type AttachmentVisual = NonNullable<Extract<VerificationProbe, {kind: 'browser'}>['observation']['visual']>;

// Tier 1 visual verification: deterministic, dependency-free image and layout facts. Screenshots are
// untrusted bytes, so every parser is bounds-checked and decoding refuses to allocate past fixed caps.
export const MAX_SCREENSHOT_BYTES = 16 * 1024 * 1024;
export const MAX_SCREENSHOT_DIMENSION = 4096;
export const MAX_SCREENSHOT_PIXELS = 16_777_216;
// Base64 needs 4 characters per 3 bytes. The slack covers padding. Line breaks are not counted.
export const MAX_SCREENSHOT_BASE64 = Math.ceil((MAX_SCREENSHOT_BYTES * 4) / 3) + 64;
const FULL_SCAN_PIXELS = 250_000;
const BLANK_SHARE = 0.992;
const BLANK_ENTROPY = 0.15;

export type ImageFormat = 'png' | 'webp' | 'jpeg' | 'gif' | 'unknown';

export interface ScreenshotInspection {
  format: ImageFormat;
  width?: number;
  height?: number;
  decoded: boolean;
  digest: string;
  blankScreen?: boolean;
  blankKind?: 'white' | 'black' | 'solid';
  dominantColor?: string;
  dominantShare?: number;
  colorEntropy?: number;
  uniqueColorsSampled?: number;
  error?: string;
}

export interface ScreenshotDiff {
  comparable: boolean;
  beforeDigest: string;
  afterDigest: string;
  sizeChanged?: boolean;
  beforeSize?: {width: number; height: number};
  afterSize?: {width: number; height: number};
  changedPixels?: number;
  totalPixels?: number;
  pixelDiffRatio?: number;
  unchangedAfterAction?: boolean;
  changedBounds?: {x: number; y: number; width: number; height: number};
  reason?: string;
}

export type ScreenshotDiffOptions = {channelThreshold?: number; unchangedRatioThreshold?: number};

type Sniffed = {format: ImageFormat; width?: number; height?: number};
// RGB composited over opaque white, three bytes per pixel.
type DecodedImage = {width: number; height: number; rgb: Uint8Array};
type DecodeFailure = {error: string};

const digestOf = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const u16be = (b: Uint8Array, i: number) => (b[i]! << 8) | b[i + 1]!;
const u16le = (b: Uint8Array, i: number) => b[i]! | (b[i + 1]! << 8);
const u24le = (b: Uint8Array, i: number) => b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16);
const u32be = (b: Uint8Array, i: number) => ((b[i]! << 24) | (b[i + 1]! << 16) | (b[i + 2]! << 8) | b[i + 3]!) >>> 0;
const u32le = (b: Uint8Array, i: number) => u24le(b, i) + b[i + 3]! * 0x1000000;
const ascii = (b: Uint8Array, i: number, text: string) =>
  b.length >= i + text.length && [...text].every((char, k) => b[i + k] === char.charCodeAt(0));
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const sized = (format: ImageFormat, width: number, height: number): Sniffed =>
  width > 0 && height > 0 ? {format, width, height} : {format};

function jpegSize(b: Uint8Array): Sniffed {
  let i = 2;
  while (i + 3 < b.length) {
    if (b[i] !== 0xff) break;
    const marker = b[i + 1]!;
    if (marker === 0xff) {
      i++;
      continue;
    }
    i += 2;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    // Dimensions must precede the first scan; EOI/SOS before a frame header means none are declared.
    if (marker === 0xd9 || marker === 0xda || i + 1 >= b.length) break;
    const length = u16be(b, i);
    if (length < 2) break;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return i + 6 < b.length ? sized('jpeg', u16be(b, i + 5), u16be(b, i + 3)) : {format: 'jpeg'};
    }
    i += length;
  }
  return {format: 'jpeg'};
}

function webpSize(b: Uint8Array): Sniffed {
  if (ascii(b, 12, 'VP8 ') && b.length >= 30 && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a)
    return sized('webp', u16le(b, 26) & 0x3fff, u16le(b, 28) & 0x3fff);
  if (ascii(b, 12, 'VP8L') && b.length >= 25 && b[20] === 0x2f) {
    const bits = u32le(b, 21);
    return sized('webp', (bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
  }
  if (ascii(b, 12, 'VP8X') && b.length >= 30) return sized('webp', u24le(b, 24) + 1, u24le(b, 27) + 1);
  return {format: 'webp'};
}

/** Identifies the container from magic bytes and reads declared dimensions without decoding pixels. */
export function sniffImage(bytes: Uint8Array): Sniffed {
  if (bytes.length >= 8 && PNG_SIGNATURE.every((value, i) => bytes[i] === value))
    return bytes.length >= 24 && ascii(bytes, 12, 'IHDR')
      ? sized('png', u32be(bytes, 16), u32be(bytes, 20))
      : {format: 'png'};
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return jpegSize(bytes);
  if (ascii(bytes, 0, 'RIFF') && ascii(bytes, 8, 'WEBP')) return webpSize(bytes);
  if (ascii(bytes, 0, 'GIF87a') || ascii(bytes, 0, 'GIF89a'))
    return bytes.length >= 10 ? sized('gif', u16le(bytes, 6), u16le(bytes, 8)) : {format: 'gif'};
  return {format: 'unknown'};
}

let crcTable: Uint32Array | undefined;
function crc32(data: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) crc = crcTable[(crc ^ data[i]!) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

const PNG_DEPTHS: Record<number, readonly number[]> = {
  0: [1, 2, 4, 8, 16],
  2: [8, 16],
  3: [1, 2, 4, 8],
  4: [8, 16],
  6: [8, 16],
};
const PNG_CHANNELS: Record<number, number> = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4};
const ADAM7 = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
] as const;

type PngHeader = {width: number; height: number; bitDepth: number; colorType: number; interlace: number};
type Pass = {x0: number; y0: number; dx: number; dy: number; width: number; height: number};

function readHeader(data: Uint8Array): PngHeader | DecodeFailure {
  if (data.length !== 13) return {error: 'PNG IHDR chunk is malformed.'};
  const header = {
    width: u32be(data, 0),
    height: u32be(data, 4),
    bitDepth: data[8]!,
    colorType: data[9]!,
    interlace: data[12]!,
  };
  if (!PNG_DEPTHS[header.colorType]?.includes(header.bitDepth))
    return {error: `PNG color type ${header.colorType} with bit depth ${header.bitDepth} is invalid.`};
  if (data[10] !== 0 || data[11] !== 0 || header.interlace > 1)
    return {error: 'PNG uses an unknown compression, filter or interlace method.'};
  if (!header.width || !header.height) return {error: 'PNG declares zero dimensions.'};
  return header;
}

function unfilter(filter: number, line: Uint8Array, prev: Uint8Array, bpp: number): boolean {
  const n = line.length;
  switch (filter) {
    case 0:
      return true;
    case 1:
      for (let i = bpp; i < n; i++) line[i] = line[i]! + line[i - bpp]!;
      return true;
    case 2:
      for (let i = 0; i < n; i++) line[i] = line[i]! + prev[i]!;
      return true;
    case 3:
      for (let i = 0; i < n; i++) line[i] = line[i]! + (((i >= bpp ? line[i - bpp]! : 0) + prev[i]!) >> 1);
      return true;
    case 4:
      for (let i = 0; i < n; i++) {
        const a = i >= bpp ? line[i - bpp]! : 0;
        const b = prev[i]!;
        const c = i >= bpp ? prev[i - bpp]! : 0;
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        line[i] = line[i]! + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      }
      return true;
    default:
      return false;
  }
}

const composite = (value: number, alpha: number) => ((value * alpha + 255 * (255 - alpha) + 127) / 255) | 0;
const isOutputLimit = (error: unknown) =>
  error instanceof RangeError || (error as {code?: unknown} | null)?.code === 'ERR_BUFFER_TOO_LARGE';

function decodePng(bytes: Uint8Array): DecodedImage | (DecodeFailure & {width?: number; height?: number}) {
  let header: PngHeader | undefined;
  let palette: Uint8Array | undefined;
  let transparency: Uint8Array | undefined;
  const idat: Uint8Array[] = [];
  let ended = false;
  for (let offset = 8; offset + 12 <= bytes.length && !ended;) {
    const length = u32be(bytes, offset);
    const end = offset + 8 + length;
    if (length > 0x7fffffff || end + 4 > bytes.length) return {error: 'PNG chunk is truncated.'};
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    const name = /^[A-Za-z]{4}$/.test(type) ? type : 'unnamed';
    if (crc32(bytes.subarray(offset + 4, end)) !== u32be(bytes, end)) return {error: `PNG ${name} chunk CRC mismatch.`};
    const data = bytes.subarray(offset + 8, end);
    offset = end + 4;
    if (!header && type !== 'IHDR') return {error: 'PNG does not start with an IHDR chunk.'};
    if (type === 'IHDR') {
      if (header) return {error: 'PNG has more than one IHDR chunk.'};
      const parsed = readHeader(data);
      if ('error' in parsed) return parsed;
      header = parsed;
      const {width, height} = parsed;
      if (
        width > MAX_SCREENSHOT_DIMENSION ||
        height > MAX_SCREENSHOT_DIMENSION ||
        width * height > MAX_SCREENSHOT_PIXELS
      )
        return {
          width,
          height,
          error: `PNG dimensions ${width}x${height} exceed the ${MAX_SCREENSHOT_DIMENSION}x${MAX_SCREENSHOT_DIMENSION} inspection limit.`,
        };
    } else if (type === 'PLTE') {
      if (!length || length % 3 || length > 768) return {error: 'PNG PLTE chunk is malformed.'};
      palette = data;
    } else if (type === 'tRNS') {
      const valid = {0: length === 2, 2: length === 6, 3: length <= 256}[header!.colorType as 0 | 2 | 3];
      if (valid === false) return {error: 'PNG tRNS chunk is malformed.'};
      if (valid) transparency = data;
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') ended = true;
    else if (name === 'unnamed' || (type.charCodeAt(0) & 0x20) === 0)
      return {error: `PNG uses unsupported critical chunk ${name}.`};
  }
  if (!header) return {error: 'PNG is missing its IHDR chunk.'};
  if (!ended) return {error: 'PNG is truncated before its IEND chunk.'};
  if (!idat.length) return {error: 'PNG has no IDAT image data.'};
  if (header.colorType === 3 && !palette) return {error: 'Palette PNG is missing its PLTE chunk.'};

  const {width, height, bitDepth, colorType} = header;
  const channels = PNG_CHANNELS[colorType]!;
  const bitsPerPixel = channels * bitDepth;
  const bpp = Math.max(1, bitsPerPixel >> 3);
  const rowBytes = (w: number) => Math.ceil((w * bitsPerPixel) / 8);
  const passes: Pass[] = header.interlace
    ? ADAM7.map(([x0, y0, dx, dy]) => ({
        x0,
        y0,
        dx,
        dy,
        width: Math.max(0, Math.ceil((width - x0) / dx)),
        height: Math.max(0, Math.ceil((height - y0) / dy)),
      }))
    : [{x0: 0, y0: 0, dx: 1, dy: 1, width, height}];
  const expected = passes.reduce((sum, p) => sum + (p.width && p.height ? p.height * (1 + rowBytes(p.width)) : 0), 0);
  let raw: Uint8Array;
  try {
    // The output cap makes a decompression bomb throw as soon as it outgrows the declared image.
    raw = inflateSync(Buffer.concat(idat), {maxOutputLength: expected + 1024});
  } catch (error) {
    return {
      width,
      height,
      error: isOutputLimit(error)
        ? 'PNG image data inflates beyond its declared dimensions.'
        : 'PNG image data is not a valid zlib stream.',
    };
  }
  if (raw.length < expected) return {width, height, error: 'PNG image data is truncated.'};

  const rgb = new Uint8Array(width * height * 3);
  const maxSample = (1 << bitDepth) - 1;
  const grayScale = bitDepth < 8 ? 255 / maxSample : 1;
  const sample =
    bitDepth === 8
      ? (line: Uint8Array, i: number) => line[i]!
      : bitDepth === 16
        ? (line: Uint8Array, i: number) => u16be(line, i * 2)
        : (line: Uint8Array, i: number) => {
            const bit = i * bitDepth;
            return (line[bit >> 3]! >> (8 - bitDepth - (bit & 7))) & maxSample;
          };
  const to8 = bitDepth === 16 ? (v: number) => v >> 8 : bitDepth < 8 ? (v: number) => v * grayScale : (v: number) => v;
  const paletteCount = palette ? palette.length / 3 : 0;
  const keyGray = colorType === 0 && transparency ? u16be(transparency, 0) : -1;
  const keyRgb = colorType === 2 && transparency ? [0, 2, 4].map(i => u16be(transparency!, i)) : undefined;
  let pos = 0;
  for (const pass of passes) {
    if (!pass.width || !pass.height) continue;
    const stride = rowBytes(pass.width);
    let prev: Uint8Array = new Uint8Array(stride);
    for (let y = 0; y < pass.height; y++) {
      const filter = raw[pos]!;
      const line = raw.subarray(pos + 1, pos + 1 + stride);
      pos += 1 + stride;
      if (!unfilter(filter, line, prev, bpp)) return {width, height, error: `PNG uses unknown filter type ${filter}.`};
      prev = line;
      let out = ((pass.y0 + y * pass.dy) * width + pass.x0) * 3;
      const step = pass.dx * 3;
      for (let x = 0, s = 0; x < pass.width; x++, s += channels, out += step) {
        let r: number;
        let g: number;
        let b: number;
        let a = 255;
        if (colorType === 3) {
          const index = sample(line, s);
          if (index >= paletteCount) return {width, height, error: 'PNG palette index is out of range.'};
          r = palette![index * 3]!;
          g = palette![index * 3 + 1]!;
          b = palette![index * 3 + 2]!;
          a = transparency && index < transparency.length ? transparency[index]! : 255;
        } else if (colorType === 0 || colorType === 4) {
          const v = sample(line, s);
          r = g = b = to8(v);
          if (colorType === 4) a = to8(sample(line, s + 1));
          else if (v === keyGray) a = 0;
        } else {
          const sr = sample(line, s);
          const sg = sample(line, s + 1);
          const sb = sample(line, s + 2);
          r = to8(sr);
          g = to8(sg);
          b = to8(sb);
          if (colorType === 6) a = to8(sample(line, s + 3));
          else if (keyRgb && sr === keyRgb[0] && sg === keyRgb[1] && sb === keyRgb[2]) a = 0;
        }
        if (a === 255) {
          rgb[out] = r;
          rgb[out + 1] = g;
          rgb[out + 2] = b;
        } else {
          rgb[out] = composite(r, a);
          rgb[out + 1] = composite(g, a);
          rgb[out + 2] = composite(b, a);
        }
      }
    }
  }
  return {width, height, rgb};
}

const hex = (r: number, g: number, b: number) => '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('');
const round = (value: number, places = 4) => Math.round(value * 10 ** places) / 10 ** places;

function pixelStats({width, height, rgb}: DecodedImage) {
  // Every pixel for ordinary screenshots; a uniform grid of ~250k samples for large captures.
  const step = width * height <= FULL_SCAN_PIXELS ? 1 : Math.ceil(Math.sqrt((width * height) / FULL_SCAN_PIXELS));
  const counts = new Uint32Array(32768);
  let samples = 0;
  for (let y = 0; y < height; y += step)
    for (let x = 0, i = y * width * 3; x < width; x += step, i += step * 3) {
      counts[((rgb[i]! >> 3) << 10) | ((rgb[i + 1]! >> 3) << 5) | (rgb[i + 2]! >> 3)]!++;
      samples++;
    }
  let dominant = 0;
  let unique = 0;
  let entropy = 0;
  for (let key = 0; key < counts.length; key++) {
    const count = counts[key]!;
    if (!count) continue;
    unique++;
    if (count > counts[dominant]!) dominant = key;
    const p = count / samples;
    entropy -= p * Math.log2(p);
  }
  let r = 0;
  let g = 0;
  let b = 0;
  for (let y = 0; y < height; y += step)
    for (let x = 0, i = y * width * 3; x < width; x += step, i += step * 3)
      if ((((rgb[i]! >> 3) << 10) | ((rgb[i + 1]! >> 3) << 5) | (rgb[i + 2]! >> 3)) === dominant) {
        r += rgb[i]!;
        g += rgb[i + 1]!;
        b += rgb[i + 2]!;
      }
  const n = counts[dominant]!;
  const color = [Math.round(r / n), Math.round(g / n), Math.round(b / n)] as const;
  const share = n / samples;
  const blank = share >= BLANK_SHARE && entropy < BLANK_ENTROPY;
  const luminance = 0.2126 * color[0] + 0.7152 * color[1] + 0.0722 * color[2];
  return {
    blankScreen: blank,
    ...(blank
      ? {blankKind: luminance >= 245 ? ('white' as const) : luminance <= 12 ? ('black' as const) : ('solid' as const)}
      : {}),
    dominantColor: hex(...color),
    dominantShare: round(share),
    colorEntropy: round(entropy),
    uniqueColorsSampled: unique,
  };
}

/** Deterministic screenshot facts: format, dimensions, SHA-256 and (for PNG) blank-screen statistics. */
export function inspectScreenshot(bytes: Uint8Array): ScreenshotInspection {
  const digest = digestOf(bytes);
  const sniffed = sniffImage(bytes);
  const base: ScreenshotInspection = {...sniffed, decoded: false, digest};
  if (bytes.byteLength > MAX_SCREENSHOT_BYTES)
    return {...base, error: 'Screenshot exceeds the 16 MiB inspection limit.'};
  if (sniffed.format === 'unknown') return {...base, error: 'Unrecognized image format.'};
  // Only PNG pixels are decoded; other formats report their declared size and no invented statistics.
  if (sniffed.format !== 'png') return base;
  const decoded = decodePng(bytes);
  if ('error' in decoded) return {...base, ...decoded};
  return {format: 'png', width: decoded.width, height: decoded.height, decoded: true, digest, ...pixelStats(decoded)};
}

function loadForDiff(bytes: Uint8Array, label: string): DecodedImage | DecodeFailure {
  if (bytes.byteLength > MAX_SCREENSHOT_BYTES)
    return {error: `The ${label} screenshot exceeds the 16 MiB inspection limit.`};
  const {format} = sniffImage(bytes);
  if (format !== 'png')
    return {
      error: `The ${label} screenshot is ${format === 'unknown' ? 'not a recognized image' : format}; only PNG pixels are compared.`,
    };
  const decoded = decodePng(bytes);
  return 'error' in decoded ? {error: `The ${label} screenshot could not be decoded: ${decoded.error}`} : decoded;
}

const option = (value: number | undefined, max: number, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max ? value : fallback;

/** Structural trailer/size checks so truncated non-PNG captures never form byte-identical baselines. */
function isCompleteNonPng(bytes: Uint8Array, format: ImageFormat): boolean {
  if (format === 'jpeg')
    return bytes.length >= 4 && bytes[bytes.length - 2] === 0xff && bytes[bytes.length - 1] === 0xd9;
  if (format === 'gif') return bytes.length >= 14 && bytes[bytes.length - 1] === 0x3b;
  if (format === 'webp') {
    if (bytes.length < 20) return false;
    const riffSize = u32le(bytes, 4);
    const chunkSize = u32le(bytes, 16);
    return (
      riffSize >= 12 &&
      riffSize <= MAX_SCREENSHOT_BYTES &&
      bytes.length >= 8 + riffSize &&
      chunkSize > 0 &&
      12 + chunkSize <= riffSize &&
      20 + chunkSize <= bytes.length
    );
  }
  return false;
}

/** Pixel diff of two PNG screenshots, tolerant of antialiasing jitter up to `channelThreshold` per channel. */
export function diffScreenshots(
  before: Uint8Array,
  after: Uint8Array,
  options: ScreenshotDiffOptions = {},
): ScreenshotDiff {
  const beforeDigest = digestOf(before);
  const afterDigest = digestOf(after);
  const threshold = Math.floor(option(options.channelThreshold, 255, 8));
  const unchangedRatio = option(options.unchangedRatioThreshold, 1, 0.001);
  const sniffed = sniffImage(after);
  // Byte-identical encoded images are pixel-identical even when the format is not decoded here.
  if (
    beforeDigest === afterDigest &&
    sniffed.format !== 'png' &&
    sniffed.width &&
    sniffed.height &&
    after.byteLength <= MAX_SCREENSHOT_BYTES &&
    isCompleteNonPng(after, sniffed.format)
  ) {
    const size = {width: sniffed.width, height: sniffed.height};
    return {
      comparable: true,
      beforeDigest,
      afterDigest,
      sizeChanged: false,
      beforeSize: size,
      afterSize: size,
      changedPixels: 0,
      totalPixels: size.width * size.height,
      pixelDiffRatio: 0,
      unchangedAfterAction: true,
    };
  }
  const a = loadForDiff(before, 'before');
  const b = loadForDiff(after, 'after');
  if ('error' in a || 'error' in b)
    return {comparable: false, beforeDigest, afterDigest, reason: 'error' in a ? a.error : (b as DecodeFailure).error};
  const beforeSize = {width: a.width, height: a.height};
  const afterSize = {width: b.width, height: b.height};
  if (a.width !== b.width || a.height !== b.height)
    return {
      comparable: true,
      beforeDigest,
      afterDigest,
      sizeChanged: true,
      beforeSize,
      afterSize,
      pixelDiffRatio: 1,
      unchangedAfterAction: false,
    };
  const {width, height} = a;
  let changed = 0;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0; x < width; x++, i += 3) {
      if (
        Math.abs(a.rgb[i]! - b.rgb[i]!) > threshold ||
        Math.abs(a.rgb[i + 1]! - b.rgb[i + 1]!) > threshold ||
        Math.abs(a.rgb[i + 2]! - b.rgb[i + 2]!) > threshold
      ) {
        changed++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  const totalPixels = width * height;
  const ratio = changed / totalPixels;
  return {
    comparable: true,
    beforeDigest,
    afterDigest,
    sizeChanged: false,
    beforeSize,
    afterSize,
    changedPixels: changed,
    totalPixels,
    pixelDiffRatio: ratio,
    unchangedAfterAction: ratio <= unchangedRatio,
    ...(changed ? {changedBounds: {x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1}} : {}),
  };
}

// DOM layout diagnostics gathered by browser tooling across the responsive viewport matrix.
export const RESPONSIVE_VIEWPORTS = [
  {name: 'desktop', width: 1280, height: 800},
  {name: 'tablet', width: 768, height: 1024},
  {name: 'mobile', width: 390, height: 844},
] as const;
export type ResponsiveViewport = (typeof RESPONSIVE_VIEWPORTS)[number];

export const layoutIssueKindSchema = z.enum([
  'horizontal_overflow',
  'overlap',
  'clipped_text',
  'broken_image',
  'empty_container',
]);
export type LayoutIssueKind = z.infer<typeof layoutIssueKindSchema>;
export interface LayoutIssue {
  kind: LayoutIssueKind;
  detail: string;
  viewport?: string;
}

const MAX_LAYOUT_ISSUES = 12;
const MAX_LAYOUT_DETAIL = 240;
const MAX_LAYOUT_TEXT = 1024 * 1024;
const MAX_LAYOUT_DEPTH = 4;
const MAX_LAYOUT_ITEMS = 64;
const layoutIssueEntrySchema = z.object({
  kind: layoutIssueKindSchema,
  detail: z.string().min(1).max(4096),
  viewport: z.string().min(1).max(256).optional(),
});
const pixels = z.number().nonnegative().max(1_000_000);
const viewportSchema = z.union([
  z.string().min(1).max(256),
  z.object({name: z.string().min(1).max(64).optional(), width: pixels, height: pixels.optional()}),
]);
const DIAGNOSTIC_LINE =
  /^\s*(?:[-*•]\s+)?(?:layout issue\s*)?\[?(horizontal_overflow|overlap|clipped_text|broken_image|empty_container)\]?(?:\s*\(([^()\n]{1,64})\))?\s*[:=\-–—]\s+(\S.*)$/gim;
// Tools also print clean results in the diagnostic shape ("overlap: 0", "horizontal_overflow: none").
const NEGATIVE_LAYOUT_DETAIL =
  /^(?:0+(?:\.0+)?(?:px|%)?|zero|none|nothing|no|false|n\/a|ok)(?:\s+(?:horizontal|overflows?|overlaps?|overlapping|clipped|clipping|text|broken|images?|empty|containers?|issues?|problems?|elements?|items?|found|detected|present|px))*\s*[.!]?$/i;

/** True when a diagnostic value states that no layout issue of its kind was found. */
export function negativeLayoutDetail(detail: string): boolean {
  return NEGATIVE_LAYOUT_DETAIL.test(detail.trim());
}

type Record_ = Record<string, unknown>;
const isRecord = (value: unknown): value is Record_ =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const label = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim()
    ? value.slice(0, 2048)
    : typeof value === 'number'
      ? String(value)
      : undefined;
const metric = (value: unknown) => (pixels.safeParse(value).success ? (value as number) : undefined);

function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  return (/[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut) + '…';
}

function viewportLabel(value: unknown): string | undefined {
  const parsed = viewportSchema.safeParse(value);
  if (!parsed.success) return;
  if (typeof parsed.data === 'string') return parsed.data;
  const {name, width, height} = parsed.data;
  const preset = RESPONSIVE_VIEWPORTS.find(v => v.width === width && (height === undefined || v.height === height));
  const size = height === undefined ? `${width}px wide` : `${width}x${height}`;
  return name ?? (preset ? `${preset.name} ${size}` : size);
}

function first(item: Record_, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = label(item[key]);
    if (value) return value;
  }
}

function describe(kind: LayoutIssueKind, item: unknown): string | undefined {
  if (typeof item === 'string') return item.trim() ? item.slice(0, 2048) : undefined;
  if (!isRecord(item)) return;
  const own = label(item.detail) ?? label(item.message);
  if (own) return own;
  const subject = first(item, ['selector', 'element', 'a', 'first', 'node', 'name', 'id']);
  if (kind === 'overlap') {
    const selectors = Array.isArray(item.selectors) ? item.selectors.map(label).filter(Boolean) : [];
    const a = subject ?? selectors[0];
    const b = first(item, ['b', 'second', 'other', 'with']) ?? selectors[1];
    if (!a || !b) return;
    const area = metric(item.area) ?? metric(item.overlapArea);
    return `${a} overlaps ${b}${area ? ` (${Math.round(area)}px² intersecting)` : ''}`;
  }
  if (kind === 'broken_image') {
    const source = first(item, ['src', 'url', 'currentSrc']) ?? subject;
    return source && `Image failed to load: ${source}`;
  }
  if (!subject) return;
  if (kind === 'empty_container') return `Container renders no content: ${subject}`;
  const text = label(item.text);
  const [sw, cw, sh, ch] = ['scrollWidth', 'clientWidth', 'scrollHeight', 'clientHeight'].map(k => metric(item[k]));
  const size =
    sw !== undefined && cw !== undefined && sw > cw
      ? ` (scrollWidth ${sw}px > clientWidth ${cw}px)`
      : sh !== undefined && ch !== undefined && sh > ch
        ? ` (scrollHeight ${sh}px > clientHeight ${ch}px)`
        : '';
  return `Text is clipped in ${subject}${text ? ` ("${clip(text, 80)}")` : ''}${size}`;
}

class LayoutIssueCollector {
  readonly issues: LayoutIssue[] = [];
  private readonly seen = new Set<string>();
  constructor(private readonly redact: (text: string) => string) {}

  get full() {
    return this.issues.length >= MAX_LAYOUT_ISSUES;
  }

  private safe(text: string, max: number): string {
    const plain = this.redact(text)
      .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return clip(plain, max);
  }

  add(kind: LayoutIssueKind, detail: string | undefined, viewport?: string) {
    if (this.full || !detail || negativeLayoutDetail(detail)) return;
    const safeDetail = this.safe(detail, MAX_LAYOUT_DETAIL);
    const safeViewport = viewport ? this.safe(viewport, 80) : '';
    const key = `${kind}\0${safeDetail}\0${safeViewport}`;
    if (!safeDetail || this.seen.has(key)) return;
    this.seen.add(key);
    this.issues.push({kind, detail: safeDetail, ...(safeViewport ? {viewport: safeViewport} : {})});
  }

  collect(value: unknown, depth = 0, viewport?: string) {
    if (this.full || depth > MAX_LAYOUT_DEPTH) return;
    if (typeof value === 'string') return this.text(value, depth, viewport);
    if (Array.isArray(value)) {
      for (const item of value.slice(0, MAX_LAYOUT_ITEMS)) {
        // MCP tool results carry text blocks: [{type: 'text', text}].
        if (isRecord(item) && item.type === 'text' && typeof item.text === 'string')
          this.text(item.text, depth + 1, viewport);
        else this.collect(item, depth + 1, viewport);
      }
      return;
    }
    if (!isRecord(value)) return;
    if (Array.isArray(value.content)) this.collect(value.content, depth + 1, viewport);
    const here = viewportLabel(value.viewport) ?? viewport;
    if (Array.isArray(value.layoutIssues))
      for (const entry of value.layoutIssues.slice(0, MAX_LAYOUT_ITEMS)) {
        const parsed = layoutIssueEntrySchema.safeParse(entry);
        if (parsed.success) this.add(parsed.data.kind, parsed.data.detail, parsed.data.viewport ?? here);
      }
    const scrollWidth = metric(value.scrollWidth);
    const clientWidth =
      metric(value.clientWidth) ?? (isRecord(value.viewport) ? metric(value.viewport.width) : undefined);
    if (scrollWidth !== undefined && clientWidth !== undefined && scrollWidth - clientWidth >= 1)
      this.add(
        'horizontal_overflow',
        `Page content is ${scrollWidth}px wide but only ${clientWidth}px is visible (${scrollWidth - clientWidth}px horizontal overflow)`,
        here,
      );
    const groups: [string, LayoutIssueKind][] = [
      ['overlaps', 'overlap'],
      ['clipped', 'clipped_text'],
      ['brokenImages', 'broken_image'],
      ['emptyContainers', 'empty_container'],
    ];
    for (const [key, kind] of groups) {
      const items = value[key];
      if (Array.isArray(items))
        for (const item of items.slice(0, MAX_LAYOUT_ITEMS)) this.add(kind, describe(kind, item), here);
    }
    if (Array.isArray(value.viewports)) this.collect(value.viewports, depth + 1, here);
  }

  private text(raw: string, depth: number, viewport?: string) {
    const text = raw.slice(0, MAX_LAYOUT_TEXT);
    // Every JSON (or untagged) fence is a candidate. Other fences (HTML, YAML) are removed, so a
    // bare JSON document beside them is still read.
    const fenced: string[] = [];
    const bare = text
      .replace(/```([\w+-]*)[^\S\r\n]*\r?\n([\s\S]*?)```/g, (_block, language: string, body: string) => {
        if (!language || /^json$/i.test(language)) fenced.push(body);
        return '\n';
      })
      .trim();
    const start = bare.search(/[{[]/);
    const end = Math.max(bare.lastIndexOf('}'), bare.lastIndexOf(']'));
    const visit = (candidate: string) => {
      const parsed = parseJson(candidate);
      if (parsed === undefined || (typeof parsed === 'string' && depth >= MAX_LAYOUT_DEPTH)) return false;
      this.collect(parsed, depth + 1, viewport);
      return true;
    };
    for (const candidate of fenced) visit(candidate);
    // The whole remainder first, then its outermost bracketed span. One parse is enough.
    if (!visit(bare) && start >= 0 && end > start) visit(bare.slice(start, end + 1));
    for (const match of text.matchAll(DIAGNOSTIC_LINE)) {
      if (this.full) return;
      this.add(match[1] as LayoutIssueKind, match[3], match[2] ?? viewport);
    }
  }
}

function parseJson(text: string): unknown {
  if (!/^\s*[{["]/.test(text)) return;
  try {
    return JSON.parse(text);
  } catch {
    // Prose around diagnostics is expected; only well-formed JSON contributes structured metrics.
  }
}

/**
 * Normalizes browser layout diagnostics (structured metrics, `{layoutIssues}`, MCP text output or
 * diagnostic lines) into at most 12 redacted, bounded issues.
 */
export function parseDomLayoutIssues(input: unknown, redact: (text: string) => string = text => text): LayoutIssue[] {
  const collector = new LayoutIssueCollector(redact);
  collector.collect(input);
  return collector.issues;
}

export function inspectScreenshotAttachment(
  output: {attachments?: Attachment[]},
  previous?: Uint8Array,
): {visual: AttachmentVisual | undefined; image?: Uint8Array} {
  const attachment = output.attachments?.find(item => item.mime.startsWith('image/'));
  if (!attachment) return {visual: undefined};
  if (!base64Within(attachment.data, MAX_SCREENSHOT_BASE64)) {
    // Never decode an oversized payload. Its header still identifies the declared format.
    const {format, width, height} = sniffImage(Buffer.from(attachment.data.slice(0, 64), 'base64'));
    return {visual: {...(width && height ? {width, height} : {}), format, decoded: false}};
  }
  // Buffer is a Uint8Array. Decoding once avoids a second full-size copy.
  const bytes = Buffer.from(attachment.data, 'base64');
  const inspected = inspectScreenshot(bytes);
  const diff = previous ? diffScreenshots(previous, bytes) : undefined;
  const visual: AttachmentVisual = {
    ...(inspected.width === undefined ? {} : {width: inspected.width}),
    ...(inspected.height === undefined ? {} : {height: inspected.height}),
    format: inspected.format,
    decoded: inspected.decoded,
    ...(inspected.blankScreen === undefined ? {} : {blankScreen: inspected.blankScreen}),
    ...(inspected.blankKind ? {blankKind: inspected.blankKind} : {}),
    ...(inspected.dominantColor ? {dominantColor: inspected.dominantColor} : {}),
    ...(diff?.comparable && diff.pixelDiffRatio !== undefined ? {pixelDiffRatio: diff.pixelDiffRatio} : {}),
    ...(diff?.comparable && diff.unchangedAfterAction !== undefined
      ? {unchangedAfterAction: diff.unchangedAfterAction}
      : {}),
    imageDigest: inspected.digest,
  };
  // Decoded PNGs support pixel diffs. Well-formed JPEG, WebP and GIF captures support the
  // byte-identical comparison in diffScreenshots.
  const comparable =
    !inspected.error &&
    (inspected.decoded ||
      (['jpeg', 'webp', 'gif'].includes(inspected.format) &&
        !!inspected.width &&
        !!inspected.height &&
        isCompleteNonPng(bytes, inspected.format)));
  return {visual, ...(comparable ? {image: bytes} : {})};
}

function base64Within(data: string, limit: number): boolean {
  if (data.length <= limit) return true;
  // MIME-wrapped base64 adds about 3% whitespace. A payload twice the limit is not scanned.
  if (data.length > limit * 2) return false;
  let significant = 0;
  for (let i = 0; i < data.length; i++) {
    const code = data.charCodeAt(i);
    if (code !== 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d && ++significant > limit) return false;
  }
  return true;
}
