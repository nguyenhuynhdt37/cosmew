import {useEffect, useState, type RefObject} from 'react';

export interface VisibilityStateOptions {
  readonly preloadRootMargin?: string;
}

export interface VisibilityStateResult {
  readonly hasEnteredNearViewport: boolean;
  readonly isInViewport: boolean;
  readonly isTabVisible: boolean;
  readonly prefersReducedMotion: boolean;
}

export function useVisibilityState(
  targetRef: RefObject<HTMLElement | null>,
  options?: VisibilityStateOptions,
): VisibilityStateResult {
  const preloadRootMargin = options?.preloadRootMargin;
  const [hasEnteredNearViewport, setHasEnteredNearViewport] = useState(false);
  const [isInViewport, setIsInViewport] = useState(false);
  const [isTabVisible, setIsTabVisible] = useState(true);
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);

  useEffect(() => {
    setIsTabVisible(document.visibilityState !== 'hidden');
    const handleVisibilityChange = () => {
      setIsTabVisible(document.visibilityState !== 'hidden');
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    const media = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    setPrefersReducedMotion(Boolean(media?.matches));
    const handleMotionChange = (event: MediaQueryListEvent) => {
      setPrefersReducedMotion(event.matches);
    };
    media?.addEventListener?.('change', handleMotionChange);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      media?.removeEventListener?.('change', handleMotionChange);
    };
  }, []);

  useEffect(() => {
    const target = targetRef.current;
    if (!target) return;

    if (typeof IntersectionObserver === 'undefined') {
      if (preloadRootMargin !== undefined) {
        setHasEnteredNearViewport(true);
      }
      setIsInViewport(true);
      return;
    }

    let preloadObserver: IntersectionObserver | null = null;
    if (preloadRootMargin !== undefined) {
      preloadObserver = new IntersectionObserver(
        entries => {
          if (entries.some(entry => entry.isIntersecting)) {
            setHasEnteredNearViewport(true);
            preloadObserver?.disconnect();
          }
        },
        {rootMargin: preloadRootMargin},
      );
      preloadObserver.observe(target);
    }

    const visibilityObserver = new IntersectionObserver(
      entries => {
        const entry = entries[0];
        if (entry) {
          setIsInViewport(entry.isIntersecting);
        }
      },
      {threshold: 0.01},
    );
    visibilityObserver.observe(target);

    return () => {
      preloadObserver?.disconnect();
      visibilityObserver.disconnect();
    };
  }, [targetRef, preloadRootMargin]);

  return {hasEnteredNearViewport, isInViewport, isTabVisible, prefersReducedMotion};
}
