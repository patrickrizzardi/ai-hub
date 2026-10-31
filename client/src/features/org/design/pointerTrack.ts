interface Tracker {
  readonly move: (event: PointerEvent) => void;
  readonly up: (event: PointerEvent) => void;
  /** Escape or the browser took the pointer away. */
  readonly cancel: () => void;
}

/**
 * Follows the pointer from a press until it is released, wherever it goes: the move, the release
 * and a cancel (Escape, or the browser taking the pointer) reach the callbacks even over other
 * elements. Returns a function that stops following without calling anything.
 */
export const trackPointer = ({ move, up, cancel }: Tracker): (() => void) => {
  const stop = (): void => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    window.removeEventListener('keydown', onKey);
  };
  const onMove = (event: PointerEvent): void => move(event);
  const onUp = (event: PointerEvent): void => {
    stop();
    up(event);
  };
  const onCancel = (): void => {
    stop();
    cancel();
  };
  const onKey = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      onCancel();
    }
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onCancel);
  window.addEventListener('keydown', onKey);
  return stop;
};
