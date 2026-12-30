import type { RefObject } from 'react';
import { useEffect, useRef } from 'react';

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
