import {invalidParams, object, type ObjectValue} from './transport/errors';

type Image = {mediaType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'; data: string};

function image(mediaType: unknown, data: string): Image | undefined {
  if (
    mediaType === 'image/png' ||
    mediaType === 'image/jpeg' ||
    mediaType === 'image/gif' ||
    mediaType === 'image/webp'
  ) {
    return {mediaType, data};
  }
}

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && !value.includes('\0');
}

function parseEmbeddedResource(content: ObjectValue, text: string[], images: Image[]): void {
  const resource = object(content.resource);
  if (!nonEmpty(resource?.uri)) throw invalidParams('Embedded resource needs a URI');
  const label = `[Embedded resource: ${resource.uri}]`;
  if (typeof resource.text === 'string' && resource.blob === undefined) {
    text.push(label + '\n' + resource.text);
    return;
  }
  const validBase64 =
    typeof resource.blob === 'string' &&
    resource.text === undefined &&
    /^[A-Za-z0-9+/]*={0,2}$/.test(resource.blob) &&
    resource.blob.length % 4 === 0;
  if (!validBase64) throw invalidParams('Invalid embedded resource');
  const attachment = image(resource.mimeType, resource.blob as string);
  if (attachment) {
    text.push(label);
    images.push(attachment);
  } else {
    text.push(label + '\nBase64 content: ' + (resource.blob as string));
  }
}

function appendPromptBlock(block: unknown, text: string[], images: Image[]): boolean {
  const content = object(block);
  if (content?.type === 'text' && typeof content.text === 'string') {
    text.push(content.text);
    return true;
  }
  if (content?.type === 'resource_link' && nonEmpty(content.name) && nonEmpty(content.uri)) {
    text.push(`[Resource: ${content.name}]\nURI: ${content.uri}`);
    return false;
  }
  if (content?.type === 'image' && typeof content.data === 'string') {
    const attachment = image(content.mimeType, content.data);
    if (!attachment) throw invalidParams('Unsupported image MIME type');
    images.push(attachment);
    return false;
  }
  if (content?.type === 'resource') {
    parseEmbeddedResource(content, text, images);
    return false;
  }
  throw invalidParams('Unsupported or invalid prompt content block');
}

export function promptContent(value: unknown): {text: string; images: Image[]; plainText: boolean} {
  if (!Array.isArray(value) || !value.length || value.length > 256) {
    throw invalidParams('Expected prompt content blocks');
  }
  const text: string[] = [];
  const images: Image[] = [];
  let plainText = true;
  for (const block of value) {
    if (!appendPromptBlock(block, text, images)) plainText = false;
  }
  const joined = text.join('\n');
  if (images.length > 8 || (!joined.trim() && !images.length)) throw invalidParams('Invalid prompt');
  return {text: joined, images, plainText};
}
