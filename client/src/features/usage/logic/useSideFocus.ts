import type { RefObject } from 'react';
import { useEffect, useRef } from 'react';

/**
 * Where focus goes when a row or an agent is opened into the side panel: its heading, or on a phone,
 * where the list is hidden behind the panel, the control that returns to it. Put `heading` and `back`
 * on those two. `focusSignal` counts the openings; a panel opened by the address (a reload, a link)
 * has 0 and leaves focus alone. It moves a frame later: the column that holds the panel is shown by
 * the render that follows the one that mounts it, and a hidden element cannot take focus.
 */
export const useSideFocus = (
  focusSignal: number,
  phone: boolean,
): {
  readonly heading: RefObject<HTMLHeadingElement | null>;
  readonly back: RefObject<HTMLButtonElement | null>;
} => {
  const heading = useRef<HTMLHeadingElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (focusSignal === 0) {
      return undefined;
    }
    const frame = requestAnimationFrame(() => {
      (phone ? back : heading).current?.focus();
    });
    return (): void => {
      cancelAnimationFrame(frame);
    };
  }, [focusSignal]);
  return { heading, back };
};
