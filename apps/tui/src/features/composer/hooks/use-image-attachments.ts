import {createEffect, createSignal} from 'solid-js';
import {CosmewError} from '@cosmew/contracts';
import type {CosmewClient as SdkClient} from '@cosmew/sdk';
import {useTranslateText} from '../../../contexts/ui-language';
import {callClient} from '../../../platform/client-call';
import type {CosmewClient} from '../../../contexts/client';
import type {Key} from '../../../platform/input/opentui-key';
import {looksLikeImageDrop} from '../../../platform/image-drop';

export interface ImageAttachmentOptions {
  client: CosmewClient;
  busy: () => boolean;
  isMounted: () => boolean;
  isSearchOpen: () => boolean;
  tick?: () => number;
  reactiveRevision?: () => unknown;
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
  const tr = useTranslateText();
  const {client} = options;
  const [selectedImage, setSelectedImage] = createSignal<number | null>(null);
  let attaching = false;
  let imagePasteGeneration = 0;

  createEffect(() => {
    options.tick?.();
    options.reactiveRevision?.();
    const count = client.imageAttachments().length;
    const current = selectedImage();
    if (current === null) return;
    if (count === 0) setSelectedImage(null);
    else if (current >= count) setSelectedImage(count - 1);
  });

  const imagePasteOwner = () => {
    const {activeSessionId, activeAccount, activeModel} = client.status();
    return JSON.stringify([imagePasteGeneration, activeSessionId, activeAccount?.id, activeModel?.id]);
  };

  const ownsImagePaste = (owner: string) => {
    if (!options.isMounted()) return false;
    if (owner === imagePasteOwner()) return true;
    options.report(
      tr('Image paste cancelled because the session changed.', 'Đã hủy thao tác dán ảnh vì phiên đã thay đổi.'),
    );
    return false;
  };

  const pasteDroppedImages = (text: string) => {
    const read = options.onReadDroppedImages;
    if (!read || options.busy() || attaching || options.isSearchOpen() || !looksLikeImageDrop(text)) {
      setSelectedImage(null);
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
        notice = tr(
          `Image drop failed [${code}]; pasted text kept.`,
          `Không đính kèm được ảnh thả vào [${code}]. Văn bản đã dán vẫn được giữ.`,
        );
      } finally {
        attaching = false;
      }
      if (remaining) {
        setSelectedImage(null);
        options.pasteText(remaining);
      }
      if (attached)
        notice = tr(
          `Attached ${attached} ${attached === 1 ? 'image' : 'images'}.${notice ? ` ${notice}` : ''}`,
          `Đã đính kèm ${attached} ảnh.${notice ? ` ${notice}` : ''}`,
        );
      if (notice) options.report(notice);
    })();
  };

  const pasteClipboardImage = () => {
    if (!options.onPasteImage && !options.onReadClipboardImage) {
      options.flashSlot(
        tr(
          'Not implemented: image clipboard is unavailable on this host',
          'Máy chủ này chưa hỗ trợ ảnh từ bộ nhớ tạm.',
        ),
      );
      return;
    }
    if (attaching) return;
    if (options.busy()) {
      options.report(
        tr('Wait for the active turn before attaching an image.', 'Chờ lượt hiện tại kết thúc rồi đính kèm ảnh.'),
      );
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
        options.report(
          tr(
            `Image paste failed [${error instanceof CosmewError ? error.code : 'ERROR'}]; draft kept.`,
            `Không dán được ảnh [${error instanceof CosmewError ? error.code : 'ERROR'}]. Bản nháp vẫn được giữ.`,
          ),
        );
      } finally {
        attaching = false;
      }
    })();
  };

  const handleImageKey = (key: Key, cursor: number): boolean => {
    const imgIndex = selectedImage();
    if (imgIndex !== null) {
      const images = client.imageAttachments();
      if (!images.length) {
        setSelectedImage(null);
      } else if (key.upArrow) {
        return true;
      } else if (key.leftArrow || key.rightArrow) {
        setSelectedImage(at => Math.max(0, Math.min(images.length - 1, (at ?? 0) + (key.leftArrow ? -1 : 1))));
        return true;
      } else if (key.backspace || key.delete) {
        const safeIndex = Math.min(imgIndex, images.length - 1);
        const image = images[safeIndex];
        if (image)
          void callClient(client, 'removeImageAttachment', image.id)
            .then(() => options.rerender())
            .catch(() => options.report(tr('Image could not be removed.', 'Không xóa được ảnh đính kèm.')));
        setSelectedImage(images.length > 1 ? Math.min(safeIndex, images.length - 2) : null);
        options.rerender();
        return true;
      } else {
        setSelectedImage(null);
        if (key.escape || key.downArrow) return true;
      }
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
      setSelectedImage(null);
    },
    pasteDroppedImages,
    pasteClipboardImage,
    handleImageKey,
  };
}
