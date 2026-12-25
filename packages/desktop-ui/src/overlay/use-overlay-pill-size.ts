import { useEffect, useRef, useState } from 'react';

import {
  OVERLAY_WINDOW_GEOMETRY,
  type DesktopApi,
  type OverlaySize,
} from '@toph/desktop-contracts';

/** How long the pill takes to change size. */
export const pillTransitionMs = 520;

// Lets the last animated frame paint before the window shrinks around the pill.
const windowShrinkDelayMs = pillTransitionMs + 80;
const windowMargin = { x: 16, top: 8, bottom: 8 } as const;

function windowSizeForPill(pill: OverlaySize): OverlaySize {
  return {
    width: Math.max(OVERLAY_WINDOW_GEOMETRY.width, Math.ceil(pill.width) + windowMargin.x * 2),
    height: Math.max(
      OVERLAY_WINDOW_GEOMETRY.height,
      Math.ceil(pill.height) + windowMargin.top + windowMargin.bottom,
    ),
  };
}

function isSameSize(a: OverlaySize | null, b: OverlaySize) {
  return a !== null && a.width === b.width && a.height === b.height;
}

/**
 * Returns the size the pill should animate to, keeping the native window still while it does.
 *
 * Resizing a transparent window is slow and lands frames apart from the page's own layout, so doing
 * it during an animation makes the pill stutter, clip and drift. Instead the window grows once
 * before the pill does, and shrinks once after the pill has settled. Most changes fit in the resting
 * window and never resize it.
 *
 * A null target means the content is not measured yet, so the pill keeps its size until it is.
 */
export function useOverlayPillSize(
  client: DesktopApi,
  initialSize: OverlaySize,
  target: OverlaySize | null,
): OverlaySize {
  const width = target?.width ?? null;
  const height = target?.height ?? null;
  const [pillSize, setPillSize] = useState(initialSize);
  // Null until the first request, because a reloaded page cannot know the window's current size.
  const windowSizeRef = useRef<OverlaySize | null>(null);

  useEffect(() => {
    if (width === null || height === null) {
      return;
    }

    let current = true;
    const nextPillSize = { width, height };
    const settledWindowSize = windowSizeForPill(nextPillSize);
    const roomyWindowSize = {
      width: Math.max(windowSizeRef.current?.width ?? 0, settledWindowSize.width),
      height: Math.max(windowSizeRef.current?.height ?? 0, settledWindowSize.height),
    };

    const requestWindowSize = async (size: OverlaySize) => {
      if (isSameSize(windowSizeRef.current, size)) {
        return;
      }

      windowSizeRef.current = size;
      try {
        await client.resizeOverlay(size);
      } catch (error) {
        console.error('Toph could not resize the overlay window.', error);
      }
    };

    if (isSameSize(windowSizeRef.current, roomyWindowSize)) {
      setPillSize(nextPillSize);
    } else {
      // A failed resize still lets the pill change, so its state stays readable.
      void requestWindowSize(roomyWindowSize).then(() => {
        if (current) {
          setPillSize(nextPillSize);
        }
      });
    }

    const shrinkTimer = setTimeout(() => {
      void requestWindowSize(settledWindowSize);
    }, windowShrinkDelayMs);

    return () => {
      current = false;
      clearTimeout(shrinkTimer);
    };
  }, [client, width, height]);

  return pillSize;
}
