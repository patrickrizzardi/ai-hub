import type { DragEvent } from 'react';
import { useRef, useState } from 'react';

import { plural } from '@/lib/words';

const carriesFiles = (event: DragEvent): boolean => [...event.dataTransfer.types].includes('Files');

export const useFileDrop = (
  attach: (files: ReadonlyArray<File>) => void,
): {
  readonly dropHandlers: {
    readonly onDragEnter: (event: DragEvent<HTMLDivElement>) => void;
    readonly onDragLeave: (event: DragEvent<HTMLDivElement>) => void;
    readonly onDragOver: (event: DragEvent<HTMLDivElement>) => void;
    readonly onDrop: (event: DragEvent<HTMLDivElement>) => void;
  };
  readonly dropping: string | null;
} => {
  const [dragged, setDragged] = useState<number | null>(null);
  const depth = useRef(0);
  const dropHandlers = {
    onDragEnter: (event: DragEvent<HTMLDivElement>): void => {
      if (carriesFiles(event)) {
        depth.current += 1;
        setDragged(event.dataTransfer.items.length);
      }
    },
    onDragLeave: (event: DragEvent<HTMLDivElement>): void => {
      if (carriesFiles(event)) {
        depth.current = Math.max(0, depth.current - 1);
        if (depth.current === 0) {
          setDragged(null);
        }
      }
    },
    onDragOver: (event: DragEvent<HTMLDivElement>): void => {
      if (carriesFiles(event)) {
        event.preventDefault();
      }
    },
    onDrop: (event: DragEvent<HTMLDivElement>): void => {
      if (!carriesFiles(event)) {
        return;
      }
      event.preventDefault();
      depth.current = 0;
      setDragged(null);
      attach([...event.dataTransfer.files]);
    },
  };
  let dropping: string | null = null;
  if (dragged !== null) {
    dropping = dragged > 0 ? `Drop to attach ${plural(dragged, 'file')}` : 'Drop to attach files';
  }
  return { dropHandlers, dropping };
};
