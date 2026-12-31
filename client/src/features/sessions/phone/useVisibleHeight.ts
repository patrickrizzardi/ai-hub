import { useEffect } from 'react';

const visualViewportOf = (target: Partial<Window>): VisualViewport | null | undefined =>
  target.visualViewport;

export const useVisibleHeight = (enabled: boolean): void => {
  useEffect(() => {
    const viewport = visualViewportOf(window);
    if (!enabled || viewport === null || viewport === undefined) {
      return undefined;
    }
    const root = document.documentElement;
    const fit = (): void => {
      root.style.setProperty('--visible-height', `${viewport.height}px`);
      if (viewport.offsetTop > 0) {
        window.scrollTo(0, 0);
      }
    };
    fit();
    viewport.addEventListener('resize', fit);
    viewport.addEventListener('scroll', fit);
    return (): void => {
      viewport.removeEventListener('resize', fit);
      viewport.removeEventListener('scroll', fit);
      root.style.removeProperty('--visible-height');
    };
  }, [enabled]);
};
