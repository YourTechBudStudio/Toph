import { useCallback, useState } from 'react';

export interface ElementSize {
  width: number;
  height: number;
}

/**
 * Tracks an element's layout size, ignoring transforms. The size is null while the element is not
 * mounted. The first measurement lands before the element paints, so callers can size its container
 * without a frame at the wrong size.
 */
export function useElementSize() {
  const [size, setSize] = useState<ElementSize | null>(null);

  const ref = useCallback((element: HTMLElement | null) => {
    if (!element) {
      return;
    }

    const measure = () => {
      const width = element.offsetWidth;
      const height = element.offsetHeight;
      setSize((current) =>
        current?.width === width && current.height === height ? current : { width, height },
      );
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      observer.disconnect();
      setSize(null);
    };
  }, []);

  return [ref, size] as const;
}
