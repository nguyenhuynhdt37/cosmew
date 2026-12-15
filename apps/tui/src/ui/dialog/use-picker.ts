import {useOverlay, type OverlayContent} from '../../contexts/overlay';

export function usePicker() {
  const router = useOverlay();
  return {open: (id: string, content: OverlayContent) => router.open(id, content), close: () => router.close()};
}
