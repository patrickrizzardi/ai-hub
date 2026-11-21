import { useEffect } from 'react';

import type { MarkTool } from './logic/marks';
import { toolInfos } from './logic/marks';

const toolOfKey = (key: string): MarkTool | null =>
  toolInfos.find((info) => info.key.toLowerCase() === key.toLowerCase())?.tool ?? null;

const isTyping = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable);

/**
 * V, O, A, F, C pick a tool and Escape returns to Interact, unless a box has the keys (or a
 * modifier is held, which belongs to the browser).
 */
export const useToolKeys = (onTool: (tool: MarkTool) => void, onEscape: () => void): void => {
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.ctrlKey || event.metaKey || event.altKey || isTyping(event.target)) {
        return;
      }
      if (event.key === 'Escape') {
        onTool('interact');
        onEscape();
        return;
      }
      const next = toolOfKey(event.key);
      if (next !== null) {
        onTool(next);
      }
    };
    window.addEventListener('keydown', onKey);
    return (): void => window.removeEventListener('keydown', onKey);
  }, [onTool, onEscape]);
};
