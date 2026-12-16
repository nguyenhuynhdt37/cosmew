import {copyToClipboard} from '../../platform/clipboard/main';

export type DiffCopyHandler = (text: string) => boolean | void | Promise<boolean | void>;

/** Sao chép nội dung diff qua handler được truyền vào hoặc clipboard của terminal/OS host. */
export async function copyDiffText(
  text: string,
  handler: DiffCopyHandler | undefined,
  onSuccess: () => void,
  onUnavailable?: () => void,
): Promise<void> {
  if (!text) {
    onUnavailable?.();
    return;
  }
  try {
    if (handler) {
      const result = handler(text);
      const ok = result && typeof (result as Promise<unknown>).then === 'function' ? await result : result;
      if (ok !== false) onSuccess();
      else onUnavailable?.();
      return;
    }
    const copied = await copyToClipboard(text, {
      terminal: process.stdout.isTTY ? sequence => process.stdout.write(sequence) : undefined,
    });
    if (copied) onSuccess();
    else onUnavailable?.();
  } catch {
    onUnavailable?.();
  }
}
