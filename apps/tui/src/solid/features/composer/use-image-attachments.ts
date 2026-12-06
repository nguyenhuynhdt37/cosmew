import {createSignal} from 'solid-js';
import {CosmewError} from '@cosmew/contracts';
import type {CosmewClient as SdkClient} from '@cosmew/sdk';
import {callClient} from '../../hooks/client-call';
import type {CosmewClient} from '../../contexts/client';
import type {Key} from '../../core/key';
import {looksLikeImageDrop} from '../../../image-drop';

export interface ImageAttachmentOptions {
  client: CosmewClient;
  busy: () => boolean;
  isMounted: () => boolean;
  isSearchOpen: () => boolean;
  rerender: () => void;
  report: (message: string) => void;
  flashSlot: (message: string, ms?: number) => void;
  pasteText: (text: string) => void;
  onPasteImage?: () => void;
  onReadClipboardImage?: () => Promise<Parameters<SdkClient['attachImage']>[0] | undefined>;
  onReadDroppedImages?: (text: string) => Promise<{
    images: Parameters<SdkClient['attachImage']>[0][];
    remainingText: string;
    rejected?: string;
  } | null>;
}

export function useImageAttachments(options: ImageAttachmentOptions) {
  const {client} = options;
  const [selectedImage, setSelectedImage] = createSignal<number | null>(null);
  let attaching = false;
  let imagePasteGeneration = 0;

  const imagePasteOwner = () => {
    const {activeSessionId, activeAccount, activeModel} = client.status();
    return JSON.stringify([imagePasteGeneration, activeSessionId, activeAccount?.id, activeModel?.id]);
  };

  const ownsImagePaste = (owner: string) => {
    if (!options.isMounted()) return false;
    if (owner === imagePasteOwner()) return true;
    options.report('Image paste cancelled because the session changed.');
    return false;
  };

  const pasteDroppedImages = (text: string) => {
    const read = options.onReadDroppedImages;
    if (!read || options.busy() || attaching || options.isSearchOpen() || !looksLikeImageDrop(text)) {
      options.pasteText(text);
      return;
    }
    attaching = true;
    const owner = imagePasteOwner();
    void (async () => {
      let attached = 0;
      let remaining = text;
      let notice = '';
      try {
        const dropped = await read(text);
        if (!ownsImagePaste(owner)) return;
        if (dropped) {
          for (const image of dropped.images) {
            if (options.busy()) break;
            await client.attachImage(image);
            if (!ownsImagePaste(owner)) return;
            attached++;
            options.rerender();
          }
          if (attached && attached === dropped.images.length) remaining = dropped.remainingText;
          notice = dropped.rejected ?? '';
        }
      } catch (error) {
        if (!ownsImagePaste(owner)) return;
        const code = error instanceof CosmewError ? error.code : 'ERROR';
        notice = `Image drop failed [${code}]; pasted text kept.`;
      } finally {
        attaching = false;
      }
      if (remaining) options.pasteText(remaining);
      if (attached)
        notice = `Attached ${attached} ${attached === 1 ? 'image' : 'images'}.${notice ? ` ${notice}` : ''}`;
      if (notice) options.report(notice);
    })();
  };

  const pasteClipboardImage = () => {
    if (!options.onPasteImage && !options.onReadClipboardImage) {
      options.flashSlot('Not implemented: image clipboard is unavailable on this host');
      return;
    }
    if (attaching) return;
    if (options.busy()) {
      options.report('Wait for the active turn before attaching an image.');
      return;
    }
    attaching = true;
    const owner = imagePasteOwner();
    void (async () => {
      try {
        const image = options.onReadClipboardImage ? await options.onReadClipboardImage() : undefined;
        if (!options.onReadClipboardImage) options.onPasteImage?.();
        if (image) {
          if (!ownsImagePaste(owner)) return;
          await client.attachImage(image);
          options.rerender();
        }
      } catch (error) {
        options.report(`Image paste failed [${error instanceof CosmewError ? error.code : 'ERROR'}]; draft kept.`);
      } finally {
        attaching = false;
      }
    })();
  };

  const handleImageKey = (key: Key, cursor: number): boolean => {
    const imgIndex = selectedImage();
    if (imgIndex !== null) {
      const images = client.imageAttachments();
      if (key.leftArrow || key.rightArrow)
        setSelectedImage(at => Math.max(0, Math.min(images.length - 1, (at ?? 0) + (key.leftArrow ? -1 : 1))));
      else if (key.backspace || key.delete) {
        const image = images[imgIndex];
        if (image)
          void callClient(client, 'removeImageAttachment', image.id)
            .then(() => options.rerender())
            .catch(() => options.report('Image could not be removed.'));
        setSelectedImage(images.length > 1 ? Math.min(imgIndex, images.length - 2) : null);
        options.rerender();
      } else {
        setSelectedImage(null);
        if (key.escape || key.downArrow) return true;
      }
      if (key.leftArrow || key.rightArrow || key.backspace || key.delete) return true;
    }
    if (!key.ctrl && !key.meta && key.leftArrow && cursor === 0 && client.imageAttachments().length) {
      setSelectedImage(client.imageAttachments().length - 1);
      return true;
    }
    return false;
  };

  return {
    selectedImage,
    setSelectedImage,
    isAttaching: () => attaching,
    bumpGeneration: () => {
      imagePasteGeneration++;
    },
    pasteDroppedImages,
    pasteClipboardImage,
    handleImageKey,
  };
}
