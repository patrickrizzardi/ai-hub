import type { PointerEvent, RefObject } from 'react';
import { useRef, useState } from 'react';

const DRAG_SLOP = 4;

interface PinDrag {
  readonly id: number;
  readonly overIndex: number;
  readonly top: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
}

interface PinDragControls {
  readonly drag: PinDrag | null;
  readonly begin: (event: PointerEvent<HTMLElement>, id: number) => void;
  readonly clickWasADrag: () => boolean;
}

const slotMiddles = (
  list: HTMLElement,
  dragged: HTMLElement,
  draggedHeight: number,
): Array<number> =>
  [...list.children]
    .filter((row): row is HTMLElement => row instanceof HTMLElement && row !== dragged)
    .map((row) => {
      const box = row.getBoundingClientRect();
      const closesUp = box.top > dragged.getBoundingClientRect().top ? draggedHeight : 0;
      return box.top - closesUp + box.height / 2;
    });

export const usePinDrag = (
  listRef: RefObject<HTMLElement | null>,
  onDrop: (id: number, overIndex: number) => void,
): PinDragControls => {
  const [drag, setDrag] = useState<PinDrag | null>(null);
  const justDragged = useRef(false);

  const begin = (event: PointerEvent<HTMLElement>, id: number): void => {
    justDragged.current = false;
    const row = event.currentTarget.closest('li');
    const list = listRef.current;
    if (event.button !== 0 || row === null || list === null) {
      return;
    }
    const box = row.getBoundingClientRect();
    const grabOffset = event.clientY - box.top;
    const startY = event.clientY;
    const middles = slotMiddles(list, row, box.height);
    let dragging = false;
    let overIndex = 0;

    const stop = (): void => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey);
    };
    const onMove = (moved: globalThis.PointerEvent): void => {
      if (!dragging && Math.abs(moved.clientY - startY) < DRAG_SLOP) {
        return;
      }
      dragging = true;
      const found = middles.findIndex((middle) => moved.clientY < middle);
      overIndex = found < 0 ? middles.length : found;
      setDrag({
        id,
        overIndex,
        top: moved.clientY - grabOffset,
        left: box.left,
        width: box.width,
        height: box.height,
      });
    };
    const onUp = (): void => {
      stop();
      if (dragging) {
        justDragged.current = true;
        setDrag(null);
        onDrop(id, overIndex);
      }
    };
    const onCancel = (): void => {
      stop();
      setDrag(null);
    };
    const onKey = (pressed: KeyboardEvent): void => {
      if (pressed.key === 'Escape') {
        justDragged.current = true;
        onCancel();
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey);
  };

  return { drag, begin, clickWasADrag: () => justDragged.current };
};
